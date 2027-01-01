import Database from 'better-sqlite3';
import path from 'node:path';
import { createsCycle } from '../shared/dependency';
import { REPO_NAME_RE } from '../shared/parse';
import {
  dedupeRepos,
  planConfigImport,
  projectDeleteBlockedReason,
  repoRemovalBlockedReason,
  type ConfigImportPlan,
} from '../shared/project';
import { isStage, type TaskRecord } from '../shared/task';
import { MAX_TASK_URLS, parseTaskUrlInput, TASK_URL_LIMIT_REASON } from '../shared/taskUrl';
import type { IssueRef, LinkResult, Stage, TaskDependency, TaskUrlRecord } from '../shared/types';

/**
 * ローカル専用の DB（タスクとプロジェクト）。
 * 中身は GitHub へ送らず、ログにも出さない（このモジュールはメモ本文を console に出力しない）。
 */
export type Db = Database.Database;

export const MAX_MEMO_LENGTH = 20_000;

/**
 * DB を開き、移行して外部キーを有効にする。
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
  const current = db.pragma('user_version', { simple: true });
  const version = typeof current === 'number' ? current : 0;
  for (let i = version; i < MIGRATIONS.length; i++) {
    const step = MIGRATIONS[i];
    if (!step) continue;
    step.before?.({ db, userDataDir });
    db.transaction((): void => {
      step.run(db);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

/** 版 1: 全テーブルを作る（stages マスタ・外部キー・リンク用のテーブル。ADR-0035・ADR-0037・ADR-0068）。app_state は最後に作る */
function createV1(db: Db): void {
  db.exec('CREATE TABLE stages (name TEXT PRIMARY KEY)');
  db.exec(
    "INSERT INTO stages (name) VALUES ('waiting'), ('ready'), ('assigned'), ('inProgress'), ('mergeWait')",
  );
  db.exec(`CREATE TABLE projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE project_repos (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
    repo TEXT NOT NULL COLLATE NOCASE UNIQUE,
    added_at TEXT NOT NULL
  )`);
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
  // アーカイブ側。stage 系に外部キーは付けない（ADR-0068）
  db.exec(`CREATE TABLE archived_projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    repos TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT NOT NULL
  )`);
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
  db.exec(`CREATE TABLE app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`);
}

/** 版 2: タスク間の依存関係テーブルとアーカイブ側テーブルを追加する */
function migrateV2(db: Db): void {
  db.exec('CREATE UNIQUE INDEX tasks_project_id_id ON tasks (project_id, id)');
  db.exec(`CREATE TABLE task_dependencies (
    project_id INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    depends_on_task_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (task_id, depends_on_task_id),
    CHECK (task_id != depends_on_task_id),
    FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, depends_on_task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE
  )`);
  db.exec('CREATE INDEX task_dependencies_depends_on ON task_dependencies (depends_on_task_id)');
  db.exec('CREATE UNIQUE INDEX archived_tasks_project_id_id ON archived_tasks (project_id, id)');
  db.exec(`CREATE TABLE archived_task_dependencies (
    project_id INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    depends_on_task_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (task_id, depends_on_task_id),
    CHECK (task_id != depends_on_task_id),
    FOREIGN KEY (project_id, task_id) REFERENCES archived_tasks(project_id, id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, depends_on_task_id) REFERENCES archived_tasks(project_id, id) ON DELETE CASCADE
  )`);
}

/**
 * 版 3: ステージに releaseWait を足し、assigned を無くして ready にまとめる。archived_tasks は変えない。
 * 移行中は外部キーの検査が止まっているので、tasks を書き換えてから stages の assigned を消す。
 * last_computed_stage も書き換えて、次の計算で「変わった」とみなされないようにする（ADR-0069）
 */
function migrateV3(db: Db): void {
  db.exec("INSERT INTO stages (name) VALUES ('releaseWait')");
  db.exec("UPDATE tasks SET stage = 'ready' WHERE stage = 'assigned'");
  db.exec("UPDATE tasks SET last_computed_stage = 'ready' WHERE last_computed_stage = 'assigned'");
  db.exec("DELETE FROM stages WHERE name = 'assigned'");
}

/**
 * 版 4: ステージに backlog を足し、waiting を無くして ready にまとめる。archived_tasks は変えない。
 * 順序と last_computed_stage を書き換える理由は版 3 の段と同じ
 */
function migrateV4(db: Db): void {
  db.exec("INSERT INTO stages (name) VALUES ('backlog')");
  db.exec("UPDATE tasks SET stage = 'ready' WHERE stage = 'waiting'");
  db.exec("UPDATE tasks SET last_computed_stage = 'ready' WHERE last_computed_stage = 'waiting'");
  db.exec("DELETE FROM stages WHERE name = 'waiting'");
}

const MIGRATIONS: ReadonlyArray<Migration> = [
  { run: createV1 },
  { run: migrateV2 },
  { run: migrateV3 },
  { run: migrateV4 },
];

/** 起動時の突き合わせ用。stages テーブルの中身を返す */
export function readStageNames(db: Db): string[] {
  return db
    .prepare<[], { name: string }>('SELECT name FROM stages')
    .all()
    .map((r) => r.name);
}

export interface ImportTaskItem {
  title: string;
  issue: IssueRef;
  stage: Stage;
  lastComputedStage: Stage | null;
}

export interface ImportTasksResult {
  createdIds: number[];
  skippedCount: number;
}

/**
 * タスクの読み書き。すべてのメソッドは projectId のプロジェクトのタスクだけを対象にする
 * （別プロジェクトのタスク id を渡されても見つからない扱いになる）
 */
export interface TaskStore {
  /** 未完了のタスクを id 順に返す */
  list(projectId: number): TaskRecord[];
  /** 新規タスクを「バックログ」で作り、id を返す */
  create(projectId: number, title: string): number;
  rename(projectId: number, id: number, title: string): void;
  /** 手動のステージ変更。stage だけを更新する */
  setStage(projectId: number, id: number, stage: Stage): void;
  setMemo(projectId: number, id: number, memo: string): void;
  /** Issue を紐づける（null で外す） */
  linkIssue(projectId: number, id: number, ref: IssueRef | null): LinkResult;
  linkPr(projectId: number, id: number, ref: IssueRef | null): LinkResult;
  /**
   * 関連リンクを足す（受け付け条件と 5 件の上限を確かめる）。
   * 以下 3 つは、タスクが見つからないときも例外を投げずに { ok: false } を返す
   */
  addUrl(projectId: number, taskId: number, url: string, label: string): LinkResult;
  /** 関連リンクの URL とラベルを置き換える。そのタスクのリンクでなければ { ok: false } */
  updateUrl(
    projectId: number,
    taskId: number,
    urlId: number,
    url: string,
    label: string,
  ): LinkResult;
  /** 関連リンクを消す。そのタスクのリンクでなくても { ok: true }（何も消さない） */
  removeUrl(projectId: number, taskId: number, urlId: number): LinkResult;
  /**
   * taskId のタスクが dependsOnId のタスクを待つ関係を登録する。taskId は未完了、相手は完了済みでもよい。
   * 自分自身・別のプロジェクト・登録済み・循環は { ok: false }
   */
  addDependency(projectId: number, taskId: number, dependsOnId: number): LinkResult;
  /** 依存関係を消す。登録が無くても { ok: true }（何も消さない） */
  removeDependency(projectId: number, taskId: number, dependsOnId: number): LinkResult;
  /** 未完了のタスクごとの相手（id 順）。相手が無いタスクは入れない */
  listDependencies(projectId: number): Map<number, TaskDependency[]>;
  /** 依存関係の相手の選択肢にする全タスク（完了済みを含む）を id 順に返す */
  listDependencyCandidates(projectId: number): TaskDependency[];
  /** 完了にする（行は消さない） */
  complete(projectId: number, id: number): void;
  /** reconcile の結果を書く。stage と last_computed_stage だけを更新する */
  applyReconcile(
    projectId: number,
    id: number,
    stage: Stage,
    lastComputedStage: Stage | null,
  ): void;
  /** 1 トランザクションで Issue を一括インポートしてタスクを作成する（未完了重複はスキップ） */
  importIssues(projectId: number, items: readonly ImportTaskItem[]): ImportTasksResult;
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

interface TaskUrlRow {
  id: number;
  task_id: number;
  url: string;
  label: string;
}

function toRef(repo: string | null, number: number | null): IssueRef | null {
  return repo !== null && number !== null ? { repo, number } : null;
}

function toRecord(row: TaskRow, urls: TaskUrlRecord[]): TaskRecord | null {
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
    urls,
  };
}

const OPERATION_FAILED = '操作に失敗しました';

/** 一意制約・主キーの違反だけを拾う（外部キー違反などは含めない） */
function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Error &&
    'code' in err &&
    (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY')
  );
}

const ALREADY_LINKED = 'すでに別のタスクに紐づいています';
const TASK_NOT_FOUND_REASON = 'タスクが見つかりません';

type LinkKind = 'issue' | 'pr';

// task_github_links を kind ごとに LEFT JOIN して、TaskRow の形（issue_repo など）で返す
const TASK_SELECT = `SELECT t.id, t.title, t.stage, t.last_computed_stage, t.memo,
    i.repo AS issue_repo, i.number AS issue_number, p.repo AS pr_repo, p.number AS pr_number
  FROM tasks t
  LEFT JOIN task_github_links i ON i.task_id = t.id AND i.kind = 'issue'
  LEFT JOIN task_github_links p ON p.task_id = t.id AND p.kind = 'pr'`;

function groupUrlsByTask(rows: readonly TaskUrlRow[]): Map<number, TaskUrlRecord[]> {
  const map = new Map<number, TaskUrlRecord[]>();
  for (const r of rows) {
    const list = map.get(r.task_id) ?? [];
    list.push({ id: r.id, url: r.url, label: r.label });
    map.set(r.task_id, list);
  }
  return map;
}

/** 依存関係の相手のタスクの行 */
interface DependencyTaskRow {
  id: number;
  title: string;
  stage: string;
  done_at: string | null;
}

interface DependencyRow extends DependencyTaskRow {
  /** 待つ側のタスクの id */
  task_id: number;
}

function toDependency(row: DependencyTaskRow): TaskDependency | null {
  if (!isStage(row.stage)) return null;
  return { id: row.id, title: row.title, stage: row.stage, doneAt: row.done_at };
}

function groupDependenciesByTask(rows: readonly DependencyRow[]): Map<number, TaskDependency[]> {
  const map = new Map<number, TaskDependency[]>();
  for (const row of rows) {
    const dependency = toDependency(row);
    if (!dependency) continue;
    const list = map.get(row.task_id) ?? [];
    list.push(dependency);
    map.set(row.task_id, list);
  }
  return map;
}

// 待つ側（t）と相手（d）を結んで、相手の情報を返す。呼び出し側で WHERE と ORDER BY を足す
const DEPENDENCY_SELECT = `SELECT dep.task_id, d.id, d.title, d.stage, d.done_at
  FROM task_dependencies dep
  JOIN tasks t ON t.id = dep.task_id
  JOIN tasks d ON d.id = dep.depends_on_task_id`;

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
  const insertImported = db.prepare<[number, string, string, string | null, string, string]>(
    'INSERT INTO tasks (project_id, title, stage, last_computed_stage, memo, created_at) VALUES (?, ?, ?, ?, ?, ?)',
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

  const selectOpenUrls = db.prepare<[number], TaskUrlRow>(
    `SELECT u.id, u.task_id, u.url, u.label FROM task_urls u JOIN tasks t ON t.id = u.task_id
     WHERE t.project_id = ? AND t.done_at IS NULL ORDER BY u.id`,
  );
  const selectTaskUrls = db.prepare<[number], TaskUrlRow>(
    'SELECT id, task_id, url, label FROM task_urls WHERE task_id = ? ORDER BY id',
  );
  const countOpenTask = db.prepare<[number, number], { n: number }>(
    'SELECT COUNT(*) AS n FROM tasks WHERE id = ? AND project_id = ? AND done_at IS NULL',
  );
  const countTaskUrls = db.prepare<[number], { n: number }>(
    'SELECT COUNT(*) AS n FROM task_urls WHERE task_id = ?',
  );
  const insertUrl = db.prepare<[number, string, string, string]>(
    'INSERT INTO task_urls (task_id, url, label, created_at) VALUES (?, ?, ?, ?)',
  );
  const updateUrlRow = db.prepare<[string, string, number, number]>(
    'UPDATE task_urls SET url = ?, label = ? WHERE id = ? AND task_id = ?',
  );
  const deleteUrlRow = db.prepare<[number, number]>(
    'DELETE FROM task_urls WHERE id = ? AND task_id = ?',
  );

  const selectOpenDependencies = db.prepare<[number], DependencyRow>(
    `${DEPENDENCY_SELECT} WHERE dep.project_id = ? AND t.done_at IS NULL
     ORDER BY dep.task_id, d.id`,
  );
  const selectDependencyCandidates = db.prepare<[number], DependencyTaskRow>(
    'SELECT id, title, stage, done_at FROM tasks WHERE project_id = ? ORDER BY id',
  );
  const selectEdges = db.prepare<[number], { task_id: number; depends_on_task_id: number }>(
    'SELECT task_id, depends_on_task_id FROM task_dependencies WHERE project_id = ?',
  );
  const countProjectTask = db.prepare<[number, number], { n: number }>(
    'SELECT COUNT(*) AS n FROM tasks WHERE id = ? AND project_id = ?',
  );
  const insertDependency = db.prepare<[number, number, number, string]>(
    `INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at)
     VALUES (?, ?, ?, ?)`,
  );
  const deleteDependency = db.prepare<[number, number, number]>(
    'DELETE FROM task_dependencies WHERE project_id = ? AND task_id = ? AND depends_on_task_id = ?',
  );

  function toUrlRecord(row: TaskUrlRow): TaskUrlRecord {
    return { id: row.id, url: row.url, label: row.label };
  }

  function requireTask(projectId: number, id: number): TaskRecord {
    const row = selectOne.get(id, projectId);
    const rec = row ? toRecord(row, selectTaskUrls.all(id).map(toUrlRecord)) : null;
    if (!rec) throw new Error('task not found');
    return rec;
  }

  function isOpenTask(projectId: number, taskId: number): boolean {
    return (countOpenTask.get(taskId, projectId)?.n ?? 0) > 0;
  }

  const addUrlTx = db.transaction(
    (projectId: number, taskId: number, url: string, label: string): LinkResult => {
      if (!isOpenTask(projectId, taskId)) return { ok: false, reason: OPERATION_FAILED };
      const parsed = parseTaskUrlInput(url, label);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      if ((countTaskUrls.get(taskId)?.n ?? 0) >= MAX_TASK_URLS) {
        return { ok: false, reason: TASK_URL_LIMIT_REASON };
      }
      insertUrl.run(taskId, parsed.url, parsed.label, new Date().toISOString());
      return { ok: true };
    },
  );

  const updateUrlTx = db.transaction(
    (projectId: number, taskId: number, urlId: number, url: string, label: string): LinkResult => {
      if (!isOpenTask(projectId, taskId)) return { ok: false, reason: OPERATION_FAILED };
      const parsed = parseTaskUrlInput(url, label);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      if (updateUrlRow.run(parsed.url, parsed.label, urlId, taskId).changes === 0) {
        return { ok: false, reason: OPERATION_FAILED };
      }
      return { ok: true };
    },
  );

  const removeUrlTx = db.transaction(
    (projectId: number, taskId: number, urlId: number): LinkResult => {
      if (!isOpenTask(projectId, taskId)) return { ok: false, reason: OPERATION_FAILED };
      deleteUrlRow.run(urlId, taskId);
      return { ok: true };
    },
  );

  // 確認（循環・重複など）と書き込みを 1 つのトランザクションで行う。呼び出しは immediate にする
  const addDependencyTx = db.transaction(
    (projectId: number, taskId: number, dependsOnId: number): LinkResult => {
      if (!isOpenTask(projectId, taskId)) return { ok: false, reason: OPERATION_FAILED };
      if (taskId === dependsOnId) return { ok: false, reason: '自分自身は登録できません' };
      if ((countProjectTask.get(dependsOnId, projectId)?.n ?? 0) === 0) {
        return { ok: false, reason: '相手のタスクがこのプロジェクトにありません' };
      }
      const edges = selectEdges
        .all(projectId)
        .map((r) => ({ taskId: r.task_id, dependsOnId: r.depends_on_task_id }));
      if (edges.some((e) => e.taskId === taskId && e.dependsOnId === dependsOnId)) {
        return { ok: false, reason: 'すでに登録されています' };
      }
      if (createsCycle(edges, taskId, dependsOnId)) {
        return { ok: false, reason: '依存関係が循環するため登録できません' };
      }
      insertDependency.run(projectId, taskId, dependsOnId, new Date().toISOString());
      return { ok: true };
    },
  );

  const removeDependencyTx = db.transaction(
    (projectId: number, taskId: number, dependsOnId: number): LinkResult => {
      if (!isOpenTask(projectId, taskId)) return { ok: false, reason: OPERATION_FAILED };
      deleteDependency.run(projectId, taskId, dependsOnId);
      return { ok: true };
    },
  );

  // 同じ Issue / PR に付く未完了のタスクの数え直しと書き込みを 1 つのトランザクションで行う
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
      return { ok: true };
    },
  );

  // 未完了重複チェック・タスク作成・Issue 紐づけを 1 トランザクションで行う
  const importIssuesTx = db.transaction(
    (projectId: number, items: readonly ImportTaskItem[]): ImportTasksResult => {
      const seen = new Set<string>();
      const createdIds: number[] = [];
      let skippedCount = 0;
      const now = new Date().toISOString();
      for (const item of items) {
        const key = `${item.issue.repo.toLowerCase()}#${item.issue.number}`;
        if (
          seen.has(key) ||
          (countOpenLinked.get('issue', item.issue.repo, item.issue.number)?.n ?? 0) > 0
        ) {
          skippedCount += 1;
          continue;
        }
        seen.add(key);
        const res = insertImported.run(
          projectId,
          item.title,
          item.stage,
          item.lastComputedStage,
          '',
          now,
        );
        const taskId = Number(res.lastInsertRowid);
        insertLink.run(taskId, 'issue', item.issue.repo, item.issue.number);
        createdIds.push(taskId);
      }
      return { createdIds, skippedCount };
    },
  );

  return {
    list(projectId: number): TaskRecord[] {
      const urlsByTask = groupUrlsByTask(selectOpenUrls.all(projectId));
      const out: TaskRecord[] = [];
      for (const row of selectOpen.all(projectId)) {
        const rec = toRecord(row, urlsByTask.get(row.id) ?? []);
        if (rec) out.push(rec);
      }
      return out;
    },
    create(projectId: number, title: string): number {
      const res = insert.run(projectId, title, 'backlog', '', new Date().toISOString());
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
    addUrl(projectId: number, taskId: number, url: string, label: string): LinkResult {
      return addUrlTx(projectId, taskId, url, label);
    },
    updateUrl(
      projectId: number,
      taskId: number,
      urlId: number,
      url: string,
      label: string,
    ): LinkResult {
      return updateUrlTx(projectId, taskId, urlId, url, label);
    },
    removeUrl(projectId: number, taskId: number, urlId: number): LinkResult {
      return removeUrlTx(projectId, taskId, urlId);
    },
    addDependency(projectId: number, taskId: number, dependsOnId: number): LinkResult {
      // 書き込みのロックを先に取り、アプリと CLI が同時に操作しても循環ができないようにする
      return addDependencyTx.immediate(projectId, taskId, dependsOnId);
    },
    removeDependency(projectId: number, taskId: number, dependsOnId: number): LinkResult {
      return removeDependencyTx.immediate(projectId, taskId, dependsOnId);
    },
    listDependencies(projectId: number): Map<number, TaskDependency[]> {
      return groupDependenciesByTask(selectOpenDependencies.all(projectId));
    },
    listDependencyCandidates(projectId: number): TaskDependency[] {
      return selectDependencyCandidates
        .all(projectId)
        .map(toDependency)
        .filter((d) => d !== null);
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
    importIssues(projectId: number, items: readonly ImportTaskItem[]): ImportTasksResult {
      return importIssuesTx(projectId, items);
    },
  };
}

/** CLI 向けのタスクレコード（完了済み・プロジェクト情報・日時を含む） */
export interface CliTaskRecord extends TaskRecord {
  projectId: number;
  projectName: string;
  createdAt: string;
  doneAt: string | null;
  /** 待っている相手（id 順）。ブロックが外れた相手も含む */
  dependencies: TaskDependency[];
}

export interface CliTaskListFilter {
  projectId?: number;
  stage?: Stage;
  issue?: IssueRef;
  pr?: IssueRef;
  includeDone?: boolean;
}

export interface CliCreateTaskInput {
  projectId: number;
  title: string;
  stage: Stage;
  memo: string;
  issue: IssueRef | null;
  pr: IssueRef | null;
}

export type CliCreateTaskResult = { ok: true; id: number } | { ok: false; reason: string };
export type CliAddUrlResult = { ok: true; url: TaskUrlRecord } | { ok: false; reason: string };

export interface CliTaskStore {
  getById(id: number): CliTaskRecord | null;
  list(filter: CliTaskListFilter): CliTaskRecord[];
  /** 1 トランザクションでタスク作成・ステージ・メモ・Issue/PR 紐づけを行う */
  createWithOptions(input: CliCreateTaskInput): CliCreateTaskResult;
  /** 1 トランザクションで Issue / PR の紐づけを付け替える */
  replaceLink(projectId: number, id: number, kind: LinkKind, ref: IssueRef): LinkResult;
  /** 関連リンクを追加し、採番されたレコードを返す */
  addUrl(projectId: number, taskId: number, url: string, label: string): CliAddUrlResult;
}

interface CliTaskRow extends TaskRow {
  project_id: number;
  project_name: string;
  created_at: string;
  done_at: string | null;
}

const CLI_TASK_SELECT = `SELECT t.id, t.project_id, prj.name AS project_name,
    t.title, t.stage, t.last_computed_stage, t.memo, t.created_at, t.done_at,
    i.repo AS issue_repo, i.number AS issue_number, p.repo AS pr_repo, p.number AS pr_number
  FROM tasks t
  JOIN projects prj ON prj.id = t.project_id
  LEFT JOIN task_github_links i ON i.task_id = t.id AND i.kind = 'issue'
  LEFT JOIN task_github_links p ON p.task_id = t.id AND p.kind = 'pr'`;

function toCliRecord(
  row: CliTaskRow,
  urls: TaskUrlRecord[],
  dependencies: TaskDependency[],
): CliTaskRecord | null {
  const base = toRecord(row, urls);
  if (!base) return null;
  return {
    ...base,
    projectId: row.project_id,
    projectName: row.project_name,
    createdAt: row.created_at,
    doneAt: row.done_at,
    dependencies,
  };
}

export function openCliTaskStore(db: Db): CliTaskStore {
  // CLI は完了済みのタスクも出すので、待つ側の完了は問わず読む
  const selectAllDependencies = db.prepare<[], DependencyRow>(
    `${DEPENDENCY_SELECT} ORDER BY dep.task_id, d.id`,
  );
  const selectDependenciesByTask = db.prepare<[number], DependencyRow>(
    `${DEPENDENCY_SELECT} WHERE dep.task_id = ? ORDER BY d.id`,
  );
  const selectById = db.prepare<[number], CliTaskRow>(`${CLI_TASK_SELECT} WHERE t.id = ?`);
  const selectAll = db.prepare<[], CliTaskRow>(`${CLI_TASK_SELECT} ORDER BY t.id`);
  const selectAllUrls = db.prepare<[], TaskUrlRow>(
    'SELECT id, task_id, url, label FROM task_urls ORDER BY id',
  );
  const selectUrlsByTask = db.prepare<[number], TaskUrlRow>(
    'SELECT id, task_id, url, label FROM task_urls WHERE task_id = ? ORDER BY id',
  );
  const selectOpenTask = db.prepare<[number, number], { id: number }>(
    'SELECT id FROM tasks WHERE id = ? AND project_id = ? AND done_at IS NULL',
  );
  const insertTask = db.prepare<[number, string, string, string, string]>(
    'INSERT INTO tasks (project_id, title, stage, memo, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const deleteLink = db.prepare<[number, string]>(
    'DELETE FROM task_github_links WHERE task_id = ? AND kind = ?',
  );
  const insertLink = db.prepare<[number, string, string, number]>(
    'INSERT INTO task_github_links (task_id, kind, repo, number) VALUES (?, ?, ?, ?)',
  );
  const countOpenLinked = db.prepare<[string, string, number], { n: number }>(
    `SELECT COUNT(*) AS n FROM task_github_links l JOIN tasks t ON t.id = l.task_id
     WHERE l.kind = ? AND l.repo = ? AND l.number = ? AND t.done_at IS NULL`,
  );
  const countOpenLinkedOther = db.prepare<[string, string, number, number], { n: number }>(
    `SELECT COUNT(*) AS n FROM task_github_links l JOIN tasks t ON t.id = l.task_id
     WHERE l.kind = ? AND l.repo = ? AND l.number = ? AND t.done_at IS NULL AND t.id != ?`,
  );
  const countTaskUrls = db.prepare<[number], { n: number }>(
    'SELECT COUNT(*) AS n FROM task_urls WHERE task_id = ?',
  );
  const insertTaskUrl = db.prepare<[number, string, string, string]>(
    'INSERT INTO task_urls (task_id, url, label, created_at) VALUES (?, ?, ?, ?)',
  );

  const createTx = db.transaction((input: CliCreateTaskInput): CliCreateTaskResult => {
    if (input.memo.length > MAX_MEMO_LENGTH) {
      return { ok: false, reason: `メモは ${MAX_MEMO_LENGTH} 文字以内で入力してください` };
    }
    if (input.issue !== null) {
      if ((countOpenLinked.get('issue', input.issue.repo, input.issue.number)?.n ?? 0) > 0) {
        return { ok: false, reason: ALREADY_LINKED };
      }
    }
    if (input.pr !== null) {
      if ((countOpenLinked.get('pr', input.pr.repo, input.pr.number)?.n ?? 0) > 0) {
        return { ok: false, reason: ALREADY_LINKED };
      }
    }
    const res = insertTask.run(
      input.projectId,
      input.title,
      input.stage,
      input.memo,
      new Date().toISOString(),
    );
    const id = Number(res.lastInsertRowid);
    if (input.issue !== null) {
      insertLink.run(id, 'issue', input.issue.repo, input.issue.number);
    }
    if (input.pr !== null) {
      insertLink.run(id, 'pr', input.pr.repo, input.pr.number);
    }
    return { ok: true, id };
  });

  const replaceLinkTx = db.transaction(
    (projectId: number, id: number, kind: LinkKind, ref: IssueRef): LinkResult => {
      if (!selectOpenTask.get(id, projectId)) return { ok: false, reason: TASK_NOT_FOUND_REASON };
      if ((countOpenLinkedOther.get(kind, ref.repo, ref.number, id)?.n ?? 0) > 0) {
        return { ok: false, reason: ALREADY_LINKED };
      }
      deleteLink.run(id, kind);
      insertLink.run(id, kind, ref.repo, ref.number);
      return { ok: true };
    },
  );

  const addUrlTx = db.transaction(
    (projectId: number, taskId: number, urlInput: string, labelInput: string): CliAddUrlResult => {
      const checked = parseTaskUrlInput(urlInput, labelInput);
      if (!checked.ok) return { ok: false, reason: checked.reason };
      if (!selectOpenTask.get(taskId, projectId)) {
        return { ok: false, reason: TASK_NOT_FOUND_REASON };
      }
      if ((countTaskUrls.get(taskId)?.n ?? 0) >= MAX_TASK_URLS) {
        return { ok: false, reason: TASK_URL_LIMIT_REASON };
      }
      const res = insertTaskUrl.run(taskId, checked.url, checked.label, new Date().toISOString());
      return {
        ok: true,
        url: { id: Number(res.lastInsertRowid), url: checked.url, label: checked.label },
      };
    },
  );

  return {
    getById(id: number): CliTaskRecord | null {
      const row = selectById.get(id);
      if (!row) return null;
      const urls = selectUrlsByTask.all(id).map((u) => ({ id: u.id, url: u.url, label: u.label }));
      const dependencies = groupDependenciesByTask(selectDependenciesByTask.all(id)).get(id) ?? [];
      return toCliRecord(row, urls, dependencies);
    },
    list(filter: CliTaskListFilter): CliTaskRecord[] {
      const urlsByTask = groupUrlsByTask(selectAllUrls.all());
      const dependenciesByTask = groupDependenciesByTask(selectAllDependencies.all());
      const issueRepoLower = filter.issue?.repo.toLowerCase() ?? null;
      const prRepoLower = filter.pr?.repo.toLowerCase() ?? null;
      const out: CliTaskRecord[] = [];
      for (const row of selectAll.all()) {
        if (filter.projectId !== undefined && row.project_id !== filter.projectId) continue;
        if (!filter.includeDone && row.done_at !== null) continue;
        if (filter.stage !== undefined && row.stage !== filter.stage) continue;
        if (filter.issue !== undefined) {
          if (
            row.issue_repo === null ||
            row.issue_number !== filter.issue.number ||
            row.issue_repo.toLowerCase() !== issueRepoLower
          ) {
            continue;
          }
        }
        if (filter.pr !== undefined) {
          if (
            row.pr_repo === null ||
            row.pr_number !== filter.pr.number ||
            row.pr_repo.toLowerCase() !== prRepoLower
          ) {
            continue;
          }
        }
        const rec = toCliRecord(
          row,
          urlsByTask.get(row.id) ?? [],
          dependenciesByTask.get(row.id) ?? [],
        );
        if (rec) out.push(rec);
      }
      return out;
    },
    createWithOptions(input: CliCreateTaskInput): CliCreateTaskResult {
      return createTx(input);
    },
    replaceLink(projectId: number, id: number, kind: LinkKind, ref: IssueRef): LinkResult {
      return replaceLinkTx(projectId, id, kind, ref);
    },
    addUrl(projectId: number, taskId: number, url: string, label: string): CliAddUrlResult {
      return addUrlTx(projectId, taskId, url, label);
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
  // tasks / task_github_links / task_urls / task_dependencies に列を足すときは archived_* とこの 4 本にも足す（SELECT * にしない）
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
  const archiveDependencies = db.prepare<[number]>(
    `INSERT INTO archived_task_dependencies (project_id, task_id, depends_on_task_id, created_at)
     SELECT d.project_id, d.task_id, d.depends_on_task_id, d.created_at
     FROM task_dependencies d
     WHERE d.project_id = ?`,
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
    archiveDependencies.run(id);
    // リンク・依存関係は ON DELETE CASCADE で一緒に消える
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
