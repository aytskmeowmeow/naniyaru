// 受け入れテスト: タスク間の依存関係テーブルの追加（docs/task-deps/acceptance.md の AC-1〜AC-8）
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, openProjectStore, openTaskStore, type Db } from '../../../src/main/db';

const T = '2026-12-20T00:00:00.000Z';

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-task-deps-ac-'));
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function dbFilePath(): string {
  return path.join(dir, 'naniyaru.db');
}

function userVersion(db: Database.Database): number {
  const v = db.pragma('user_version', { simple: true });
  return typeof v === 'number' ? v : -1;
}

function foreignKeysEnabled(db: Database.Database): number {
  const v = db.pragma('foreign_keys', { simple: true });
  return typeof v === 'number' ? v : -1;
}

interface TableColumnInfo {
  name: string;
  type: string;
  notnull: number;
}

function tableColumns(db: Database.Database, table: string): TableColumnInfo[] {
  return db
    .prepare<[], TableColumnInfo>(`SELECT name, type, "notnull" FROM pragma_table_info('${table}')`)
    .all();
}

function tableNames(db: Database.Database): string[] {
  return db
    .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => r.name);
}

function indexNames(db: Database.Database): string[] {
  return db
    .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all()
    .map((r) => r.name);
}

interface IndexListRow {
  name: string;
  unique: number;
}

interface IndexInfoRow {
  seqno: number;
  name: string;
}

function getIndexMeta(
  db: Database.Database,
  table: string,
  indexName: string,
): { unique: number; columns: string[] } | null {
  const list = db
    .prepare<[], IndexListRow>(`SELECT name, "unique" FROM pragma_index_list('${table}')`)
    .all();
  const found = list.find((row) => row.name === indexName);
  if (found === undefined) return null;
  const cols = db
    .prepare<[], IndexInfoRow>(
      `SELECT seqno, name FROM pragma_index_info('${indexName}') ORDER BY seqno`,
    )
    .all()
    .map((row) => row.name);
  return { unique: found.unique, columns: cols };
}

function constraintCode(run: () => void): string | null {
  try {
    run();
  } catch (err) {
    if (err instanceof Error && 'code' in err && typeof err.code === 'string') return err.code;
    throw err;
  }
  return null;
}

/** 版 1 のスキーマと全テーブルの既存データを作成する */
function createV1WithSampleData(): void {
  const db = new Database(dbFilePath());
  db.exec(`
    CREATE TABLE stages (name TEXT PRIMARY KEY);
    INSERT INTO stages (name) VALUES ('waiting'), ('ready'), ('assigned'), ('inProgress'), ('mergeWait');
    CREATE TABLE projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE project_repos (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
      repo TEXT NOT NULL COLLATE NOCASE UNIQUE,
      added_at TEXT NOT NULL
    );
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
      title TEXT NOT NULL,
      stage TEXT NOT NULL REFERENCES stages(name) ON UPDATE CASCADE ON DELETE RESTRICT,
      last_computed_stage TEXT REFERENCES stages(name) ON UPDATE CASCADE ON DELETE RESTRICT,
      memo TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      done_at TEXT
    );
    CREATE TABLE task_github_links (
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('issue', 'pr')),
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      PRIMARY KEY (task_id, kind)
    );
    CREATE INDEX task_github_links_target ON task_github_links (kind, repo, number);
    CREATE TABLE task_urls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX task_urls_task ON task_urls (task_id);
    CREATE TABLE archived_projects (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      repos TEXT NOT NULL,
      created_at TEXT NOT NULL,
      archived_at TEXT NOT NULL
    );
    CREATE TABLE archived_tasks (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES archived_projects(id) ON DELETE RESTRICT,
      title TEXT NOT NULL,
      stage TEXT NOT NULL,
      last_computed_stage TEXT,
      memo TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      done_at TEXT,
      archived_at TEXT NOT NULL
    );
    CREATE TABLE archived_task_github_links (
      task_id INTEGER NOT NULL REFERENCES archived_tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('issue', 'pr')),
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL,
      PRIMARY KEY (task_id, kind)
    );
    CREATE TABLE archived_task_urls (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES archived_tasks(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}');
    INSERT INTO project_repos (project_id, repo, added_at) VALUES (1, 'me/api', '${T}');
    INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, memo, created_at, done_at) VALUES
      (1, 1, 'open task', 'ready', 'ready', 'memo1', '${T}', NULL),
      (2, 1, 'done task', 'mergeWait', 'mergeWait', 'memo2', '${T}', '${T}');
    INSERT INTO task_github_links (task_id, kind, repo, number) VALUES
      (1, 'issue', 'me/api', 10),
      (2, 'pr', 'me/api', 20);
    INSERT INTO task_urls (id, task_id, url, label, created_at) VALUES
      (1, 1, 'https://example.com/spec', 'spec', '${T}');
    INSERT INTO archived_projects (id, name, repos, created_at, archived_at) VALUES
      (9, 'old', '["me/old"]', '${T}', '${T}');
    INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, memo, created_at, done_at, archived_at) VALUES
      (90, 9, 'old task', 'ready', NULL, 'old memo', '${T}', '${T}', '${T}');
    INSERT INTO archived_task_github_links (task_id, kind, repo, number) VALUES
      (90, 'issue', 'me/old', 1);
    INSERT INTO archived_task_urls (id, task_id, url, label, created_at) VALUES
      (90, 90, 'https://example.com/old', 'old', '${T}');
    INSERT INTO app_state (key, value) VALUES ('configReposImported', '1');
  `);
  db.pragma('user_version = 1');
  db.close();
}

const EXPECTED_V1_DATA: Record<string, unknown[]> = {
  projects: [{ id: 1, name: 'alpha', created_at: T }],
  project_repos: [{ project_id: 1, repo: 'me/api', added_at: T }],
  tasks: [
    {
      id: 1,
      project_id: 1,
      title: 'open task',
      stage: 'ready',
      last_computed_stage: 'ready',
      memo: 'memo1',
      created_at: T,
      done_at: null,
    },
    {
      id: 2,
      project_id: 1,
      title: 'done task',
      stage: 'mergeWait',
      last_computed_stage: 'mergeWait',
      memo: 'memo2',
      created_at: T,
      done_at: T,
    },
  ],
  task_github_links: [
    { task_id: 1, kind: 'issue', repo: 'me/api', number: 10 },
    { task_id: 2, kind: 'pr', repo: 'me/api', number: 20 },
  ],
  task_urls: [{ id: 1, task_id: 1, url: 'https://example.com/spec', label: 'spec', created_at: T }],
  archived_projects: [{ id: 9, name: 'old', repos: '["me/old"]', created_at: T, archived_at: T }],
  archived_tasks: [
    {
      id: 90,
      project_id: 9,
      title: 'old task',
      stage: 'ready',
      last_computed_stage: null,
      memo: 'old memo',
      created_at: T,
      done_at: T,
      archived_at: T,
    },
  ],
  archived_task_github_links: [{ task_id: 90, kind: 'issue', repo: 'me/old', number: 1 }],
  archived_task_urls: [
    { id: 90, task_id: 90, url: 'https://example.com/old', label: 'old', created_at: T },
  ],
  app_state: [{ key: 'configReposImported', value: '1' }],
};

function createProject(db: Db, name: string): number {
  const res = openProjectStore(db).create(name, []);
  if (!res.ok) throw new Error(res.reason);
  return res.id;
}

function insertDependency(
  db: Db,
  projectId: number,
  taskId: number,
  dependsOnTaskId: number,
  createdAt: string = T,
): void {
  db.prepare<[number, number, number, string]>(
    'INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at) VALUES (?, ?, ?, ?)',
  ).run(projectId, taskId, dependsOnTaskId, createdAt);
}

function insertArchivedDependency(
  db: Db,
  projectId: number,
  taskId: number,
  dependsOnTaskId: number,
  createdAt: string = T,
): void {
  db.prepare<[number, number, number, string]>(
    'INSERT INTO archived_task_dependencies (project_id, task_id, depends_on_task_id, created_at) VALUES (?, ?, ?, ?)',
  ).run(projectId, taskId, dependsOnTaskId, createdAt);
}

interface DependencyRow {
  project_id: number;
  task_id: number;
  depends_on_task_id: number;
  created_at: string;
}

function allDependencies(db: Db, table: string): DependencyRow[] {
  return db
    .prepare<[], DependencyRow>(
      `SELECT project_id, task_id, depends_on_task_id, created_at FROM ${table} ORDER BY project_id, task_id, depends_on_task_id`,
    )
    .all();
}

const EXPECTED_DEP_COLUMNS: TableColumnInfo[] = [
  { name: 'project_id', type: 'INTEGER', notnull: 1 },
  { name: 'task_id', type: 'INTEGER', notnull: 1 },
  { name: 'depends_on_task_id', type: 'INTEGER', notnull: 1 },
  { name: 'created_at', type: 'TEXT', notnull: 1 },
];

// ADR-0061
describe('タスク間の依存関係テーブル（受け入れ）', () => {
  it('AC-1: 新規 DB（版 0）の移行で依存関係テーブルとインデックスが作られる', () => {
    const db = openDatabase(dir);
    try {
      expect(userVersion(db)).toBe(3);
      expect(foreignKeysEnabled(db)).toBe(1);
      expect(tableNames(db)).toContain('task_dependencies');
      expect(tableNames(db)).toContain('archived_task_dependencies');
      expect(tableColumns(db, 'task_dependencies')).toEqual(EXPECTED_DEP_COLUMNS);
      expect(tableColumns(db, 'archived_task_dependencies')).toEqual(EXPECTED_DEP_COLUMNS);
      expect(getIndexMeta(db, 'tasks', 'tasks_project_id_id')).toEqual({
        unique: 1,
        columns: ['project_id', 'id'],
      });
      expect(getIndexMeta(db, 'archived_tasks', 'archived_tasks_project_id_id')).toEqual({
        unique: 1,
        columns: ['project_id', 'id'],
      });
      expect(getIndexMeta(db, 'task_dependencies', 'task_dependencies_depends_on')).toEqual({
        unique: 0,
        columns: ['depends_on_task_id'],
      });
    } finally {
      db.close();
    }
  });

  it('AC-2: 既存の版 1 の DB から最新の版へ移行でき、既存データがすべて保持される', () => {
    createV1WithSampleData();
    const db = openDatabase(dir);
    try {
      expect(userVersion(db)).toBe(3);
      expect(tableNames(db)).toContain('task_dependencies');
      expect(tableNames(db)).toContain('archived_task_dependencies');
      expect(indexNames(db)).toContain('tasks_project_id_id');
      expect(indexNames(db)).toContain('archived_tasks_project_id_id');
      expect(indexNames(db)).toContain('task_dependencies_depends_on');

      for (const [table, expected] of Object.entries(EXPECTED_V1_DATA)) {
        expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual(expected);
      }
    } finally {
      db.close();
    }
  });

  it('AC-3: 版 2 の移行の冪等性と失敗時のロールバック', () => {
    // (a) 冪等性
    const first = openDatabase(dir);
    const p1 = createProject(first, 'alpha');
    const tasks = openTaskStore(first);
    const t1 = tasks.create(p1, 'A');
    const t2 = tasks.create(p1, 'B');
    insertDependency(first, p1, t1, t2, T);
    first.close();

    const reopened = openDatabase(dir);
    try {
      expect(userVersion(reopened)).toBe(3);
      expect(reopened.prepare('SELECT id, name FROM projects').all()).toEqual([
        { id: p1, name: 'alpha' },
      ]);
      expect(reopened.prepare('SELECT id, title FROM tasks ORDER BY id').all()).toEqual([
        { id: t1, title: 'A' },
        { id: t2, title: 'B' },
      ]);
      expect(allDependencies(reopened, 'task_dependencies')).toEqual([
        { project_id: p1, task_id: t1, depends_on_task_id: t2, created_at: T },
      ]);
    } finally {
      reopened.close();
    }

    // (b) 失敗時のロールバック（別ディレクトリに版 1 DB を作り、同名テーブル衝突を起こす）
    const failDir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-task-deps-ac-fail-'));
    const origDir = dir;
    dir = failDir;
    try {
      createV1WithSampleData();
      const rawWrite = new Database(dbFilePath());
      rawWrite.exec('CREATE TABLE task_dependencies (dummy INTEGER)');
      rawWrite.close();

      expect(() => openDatabase(failDir)).toThrow();

      const rawRead = new Database(dbFilePath(), { readonly: true });
      try {
        expect(userVersion(rawRead)).toBe(1);
        for (const [table, expected] of Object.entries(EXPECTED_V1_DATA)) {
          expect(rawRead.prepare(`SELECT * FROM ${table}`).all()).toEqual(expected);
        }
        expect(indexNames(rawRead)).not.toContain('tasks_project_id_id');
        expect(indexNames(rawRead)).not.toContain('archived_tasks_project_id_id');
        expect(indexNames(rawRead)).not.toContain('task_dependencies_depends_on');
        expect(tableNames(rawRead)).not.toContain('archived_task_dependencies');
      } finally {
        rawRead.close();
      }
    } finally {
      dir = origDir;
      fs.rmSync(failDir, { recursive: true, force: true });
    }
  });

  it('AC-4: 多対多の依存関係を保存でき、重複と自己参照を拒否する', () => {
    const db = openDatabase(dir);
    try {
      const p1 = createProject(db, 'alpha');
      const tasks = openTaskStore(db);
      const a = tasks.create(p1, 'A');
      const b = tasks.create(p1, 'B');
      const c = tasks.create(p1, 'C');
      const d = tasks.create(p1, 'D');

      insertDependency(db, p1, a, b, T);
      insertDependency(db, p1, a, c, T);
      insertDependency(db, p1, d, b, T);

      expect(allDependencies(db, 'task_dependencies')).toEqual([
        { project_id: p1, task_id: a, depends_on_task_id: b, created_at: T },
        { project_id: p1, task_id: a, depends_on_task_id: c, created_at: T },
        { project_id: p1, task_id: d, depends_on_task_id: b, created_at: T },
      ]);
      expect(constraintCode(() => insertDependency(db, p1, a, b, T))).toBe(
        'SQLITE_CONSTRAINT_PRIMARYKEY',
      );
      expect(constraintCode(() => insertDependency(db, p1, a, a, T))).toBe(
        'SQLITE_CONSTRAINT_CHECK',
      );
    } finally {
      db.close();
    }
  });

  it('AC-5: 同一プロジェクト内の実在タスク同士だけを許し、タスク削除時にカスケード削除される', () => {
    const db = openDatabase(dir);
    try {
      const p1 = createProject(db, 'alpha');
      const p2 = createProject(db, 'beta');
      const tasks = openTaskStore(db);
      const a1 = tasks.create(p1, 'A1');
      const b1 = tasks.create(p1, 'B1');
      const c1 = tasks.create(p1, 'C1');
      const a2 = tasks.create(p2, 'A2');

      expect(constraintCode(() => insertDependency(db, p1, 9999, b1))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertDependency(db, p1, a1, 9999))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertDependency(db, p1, a1, a2))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertDependency(db, p2, a1, a2))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertDependency(db, p2, a1, b1))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );

      insertDependency(db, p1, a1, b1, T);
      insertDependency(db, p1, b1, c1, T);
      db.prepare<[number]>('DELETE FROM tasks WHERE id = ?').run(b1);
      expect(allDependencies(db, 'task_dependencies')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('AC-6: 依存先タスクを完了しても依存レコードが残る', () => {
    const db = openDatabase(dir);
    try {
      const p1 = createProject(db, 'alpha');
      const tasks = openTaskStore(db);
      const a = tasks.create(p1, 'A');
      const b = tasks.create(p1, 'B');
      insertDependency(db, p1, a, b, T);

      tasks.complete(p1, b);
      const doneRow = db
        .prepare<[number], { done_at: string | null }>('SELECT done_at FROM tasks WHERE id = ?')
        .get(b);
      expect(doneRow?.done_at).not.toBeNull();
      expect(allDependencies(db, 'task_dependencies')).toEqual([
        { project_id: p1, task_id: a, depends_on_task_id: b, created_at: T },
      ]);
    } finally {
      db.close();
    }
  });

  it('AC-7: archived_task_dependencies の制約とカスケード削除', () => {
    const db = openDatabase(dir);
    try {
      db.exec(`
        INSERT INTO archived_projects (id, name, repos, created_at, archived_at) VALUES
          (1, 'ap1', '[]', '${T}', '${T}'),
          (2, 'ap2', '[]', '${T}', '${T}');
        INSERT INTO archived_tasks (id, project_id, title, stage, memo, created_at, done_at, archived_at) VALUES
          (11, 1, 'AT1', 'ready', '', '${T}', '${T}', '${T}'),
          (12, 1, 'AT2', 'ready', '', '${T}', '${T}', '${T}'),
          (13, 1, 'AT3', 'ready', '', '${T}', '${T}', '${T}'),
          (21, 2, 'AT4', 'ready', '', '${T}', '${T}', '${T}');
      `);

      insertArchivedDependency(db, 1, 11, 12, T);
      insertArchivedDependency(db, 1, 12, 13, T);
      expect(allDependencies(db, 'archived_task_dependencies')).toEqual([
        { project_id: 1, task_id: 11, depends_on_task_id: 12, created_at: T },
        { project_id: 1, task_id: 12, depends_on_task_id: 13, created_at: T },
      ]);

      expect(constraintCode(() => insertArchivedDependency(db, 1, 11, 12, T))).toBe(
        'SQLITE_CONSTRAINT_PRIMARYKEY',
      );
      expect(constraintCode(() => insertArchivedDependency(db, 1, 11, 11, T))).toBe(
        'SQLITE_CONSTRAINT_CHECK',
      );
      expect(constraintCode(() => insertArchivedDependency(db, 1, 9999, 12, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertArchivedDependency(db, 1, 11, 9999, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertArchivedDependency(db, 1, 11, 21, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertArchivedDependency(db, 2, 11, 21, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertArchivedDependency(db, 2, 11, 13, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );

      db.prepare<[number]>('DELETE FROM archived_tasks WHERE id = ?').run(12);
      expect(allDependencies(db, 'archived_task_dependencies')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('AC-8: プロジェクト削除（アーカイブ）時に完了済みタスク間の依存関係がアーカイブへ移される', () => {
    const db = openDatabase(dir);
    try {
      const p1 = createProject(db, 'alpha');
      const p2 = createProject(db, 'beta');
      const tasks = openTaskStore(db);
      const t1 = tasks.create(p1, 'T1');
      const t2 = tasks.create(p1, 'T2');
      const t3 = tasks.create(p1, 'T3');
      const u1 = tasks.create(p2, 'U1');
      const u2 = tasks.create(p2, 'U2');
      const d1 = tasks.create(p2, 'D1');
      const d2 = tasks.create(p2, 'D2');

      const ts1 = '2026-12-20T01:00:00.000Z';
      const ts2 = '2026-12-20T02:00:00.000Z';
      insertDependency(db, p1, t1, t2, ts1);
      insertDependency(db, p1, t1, t3, ts2);
      insertDependency(db, p2, u1, u2, T);
      insertDependency(db, p2, d1, d2, T);

      tasks.complete(p1, t1);
      tasks.complete(p1, t2);
      tasks.complete(p1, t3);
      tasks.complete(p2, d1);
      tasks.complete(p2, d2);

      const res = openProjectStore(db).archive(p1);
      expect(res).toEqual({ ok: true });

      expect(allDependencies(db, 'archived_task_dependencies')).toEqual([
        { project_id: p1, task_id: t1, depends_on_task_id: t2, created_at: ts1 },
        { project_id: p1, task_id: t1, depends_on_task_id: t3, created_at: ts2 },
      ]);
      expect(allDependencies(db, 'task_dependencies')).toEqual([
        { project_id: p2, task_id: u1, depends_on_task_id: u2, created_at: T },
        { project_id: p2, task_id: d1, depends_on_task_id: d2, created_at: T },
      ]);
    } finally {
      db.close();
    }
  });
});
