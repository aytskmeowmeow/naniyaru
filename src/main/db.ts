import Database from 'better-sqlite3';
import fs from 'node:fs';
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

/**
 * DB を開き、移行して外部キーを有効にする。notes と tasks は同じ接続を使う。
 * 移行に失敗したら接続を閉じて例外を投げる（DB は失敗した段の前の版のまま残る）
 */
export function openDatabase(userDataDir: string): Db {
  const db = new Database(path.join(userDataDir, 'naniyaru.db'));
  try {
    db.pragma('journal_mode = WAL');
    // テーブルの作り直し中は外部キーの検査を止める。PRAGMA はトランザクションの中では効かない
    db.pragma('foreign_keys = OFF');
    migrate(db, userDataDir);
    db.pragma('foreign_keys = ON');
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

interface MigrationContext {
  db: Db;
  userDataDir: string;
  /** migrate を始めた時点で tasks テーブルがあったか（新しい空の DB ではないか） */
  hadTasksTable: boolean;
}

/** 移行の 1 段。MIGRATIONS の添字 i の段を実行すると版 i + 1 になる */
interface Migration {
  /** トランザクションの外で、run の前に実行する（VACUUM INTO などトランザクション内で使えない処理用） */
  before?: (ctx: MigrationContext) => void;
  run: (db: Db) => void;
}

/**
 * PRAGMA user_version でスキーマを移行する。足りない段だけを版の順に実行する。
 * 段ごとに 1 つのトランザクションに包むので、途中で失敗しても半端な状態にならず、次回の起動でやり直せる。
 */
function migrate(db: Db, userDataDir: string): void {
  const hadTasksTable =
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get() !==
    undefined;
  const current = db.pragma('user_version', { simple: true });
  const version = typeof current === 'number' ? current : 0;
  for (let i = version; i < MIGRATIONS.length; i++) {
    const step = MIGRATIONS[i];
    if (!step) continue;
    step.before?.({ db, userDataDir, hadTasksTable });
    db.transaction((): void => {
      step.run(db);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

/** 段 2 の前処理: 版 1 の DB を naniyaru.v1-backup.db に複製する（ADR-0041） */
function backupBeforeV2(ctx: MigrationContext): void {
  if (!ctx.hadTasksTable) return;
  const dest = path.join(ctx.userDataDir, 'naniyaru.v1-backup.db');
  if (fs.existsSync(dest)) return;
  // 途中で失敗した複製が本来の名前で残ると、次回「既にある」と見て飛ばしてしまうので、一時ファイルに書いて改名する
  const tmp = `${dest}.tmp`;
  fs.rmSync(tmp, { force: true });
  try {
    ctx.db.prepare('VACUUM INTO ?').run(tmp);
    fs.renameSync(tmp, dest);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** 段 1（版 0 → 版 1）: 初期のテーブルと、プロジェクト関連のテーブル・tasks.project_id */
function migrateToV1(db: Db): void {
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
}

/** 段 2（版 1 → 版 2）: stages マスタ・外部キー・リンク用のテーブル（ADR-0033・ADR-0035・ADR-0037・ADR-0040） */
function migrateToV2(db: Db): void {
  db.exec('CREATE TABLE stages (name TEXT PRIMARY KEY)');
  db.exec(
    "INSERT INTO stages (name) VALUES ('waiting'), ('ready'), ('assigned'), ('inProgress'), ('mergeWait')",
  );

  db.exec('ALTER TABLE tasks RENAME TO tasks_v1');
  db.exec('ALTER TABLE project_repos RENAME TO project_repos_v1');
  db.exec('ALTER TABLE archived_tasks RENAME TO archived_tasks_v1');

  db.exec(`CREATE TABLE project_repos (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    repo TEXT NOT NULL COLLATE NOCASE UNIQUE,
    added_at TEXT NOT NULL
  )`);
  // 存在しないプロジェクトを指す行は写さない（ADR-0040）。selectRepos が rowid の順に読むので順を保つ
  db.exec(`INSERT INTO project_repos (project_id, repo, added_at)
    SELECT project_id, repo, added_at FROM project_repos_v1
    WHERE project_id IN (SELECT id FROM projects) ORDER BY rowid`);

  db.exec(`CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    stage TEXT NOT NULL REFERENCES stages(name) ON UPDATE CASCADE ON DELETE RESTRICT,
    last_computed_stage TEXT REFERENCES stages(name) ON UPDATE CASCADE ON DELETE RESTRICT,
    memo TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    done_at TEXT
  )`);
  // project_id が NULL / 存在しないプロジェクトを指す行は写さない。5 値以外のステージは寄せる
  db.exec(`INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, memo, created_at, done_at)
    SELECT id, project_id, title,
      CASE WHEN stage IN (SELECT name FROM stages) THEN stage ELSE 'ready' END,
      CASE WHEN last_computed_stage IN (SELECT name FROM stages) THEN last_computed_stage ELSE NULL END,
      memo, created_at, done_at
    FROM tasks_v1 WHERE project_id IN (SELECT id FROM projects) ORDER BY id`);

  // tasks の続きの番号を引き継ぐ。戻ると新しい id がアーカイブ済みの id と重なる
  const seq = db
    .prepare<[], { n: number }>(
      `SELECT max(
         COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'tasks_v1'), 0),
         COALESCE((SELECT MAX(id) FROM archived_tasks_v1), 0)
       ) AS n`,
    )
    .get();
  db.exec("DELETE FROM sqlite_sequence WHERE name = 'tasks'");
  db.prepare<[number]>("INSERT INTO sqlite_sequence (name, seq) VALUES ('tasks', ?)").run(
    seq?.n ?? 0,
  );

  db.exec(`CREATE TABLE task_github_links (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('issue', 'pr')),
    repo TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL,
    PRIMARY KEY (task_id, kind)
  )`);
  db.exec('CREATE INDEX task_github_links_target ON task_github_links (kind, repo, number)');
  db.exec(`CREATE TABLE task_urls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX task_urls_task ON task_urls (task_id)');
  db.exec(`INSERT INTO task_github_links (task_id, kind, repo, number)
    SELECT id, 'issue', issue_repo, issue_number FROM tasks_v1
    WHERE issue_repo IS NOT NULL AND issue_number IS NOT NULL AND id IN (SELECT id FROM tasks)`);
  db.exec(`INSERT INTO task_github_links (task_id, kind, repo, number)
    SELECT id, 'pr', pr_repo, pr_number FROM tasks_v1
    WHERE pr_repo IS NOT NULL AND pr_number IS NOT NULL AND id IN (SELECT id FROM tasks)`);

  // アーカイブ側。stage 系に外部キーは付けない（ADR-0033）
  db.exec(`CREATE TABLE archived_tasks (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES archived_projects(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    stage TEXT NOT NULL,
    last_computed_stage TEXT,
    memo TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    done_at TEXT,
    archived_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE archived_task_github_links (
    task_id INTEGER NOT NULL REFERENCES archived_tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('issue', 'pr')),
    repo TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL,
    PRIMARY KEY (task_id, kind)
  )`);
  db.exec(`CREATE TABLE archived_task_urls (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES archived_tasks(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`);
  db.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, memo,
      created_at, done_at, archived_at)
    SELECT id, project_id, title, stage, last_computed_stage, memo, created_at, done_at, archived_at
    FROM archived_tasks_v1 WHERE project_id IN (SELECT id FROM archived_projects)`);
  db.exec(`INSERT INTO archived_task_github_links (task_id, kind, repo, number)
    SELECT id, 'issue', issue_repo, issue_number FROM archived_tasks_v1
    WHERE issue_repo IS NOT NULL AND issue_number IS NOT NULL
      AND id IN (SELECT id FROM archived_tasks)`);
  db.exec(`INSERT INTO archived_task_github_links (task_id, kind, repo, number)
    SELECT id, 'pr', pr_repo, pr_number FROM archived_tasks_v1
    WHERE pr_repo IS NOT NULL AND pr_number IS NOT NULL AND id IN (SELECT id FROM archived_tasks)`);

  db.exec('DROP TABLE tasks_v1');
  db.exec('DROP TABLE project_repos_v1');
  db.exec('DROP TABLE archived_tasks_v1');

  // 手順の誤りの保険。違反が 1 行でもあればトランザクションごと巻き戻す
  const violations = db.pragma('foreign_key_check');
  if (Array.isArray(violations) && violations.length > 0) {
    throw new Error(`foreign key check failed (${violations.length} rows)`);
  }
}

const MIGRATIONS: ReadonlyArray<Migration> = [
  { run: migrateToV1 },
  { before: backupBeforeV2, run: migrateToV2 },
];

/** 起動時の突き合わせ用。stages テーブルの中身を返す */
export function readStageNames(db: Db): string[] {
  return db
    .prepare<[], { name: string }>('SELECT name FROM stages')
    .all()
    .map((r) => r.name);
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

/** 一意制約・主キーの違反だけを拾う（外部キー違反などは含めない） */
function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Error &&
    'code' in err &&
    (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY')
  );
}

const ALREADY_LINKED = 'すでに別のタスクに紐づいています';

type LinkKind = 'issue' | 'pr';

// task_github_links を kind ごとに LEFT JOIN して、TaskRow の形（issue_repo など）で返す
const TASK_SELECT = `SELECT t.id, t.title, t.stage, t.last_computed_stage, t.memo,
    i.repo AS issue_repo, i.number AS issue_number, p.repo AS pr_repo, p.number AS pr_number
  FROM tasks t
  LEFT JOIN task_github_links i ON i.task_id = t.id AND i.kind = 'issue'
  LEFT JOIN task_github_links p ON p.task_id = t.id AND p.kind = 'pr'`;

export function openTaskStore(db: Db): TaskStore {
  const selectOpen = db.prepare<[number], TaskRow>(
    `${TASK_SELECT} WHERE t.project_id = ? AND t.done_at IS NULL ORDER BY t.id`,
  );
  const selectOne = db.prepare<[number, number], TaskRow>(
    `${TASK_SELECT} WHERE t.id = ? AND t.project_id = ? AND t.done_at IS NULL`,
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
  const deleteLink = db.prepare<[number, string]>(
    'DELETE FROM task_github_links WHERE task_id = ? AND kind = ?',
  );
  const insertLink = db.prepare<[number, string, string, number]>(
    'INSERT INTO task_github_links (task_id, kind, repo, number) VALUES (?, ?, ?, ?)',
  );
  // 同じ Issue / PR に付く未完了のタスク（プロジェクトでは絞らない）。repo 列は NOCASE
  const countOpenLinked = db.prepare<[string, string, number], { n: number }>(
    `SELECT COUNT(*) AS n FROM task_github_links l JOIN tasks t ON t.id = l.task_id
     WHERE l.kind = ? AND l.repo = ? AND l.number = ? AND t.done_at IS NULL`,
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

  // 同じ Issue / PR に付く未完了のタスクの数え直しと書き込みを 1 つのトランザクションで行う。
  // Issue を紐づけるときは、同じトランザクションで Issue のメモをタスクのメモへ移す
  const linkTx = db.transaction(
    (projectId: number, id: number, kind: LinkKind, ref: IssueRef | null): LinkResult => {
      const task = requireTask(projectId, id);
      if (ref === null) {
        deleteLink.run(id, kind);
        return { ok: true };
      }
      if ((kind === 'issue' ? task.issue : task.pr) !== null) {
        return {
          ok: false,
          reason: `先に今の ${kind === 'issue' ? 'Issue' : 'PR'} の紐付けを外してください`,
        };
      }
      if ((countOpenLinked.get(kind, ref.repo, ref.number)?.n ?? 0) > 0) {
        return { ok: false, reason: ALREADY_LINKED };
      }
      insertLink.run(id, kind, ref.repo, ref.number);
      if (kind === 'issue') {
        const note = selectNote.get(ref.repo, ref.number);
        if (note) {
          // 合わせたメモが長さ上限を超えても切り詰めずに保存する（メモを失わないため）
          updateMemo.run(mergeMemo(task.memo, note.memo), id, projectId);
          deleteNote.run(ref.repo, ref.number);
        }
      }
      return { ok: true };
    },
  );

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
      return linkTx(projectId, id, 'issue', ref);
    },
    linkPr(projectId: number, id: number, ref: IssueRef | null): LinkResult {
      return linkTx(projectId, id, 'pr', ref);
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
  // repo 列は NOCASE なので大文字小文字を区別しない
  const countLinkedOpen = db.prepare<[string], { n: number }>(
    `SELECT COUNT(DISTINCT t.id) AS n FROM task_github_links l JOIN tasks t ON t.id = l.task_id
     WHERE t.done_at IS NULL AND l.repo = ?`,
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
  // tasks / task_github_links / task_urls に列を足すときは archived_* とこの 3 本にも足す（SELECT * にしない）
  const archiveTasks = db.prepare<[string, number]>(
    `INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, memo,
       created_at, done_at, archived_at)
     SELECT id, project_id, title, stage, last_computed_stage, memo, created_at, done_at, ?
     FROM tasks WHERE project_id = ? AND done_at IS NOT NULL`,
  );
  const archiveLinks = db.prepare<[number]>(
    `INSERT INTO archived_task_github_links (task_id, kind, repo, number)
     SELECT l.task_id, l.kind, l.repo, l.number
     FROM task_github_links l JOIN tasks t ON t.id = l.task_id
     WHERE t.project_id = ? AND t.done_at IS NOT NULL`,
  );
  const archiveUrls = db.prepare<[number]>(
    `INSERT INTO archived_task_urls (id, task_id, url, label, created_at)
     SELECT u.id, u.task_id, u.url, u.label, u.created_at
     FROM task_urls u JOIN tasks t ON t.id = u.task_id
     WHERE t.project_id = ? AND t.done_at IS NOT NULL`,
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
    const id = Number(insertProject.run(name, now).lastInsertRowid);
    for (const repo of repos) insertRepo.run(id, repo, now);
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
    // 未完了タスクが紐づくリポジトリは外せない（ADR-0019）。件数はプロジェクトで絞らず全体で数える。
    // 別のプロジェクトのタスクに紐づいたまま残った古いタスクを数え漏らすと、
    // リポジトリを入れ直したときにそのタスクの状態を取得できなくなるため
    const linked = countLinkedOpen.get(repo)?.n ?? 0;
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
    archiveLinks.run(id);
    archiveUrls.run(id);
    // リンクは ON DELETE CASCADE で一緒に消える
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
