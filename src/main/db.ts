import Database from 'better-sqlite3';
import path from 'node:path';
import { issueKey, REPO_NAME_RE } from '../shared/parse';
import {
  dedupeRepos,
  planConfigImport,
  projectDeleteBlockedReason,
  repoRemovalBlockedReason,
  type ConfigImportPlan,
} from '../shared/project';
import { isStage, mergeMemo, type TaskRecord } from '../shared/task';
import type { IssueKey, IssueRef, LinkResult, Stage } from '../shared/types';

/**
 * ローカル専用の DB（メモとタスク）。
 * 中身は GitHub へ送らず、ログにも出さない（このモジュールはメモ本文を console に出力しない）。
 */
export type Db = Database.Database;

export interface NotesStore {
  getAll(): Record<IssueKey, string>;
  set(repo: string, issueNumber: number, memo: string): void;
}

export const MAX_MEMO_LENGTH = 20_000;

/** DB を開き、テーブルを用意する。notes と tasks は同じ接続を使う */
export function openDatabase(userDataDir: string): Db {
  const db = new Database(path.join(userDataDir, 'naniyaru.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`CREATE TABLE IF NOT EXISTS issue_notes (
    repo TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    memo TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (repo, issue_number)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    stage TEXT NOT NULL,
    last_computed_stage TEXT,
    memo TEXT NOT NULL DEFAULT '',
    issue_repo TEXT,
    issue_number INTEGER,
    pr_repo TEXT,
    pr_number INTEGER,
    created_at TEXT NOT NULL,
    done_at TEXT
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS tasks_open_issue ON tasks (issue_repo, issue_number)
    WHERE done_at IS NULL AND issue_repo IS NOT NULL`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS tasks_open_pr ON tasks (pr_repo, pr_number)
    WHERE done_at IS NULL AND pr_repo IS NOT NULL`);
  migrate(db);
  return db;
}

/** 現在のスキーマ版。上げるときは migrate に段を足す */
const SCHEMA_VERSION = 1;

/**
 * PRAGMA user_version でスキーマを移行する。
 * 版 1: プロジェクト関連のテーブルと tasks.project_id を足す。
 * 1 つのトランザクションに包むので、途中で失敗しても半端な状態にならず、次回の起動でやり直せる。
 */
function migrate(db: Db): void {
  const version = db.pragma('user_version', { simple: true });
  if (typeof version === 'number' && version >= SCHEMA_VERSION) return;
  db.transaction((): void => {
    db.exec('ALTER TABLE tasks ADD COLUMN project_id INTEGER');
    db.exec(`CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS project_repos (
      project_id INTEGER NOT NULL,
      repo TEXT NOT NULL COLLATE NOCASE UNIQUE,
      added_at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS archived_projects (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      repos TEXT NOT NULL,
      created_at TEXT NOT NULL,
      archived_at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS archived_tasks (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      stage TEXT NOT NULL,
      last_computed_stage TEXT,
      memo TEXT NOT NULL DEFAULT '',
      issue_repo TEXT,
      issue_number INTEGER,
      pr_repo TEXT,
      pr_number INTEGER,
      created_at TEXT NOT NULL,
      done_at TEXT,
      archived_at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
}

export function openNotesStore(db: Db): NotesStore {
  const selectAll = db.prepare<[], { repo: string; issue_number: number; memo: string }>(
    "SELECT repo, issue_number, memo FROM issue_notes WHERE memo <> ''",
  );
  const upsert = db.prepare<[string, number, string]>(
    `INSERT INTO issue_notes (repo, issue_number, memo) VALUES (?, ?, ?)
     ON CONFLICT (repo, issue_number) DO UPDATE SET memo = excluded.memo`,
  );
  const remove = db.prepare<[string, number]>(
    'DELETE FROM issue_notes WHERE repo = ? AND issue_number = ?',
  );

  return {
    getAll(): Record<IssueKey, string> {
      const out: Record<IssueKey, string> = {};
      for (const row of selectAll.all()) out[issueKey(row.repo, row.issue_number)] = row.memo;
      return out;
    },
    set(repo: string, issueNumber: number, memo: string): void {
      if (!REPO_NAME_RE.test(repo) || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
        throw new Error('invalid issue reference');
      }
      if (memo.length > MAX_MEMO_LENGTH) throw new Error('memo too long');
      if (memo.trim() === '') remove.run(repo, issueNumber);
      else upsert.run(repo, issueNumber, memo);
    },
  };
}

/**
 * タスクの読み書き。すべてのメソッドは projectId のプロジェクトのタスクだけを対象にする
 * （別プロジェクトのタスク id を渡されても見つからない扱いになる）
 */
export interface TaskStore {
  /** 未完了のタスクを id 順に返す */
  list(projectId: number): TaskRecord[];
  /** 新規タスクを「着手可能」で作り、id を返す */
  create(projectId: number, title: string): number;
  rename(projectId: number, id: number, title: string): void;
  /** 手動のステージ変更。stage だけを更新する */
  setStage(projectId: number, id: number, stage: Stage): void;
  setMemo(projectId: number, id: number, memo: string): void;
  /** Issue を紐づける（null で外す）。紐づけ時は Issue のメモをタスクのメモへ移す */
  linkIssue(projectId: number, id: number, ref: IssueRef | null): LinkResult;
  linkPr(projectId: number, id: number, ref: IssueRef | null): LinkResult;
  /** 完了にする（行は消さない） */
  complete(projectId: number, id: number): void;
  /** reconcile の結果を書く。stage と last_computed_stage だけを更新する */
  applyReconcile(
    projectId: number,
    id: number,
    stage: Stage,
    lastComputedStage: Stage | null,
  ): void;
}

interface TaskRow {
  id: number;
  title: string;
  stage: string;
  last_computed_stage: string | null;
  memo: string;
  issue_repo: string | null;
  issue_number: number | null;
  pr_repo: string | null;
  pr_number: number | null;
}

function toRef(repo: string | null, number: number | null): IssueRef | null {
  return repo !== null && number !== null ? { repo, number } : null;
}

function toRecord(row: TaskRow): TaskRecord | null {
  if (!isStage(row.stage)) return null;
  const last = row.last_computed_stage;
  return {
    id: row.id,
    title: row.title,
    stage: row.stage,
    lastComputedStage: isStage(last) ? last : null,
    memo: row.memo,
    issue: toRef(row.issue_repo, row.issue_number),
    pr: toRef(row.pr_repo, row.pr_number),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && 'code' in err && String(err.code).startsWith('SQLITE_CONSTRAINT');
}

const ALREADY_LINKED = 'すでに別のタスクに紐づいています';

export function openTaskStore(db: Db): TaskStore {
  const selectOpen = db.prepare<[number], TaskRow>(
    `SELECT id, title, stage, last_computed_stage, memo, issue_repo, issue_number, pr_repo, pr_number
     FROM tasks WHERE project_id = ? AND done_at IS NULL ORDER BY id`,
  );
  const selectOne = db.prepare<[number, number], TaskRow>(
    `SELECT id, title, stage, last_computed_stage, memo, issue_repo, issue_number, pr_repo, pr_number
     FROM tasks WHERE id = ? AND project_id = ? AND done_at IS NULL`,
  );
  const insert = db.prepare<[number, string, string, string, string]>(
    'INSERT INTO tasks (project_id, title, stage, memo, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const updateTitle = db.prepare<[string, number, number]>(
    'UPDATE tasks SET title = ? WHERE id = ? AND project_id = ? AND done_at IS NULL',
  );
  const updateStage = db.prepare<[string, number, number]>(
    'UPDATE tasks SET stage = ? WHERE id = ? AND project_id = ? AND done_at IS NULL',
  );
  const updateMemo = db.prepare<[string, number, number]>(
    'UPDATE tasks SET memo = ? WHERE id = ? AND project_id = ? AND done_at IS NULL',
  );
  const updateIssue = db.prepare<[string | null, number | null, number, number]>(
    `UPDATE tasks SET issue_repo = ?, issue_number = ?
     WHERE id = ? AND project_id = ? AND done_at IS NULL`,
  );
  const updatePr = db.prepare<[string | null, number | null, number, number]>(
    `UPDATE tasks SET pr_repo = ?, pr_number = ?
     WHERE id = ? AND project_id = ? AND done_at IS NULL`,
  );
  const updateDone = db.prepare<[string, number, number]>(
    'UPDATE tasks SET done_at = ? WHERE id = ? AND project_id = ? AND done_at IS NULL',
  );
  const updateReconcile = db.prepare<[string, string | null, number, number]>(
    `UPDATE tasks SET stage = ?, last_computed_stage = ?
     WHERE id = ? AND project_id = ? AND done_at IS NULL`,
  );
  const selectNote = db.prepare<[string, number], { memo: string }>(
    'SELECT memo FROM issue_notes WHERE repo = ? AND issue_number = ?',
  );
  const deleteNote = db.prepare<[string, number]>(
    'DELETE FROM issue_notes WHERE repo = ? AND issue_number = ?',
  );

  function requireTask(projectId: number, id: number): TaskRecord {
    const row = selectOne.get(id, projectId);
    const rec = row ? toRecord(row) : null;
    if (!rec) throw new Error('task not found');
    return rec;
  }

  // Issue を紐づけるとき、同じトランザクションで Issue のメモをタスクのメモへ移す
  const linkIssueTx = db.transaction((projectId: number, id: number, ref: IssueRef): void => {
    const note = selectNote.get(ref.repo, ref.number);
    updateIssue.run(ref.repo, ref.number, id, projectId);
    if (note) {
      // 合わせたメモが長さ上限を超えても切り詰めずに保存する（メモを失わないため）
      updateMemo.run(mergeMemo(requireTask(projectId, id).memo, note.memo), id, projectId);
      deleteNote.run(ref.repo, ref.number);
    }
  });

  return {
    list(projectId: number): TaskRecord[] {
      const out: TaskRecord[] = [];
      for (const row of selectOpen.all(projectId)) {
        const rec = toRecord(row);
        if (rec) out.push(rec);
      }
      return out;
    },
    create(projectId: number, title: string): number {
      const res = insert.run(projectId, title, 'ready', '', new Date().toISOString());
      return Number(res.lastInsertRowid);
    },
    rename(projectId: number, id: number, title: string): void {
      if (updateTitle.run(title, id, projectId).changes === 0) throw new Error('task not found');
    },
    setStage(projectId: number, id: number, stage: Stage): void {
      if (updateStage.run(stage, id, projectId).changes === 0) throw new Error('task not found');
    },
    setMemo(projectId: number, id: number, memo: string): void {
      if (memo.length > MAX_MEMO_LENGTH) throw new Error('memo too long');
      if (updateMemo.run(memo, id, projectId).changes === 0) throw new Error('task not found');
    },
    linkIssue(projectId: number, id: number, ref: IssueRef | null): LinkResult {
      const task = requireTask(projectId, id);
      if (ref === null) {
        updateIssue.run(null, null, id, projectId);
        return { ok: true };
      }
      if (task.issue) return { ok: false, reason: '先に今の Issue の紐付けを外してください' };
      try {
        linkIssueTx(projectId, id, ref);
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: false, reason: ALREADY_LINKED };
        throw err;
      }
      return { ok: true };
    },
    linkPr(projectId: number, id: number, ref: IssueRef | null): LinkResult {
      const task = requireTask(projectId, id);
      if (ref === null) {
        updatePr.run(null, null, id, projectId);
        return { ok: true };
      }
      if (task.pr) return { ok: false, reason: '先に今の PR の紐付けを外してください' };
      try {
        updatePr.run(ref.repo, ref.number, id, projectId);
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: false, reason: ALREADY_LINKED };
        throw err;
      }
      return { ok: true };
    },
    complete(projectId: number, id: number): void {
      if (updateDone.run(new Date().toISOString(), id, projectId).changes === 0) {
        throw new Error('task not found');
      }
    },
    applyReconcile(
      projectId: number,
      id: number,
      stage: Stage,
      lastComputedStage: Stage | null,
    ): void {
      updateReconcile.run(stage, lastComputedStage, id, projectId);
    },
  };
}

/** app_state のキー */
export const APP_STATE_KEYS = {
  /** config.repos を取り込み済み（'1'） */
  configReposImported: 'configReposImported',
  lastOpenedProjectId: 'lastOpenedProjectId',
  /** 表示中のプロジェクト id の JSON 配列 */
  openProjectIds: 'openProjectIds',
} as const;

export interface AppStateStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function openAppStateStore(db: Db): AppStateStore {
  const select = db.prepare<[string], { value: string }>(
    'SELECT value FROM app_state WHERE key = ?',
  );
  const upsert = db.prepare<[string, string]>(
    `INSERT INTO app_state (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
  return {
    get(key: string): string | null {
      return select.get(key)?.value ?? null;
    },
    set(key: string, value: string): void {
      upsert.run(key, value);
    },
  };
}

export interface ProjectRecord {
  id: number;
  name: string;
  /** 追加順 */
  repos: string[];
}

export type ProjectOpResult = { ok: true } | { ok: false; reason: string };
export type ProjectCreateResult = { ok: true; id: number } | { ok: false; reason: string };

export interface ProjectTaskCounts {
  open: number;
  done: number;
}

export interface ProjectStore {
  /** id 順 */
  list(): ProjectRecord[];
  get(id: number): ProjectRecord | null;
  /**
   * プロジェクトを作る。作る前の件数が 0 なら、project_id が NULL の既存タスクをこのプロジェクトに所属させる
   */
  create(name: string, repos: readonly string[]): ProjectCreateResult;
  rename(id: number, name: string): ProjectOpResult;
  addRepo(id: number, repo: string): ProjectOpResult;
  /** そのリポジトリを紐づけた未完了タスク（全体）があれば外さずに拒否する */
  removeRepo(id: number, repo: string): ProjectOpResult;
  countTasks(id: number): ProjectTaskCounts;
  /** 未完了タスクが無ければ、プロジェクトと完了済みタスクを archived_* へ移す */
  archive(id: number): ProjectOpResult;
  /** config.repos の取り込みを planConfigImport に従って行い、決めた方針を返す */
  importConfigRepos(configRepos: readonly string[]): ConfigImportPlan;
}

const DUPLICATE_FALLBACK = '同じ名前またはリポジトリが既にあります';
const PROJECT_NOT_FOUND = 'プロジェクトが見つかりません';
const DEFAULT_PROJECT_NAME = 'default';

export function openProjectStore(db: Db): ProjectStore {
  const appState = openAppStateStore(db);

  const selectProjects = db.prepare<[], { id: number; name: string }>(
    'SELECT id, name FROM projects ORDER BY id',
  );
  const selectProject = db.prepare<[number], { id: number; name: string }>(
    'SELECT id, name FROM projects WHERE id = ?',
  );
  const selectRepos = db.prepare<[number], { repo: string; added_at: string }>(
    'SELECT repo, added_at FROM project_repos WHERE project_id = ? ORDER BY rowid',
  );
  const countProjects = db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM projects');
  const selectNameOwner = db.prepare<[string], { id: number }>(
    'SELECT id FROM projects WHERE name = ?',
  );
  const selectRepoOwner = db.prepare<[string], { name: string }>(
    `SELECT p.name AS name FROM project_repos r JOIN projects p ON p.id = r.project_id
     WHERE r.repo = ?`,
  );
  const insertProject = db.prepare<[string, string]>(
    'INSERT INTO projects (name, created_at) VALUES (?, ?)',
  );
  const insertRepo = db.prepare<[number, string, string]>(
    'INSERT INTO project_repos (project_id, repo, added_at) VALUES (?, ?, ?)',
  );
  const updateName = db.prepare<[string, number]>('UPDATE projects SET name = ? WHERE id = ?');
  const deleteRepo = db.prepare<[number, string]>(
    'DELETE FROM project_repos WHERE project_id = ? AND repo = ?',
  );
  const adoptOrphanTasks = db.prepare<[number]>(
    'UPDATE tasks SET project_id = ? WHERE project_id IS NULL',
  );
  const countLinkedOpen = db.prepare<[string, string], { n: number }>(
    `SELECT COUNT(*) AS n FROM tasks
     WHERE done_at IS NULL AND (issue_repo = ? COLLATE NOCASE OR pr_repo = ? COLLATE NOCASE)`,
  );
  const countOpen = db.prepare<[number], { n: number }>(
    'SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND done_at IS NULL',
  );
  const countDone = db.prepare<[number], { n: number }>(
    'SELECT COUNT(*) AS n FROM tasks WHERE project_id = ? AND done_at IS NOT NULL',
  );
  const insertArchivedProject = db.prepare<[number, string, string, string, string]>(
    `INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const selectCreatedAt = db.prepare<[number], { created_at: string }>(
    'SELECT created_at FROM projects WHERE id = ?',
  );
  // tasks に列を足すときは archived_tasks とこの 2 本にも足す（SELECT * にしない）
  const archiveTasks = db.prepare<[string, number]>(
    `INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, memo,
       issue_repo, issue_number, pr_repo, pr_number, created_at, done_at, archived_at)
     SELECT id, project_id, title, stage, last_computed_stage, memo,
       issue_repo, issue_number, pr_repo, pr_number, created_at, done_at, ?
     FROM tasks WHERE project_id = ? AND done_at IS NOT NULL`,
  );
  const deleteDoneTasks = db.prepare<[number]>(
    'DELETE FROM tasks WHERE project_id = ? AND done_at IS NOT NULL',
  );
  const deleteProjectRepos = db.prepare<[number]>('DELETE FROM project_repos WHERE project_id = ?');
  const deleteProject = db.prepare<[number]>('DELETE FROM projects WHERE id = ?');

  function toRecord(row: { id: number; name: string }): ProjectRecord {
    return { id: row.id, name: row.name, repos: selectRepos.all(row.id).map((r) => r.repo) };
  }

  /** 名前の重複の拒否理由。無ければ null（トランザクション内で挿入・更新の前に呼ぶ） */
  function nameTakenReason(name: string, exceptId: number | null): string | null {
    const owner = selectNameOwner.get(name);
    if (owner && owner.id !== exceptId) return '同じ名前のプロジェクトがあります';
    return null;
  }

  /** リポジトリが別のプロジェクトに入っている拒否理由。無ければ null */
  function repoTakenReason(repo: string): string | null {
    const owner = selectRepoOwner.get(repo);
    return owner ? `${repo} はプロジェクト『${owner.name}』に入っています` : null;
  }

  function invalidRepoReason(repo: string): string | null {
    return REPO_NAME_RE.test(repo) ? null : `${repo} は owner/name 形式ではありません`;
  }

  function insertProjectWithRepos(name: string, repos: readonly string[]): number {
    const now = new Date().toISOString();
    const orphanAdopt = (countProjects.get()?.n ?? 0) === 0;
    const id = Number(insertProject.run(name, now).lastInsertRowid);
    for (const repo of repos) insertRepo.run(id, repo, now);
    if (orphanAdopt) adoptOrphanTasks.run(id);
    return id;
  }

  const createTx = db.transaction((name: string, repos: readonly string[]): ProjectCreateResult => {
    const reason = nameTakenReason(name, null);
    if (reason) return { ok: false, reason };
    const unique = dedupeRepos(repos);
    for (const repo of unique) {
      const bad = invalidRepoReason(repo) ?? repoTakenReason(repo);
      if (bad) return { ok: false, reason: bad };
    }
    return { ok: true, id: insertProjectWithRepos(name, unique) };
  });

  const renameTx = db.transaction((id: number, name: string): ProjectOpResult => {
    if (!selectProject.get(id)) return { ok: false, reason: PROJECT_NOT_FOUND };
    const reason = nameTakenReason(name, id);
    if (reason) return { ok: false, reason };
    updateName.run(name, id);
    return { ok: true };
  });

  const addRepoTx = db.transaction((id: number, repo: string): ProjectOpResult => {
    if (!selectProject.get(id)) return { ok: false, reason: PROJECT_NOT_FOUND };
    const reason = invalidRepoReason(repo) ?? repoTakenReason(repo);
    if (reason) return { ok: false, reason };
    insertRepo.run(id, repo, new Date().toISOString());
    return { ok: true };
  });

  const removeRepoTx = db.transaction((id: number, repo: string): ProjectOpResult => {
    // プロジェクトで絞らず全体で数える（impl.md「紐付け検証・削除の拒否判定」）
    const linked = countLinkedOpen.get(repo, repo)?.n ?? 0;
    if (linked > 0) return { ok: false, reason: repoRemovalBlockedReason(linked) };
    if (deleteRepo.run(id, repo).changes === 0) {
      return { ok: false, reason: `${repo} はこのプロジェクトにありません` };
    }
    return { ok: true };
  });

  const archiveTx = db.transaction((id: number): ProjectOpResult => {
    const project = selectProject.get(id);
    if (!project) return { ok: false, reason: PROJECT_NOT_FOUND };
    const open = countOpen.get(id)?.n ?? 0;
    if (open > 0) return { ok: false, reason: projectDeleteBlockedReason(open) };
    const now = new Date().toISOString();
    const repos = selectRepos.all(id).map((r) => ({ repo: r.repo, addedAt: r.added_at }));
    const createdAt = selectCreatedAt.get(id)?.created_at ?? now;
    insertArchivedProject.run(id, project.name, JSON.stringify(repos), createdAt, now);
    archiveTasks.run(now, id);
    deleteDoneTasks.run(id);
    deleteProjectRepos.run(id);
    deleteProject.run(id);
    return { ok: true };
  });

  const importTx = db.transaction((configRepos: readonly string[]): ConfigImportPlan => {
    const imported = appState.get(APP_STATE_KEYS.configReposImported) !== null;
    const plan = planConfigImport({
      projectCount: countProjects.get()?.n ?? 0,
      imported,
      configRepos,
    });
    if (plan === 'import') {
      insertProjectWithRepos(DEFAULT_PROJECT_NAME, dedupeRepos(configRepos));
    }
    if (plan !== 'skip') appState.set(APP_STATE_KEYS.configReposImported, '1');
    return plan;
  });

  /** 一意制約違反（保険）は一般的な文言にする */
  function guardUnique<T extends { ok: boolean }>(run: () => T, fallback: T): T {
    try {
      return run();
    } catch (err) {
      if (isUniqueViolation(err)) return fallback;
      throw err;
    }
  }

  return {
    list(): ProjectRecord[] {
      return selectProjects.all().map(toRecord);
    },
    get(id: number): ProjectRecord | null {
      const row = selectProject.get(id);
      return row ? toRecord(row) : null;
    },
    create(name: string, repos: readonly string[]): ProjectCreateResult {
      return guardUnique(() => createTx(name, repos), { ok: false, reason: DUPLICATE_FALLBACK });
    },
    rename(id: number, name: string): ProjectOpResult {
      return guardUnique(() => renameTx(id, name), { ok: false, reason: DUPLICATE_FALLBACK });
    },
    addRepo(id: number, repo: string): ProjectOpResult {
      return guardUnique(() => addRepoTx(id, repo), { ok: false, reason: DUPLICATE_FALLBACK });
    },
    removeRepo(id: number, repo: string): ProjectOpResult {
      return removeRepoTx(id, repo);
    },
    countTasks(id: number): ProjectTaskCounts {
      return { open: countOpen.get(id)?.n ?? 0, done: countDone.get(id)?.n ?? 0 };
    },
    archive(id: number): ProjectOpResult {
      return archiveTx(id);
    },
    importConfigRepos(configRepos: readonly string[]): ConfigImportPlan {
      return importTx(configRepos);
    },
  };
}
