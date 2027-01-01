import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  openDatabase,
  openProjectStore,
  openTaskStore,
  readStageNames,
  type Db,
  type ProjectStore,
  type TaskStore,
} from './db';

/** 移行の最新の版 */
const LATEST_VERSION = 4;

const T = '2026-01-01T00:00:00.000Z';

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-db-test-'));
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function dbPath(): string {
  return path.join(dir, 'naniyaru.db');
}

/** 移行を通さずに DB を開く（移行の失敗後の中身を見る用） */
function openRaw(file: string = dbPath()): Database.Database {
  return new Database(file, { readonly: true });
}

function userVersion(db: Database.Database): number {
  const v = db.pragma('user_version', { simple: true });
  return typeof v === 'number' ? v : -1;
}

function columns(db: Database.Database, table: string): string[] {
  return db
    .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .map((r) => r.name);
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

/** 版 1 スキーマだけの DB を作る（版 1→2 移行・失敗ロールバックのテスト用） */
function createV1Database(file: string = dbPath()): Database.Database {
  const db = new Database(file);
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
  db.pragma('user_version = 1');
  return db;
}

/** 制約違反の例外の code（SQLITE_CONSTRAINT_FOREIGNKEY など）。例外が出なければ null */
function constraintCode(run: () => void): string | null {
  try {
    run();
  } catch (err) {
    if (err instanceof Error && 'code' in err && typeof err.code === 'string') return err.code;
    throw err;
  }
  return null;
}

/** 新しい DB を開き、プロジェクト 1 件とストアを用意する */
interface Fixture {
  db: Db;
  projects: ProjectStore;
  tasks: TaskStore;
  projectId: number;
}

function openFixture(repos: readonly string[] = ['me/api', 'me/web']): Fixture {
  const db = openDatabase(dir);
  const projects = openProjectStore(db);
  const tasks = openTaskStore(db);
  const created = projects.create('alpha', repos);
  if (!created.ok) throw new Error(created.reason);
  return { db, projects, tasks, projectId: created.id };
}

describe('DB: 移行', () => {
  // ADR-0039, ADR-0047
  describe('版ごとの移行（ADR-0039）', () => {
    it('新しい空の DB（版 0）を最新の版まで移行する', () => {
      const db = openDatabase(dir);
      expect(userVersion(db)).toBe(LATEST_VERSION);
      db.close();
    });

    it('すでに最新の版の DB では何も実行しない（開き直しても中身が変わらない）', () => {
      const first = openFixture();
      first.tasks.create(first.projectId, 'task');
      first.db.close();

      const db = openDatabase(dir);
      expect(userVersion(db)).toBe(LATEST_VERSION);
      expect(
        openProjectStore(db)
          .list()
          .map((p) => p.name),
      ).toEqual(['alpha']);
      expect(
        openTaskStore(db)
          .list(first.projectId)
          .map((t) => t.title),
      ).toEqual(['task']);
      db.close();
    });

    // ADR-0044, ADR-0047
    it('新しい DB に issue_notes テーブルが無い', () => {
      const db = openDatabase(dir);
      expect(tableNames(db)).not.toContain('issue_notes');
      db.close();
    });

    // ADR-0061
    it('版 1 の DB を開くと既存データを保持したまま最新の版へ移行する', () => {
      const v1 = createV1Database();
      v1.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}')`);
      v1.exec(
        `INSERT INTO project_repos (project_id, repo, added_at) VALUES (1, 'me/api', '${T}')`,
      );
      v1.exec(`INSERT INTO tasks (id, project_id, title, stage, memo, created_at)
        VALUES (10, 1, 'task 1', 'inProgress', 'memo 1', '${T}')`);
      v1.exec(`INSERT INTO task_github_links (task_id, kind, repo, number)
        VALUES (10, 'issue', 'me/api', 7)`);
      v1.exec(`INSERT INTO task_urls (id, task_id, url, label, created_at)
        VALUES (100, 10, 'https://example.com/doc', 'doc', '${T}')`);
      v1.exec(`INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
        VALUES (2, 'old', '[]', '${T}', '${T}')`);
      v1.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, memo, created_at, done_at, archived_at)
        VALUES (20, 2, 'done old', 'ready', 'old memo', '${T}', '${T}', '${T}')`);
      v1.exec(`INSERT INTO archived_task_github_links (task_id, kind, repo, number)
        VALUES (20, 'pr', 'me/api', 9)`);
      v1.exec(`INSERT INTO archived_task_urls (id, task_id, url, label, created_at)
        VALUES (200, 20, 'https://example.com/old', 'old', '${T}')`);
      v1.exec("INSERT INTO app_state (key, value) VALUES ('lastOpenedProjectId', '1')");
      v1.close();

      const db = openDatabase(dir);
      expect(userVersion(db)).toBe(LATEST_VERSION);
      expect(tableNames(db)).toContain('task_dependencies');
      expect(tableNames(db)).toContain('archived_task_dependencies');
      const indexes = indexNames(db);
      expect(indexes).toContain('tasks_project_id_id');
      expect(indexes).toContain('task_dependencies_depends_on');
      expect(indexes).toContain('archived_tasks_project_id_id');

      expect(db.prepare('SELECT id, name, created_at FROM projects').all()).toEqual([
        { id: 1, name: 'alpha', created_at: T },
      ]);
      expect(db.prepare('SELECT project_id, repo, added_at FROM project_repos').all()).toEqual([
        { project_id: 1, repo: 'me/api', added_at: T },
      ]);
      expect(db.prepare('SELECT id, project_id, title, stage, memo FROM tasks').all()).toEqual([
        { id: 10, project_id: 1, title: 'task 1', stage: 'inProgress', memo: 'memo 1' },
      ]);
      expect(db.prepare('SELECT task_id, kind, repo, number FROM task_github_links').all()).toEqual(
        [{ task_id: 10, kind: 'issue', repo: 'me/api', number: 7 }],
      );
      expect(db.prepare('SELECT id, task_id, url, label FROM task_urls').all()).toEqual([
        { id: 100, task_id: 10, url: 'https://example.com/doc', label: 'doc' },
      ]);
      expect(db.prepare('SELECT id, name, repos FROM archived_projects').all()).toEqual([
        { id: 2, name: 'old', repos: '[]' },
      ]);
      expect(
        db.prepare('SELECT id, project_id, title, stage, memo FROM archived_tasks').all(),
      ).toEqual([{ id: 20, project_id: 2, title: 'done old', stage: 'ready', memo: 'old memo' }]);
      expect(
        db.prepare('SELECT task_id, kind, repo, number FROM archived_task_github_links').all(),
      ).toEqual([{ task_id: 20, kind: 'pr', repo: 'me/api', number: 9 }]);
      expect(db.prepare('SELECT id, task_id, url, label FROM archived_task_urls').all()).toEqual([
        { id: 200, task_id: 20, url: 'https://example.com/old', label: 'old' },
      ]);
      expect(db.prepare('SELECT key, value FROM app_state').all()).toEqual([
        { key: 'lastOpenedProjectId', value: '1' },
      ]);
      db.close();
    });

    // ADR-0068, ADR-0069
    it('版 3 の移行で assigned が ready に移り、stages は新しい 5 つになる（archived_tasks は変えない）', () => {
      const v1 = createV1Database();
      v1.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}')`);
      v1.exec(`INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, created_at, done_at)
        VALUES (10, 1, 'open', 'assigned', 'assigned', '${T}', NULL),
               (11, 1, 'done', 'assigned', NULL, '${T}', '${T}'),
               (12, 1, 'moved', 'inProgress', 'assigned', '${T}', NULL)`);
      v1.exec(`INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
        VALUES (2, 'old', '[]', '${T}', '${T}')`);
      v1.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, created_at, archived_at)
        VALUES (20, 2, 'archived', 'assigned', 'assigned', '${T}', '${T}')`);
      v1.close();

      const db = openDatabase(dir);
      expect(readStageNames(db).sort()).toEqual([
        'backlog',
        'inProgress',
        'mergeWait',
        'ready',
        'releaseWait',
      ]);
      expect(
        db.prepare('SELECT id, stage, last_computed_stage, done_at FROM tasks ORDER BY id').all(),
      ).toEqual([
        { id: 10, stage: 'ready', last_computed_stage: 'ready', done_at: null },
        { id: 11, stage: 'ready', last_computed_stage: null, done_at: T },
        { id: 12, stage: 'inProgress', last_computed_stage: 'ready', done_at: null },
      ]);
      expect(db.prepare('SELECT stage, last_computed_stage FROM archived_tasks').all()).toEqual([
        { stage: 'assigned', last_computed_stage: 'assigned' },
      ]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      db.close();
    });

    // ADR-0068, ADR-0069
    it('版 4 の移行で waiting が ready に移り、backlog が増える（archived_tasks は変えない）', () => {
      const v1 = createV1Database();
      v1.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}')`);
      v1.exec(`INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, created_at, done_at)
        VALUES (10, 1, 'both', 'waiting', 'waiting', '${T}', NULL),
               (11, 1, 'stage only', 'waiting', NULL, '${T}', NULL),
               (12, 1, 'last only', 'inProgress', 'waiting', '${T}', NULL),
               (13, 1, 'done', 'waiting', 'waiting', '${T}', '${T}')`);
      v1.exec(`INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
        VALUES (2, 'old', '[]', '${T}', '${T}')`);
      v1.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, created_at, archived_at)
        VALUES (20, 2, 'archived', 'waiting', 'waiting', '${T}', '${T}')`);
      v1.close();

      const db = openDatabase(dir);
      expect(userVersion(db)).toBe(LATEST_VERSION);
      expect(readStageNames(db)).toContain('backlog');
      expect(readStageNames(db)).not.toContain('waiting');
      expect(
        db.prepare('SELECT id, stage, last_computed_stage, done_at FROM tasks ORDER BY id').all(),
      ).toEqual([
        { id: 10, stage: 'ready', last_computed_stage: 'ready', done_at: null },
        { id: 11, stage: 'ready', last_computed_stage: null, done_at: null },
        { id: 12, stage: 'inProgress', last_computed_stage: 'ready', done_at: null },
        { id: 13, stage: 'ready', last_computed_stage: 'ready', done_at: T },
      ]);
      expect(db.prepare('SELECT stage, last_computed_stage FROM archived_tasks').all()).toEqual([
        { stage: 'waiting', last_computed_stage: 'waiting' },
      ]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      db.close();
    });
  });

  // ADR-0042
  describe('移行の失敗（ADR-0042）', () => {
    it('版 4 の移行途中で失敗したら、版 3 のままロールバックされる', () => {
      // 版 4 の段の最後の文（waiting の削除）をトリガーで失敗させる
      const v1 = createV1Database();
      v1.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}')`);
      v1.exec(`INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, created_at)
        VALUES (10, 1, 'task', 'waiting', 'waiting', '${T}')`);
      v1.exec(`CREATE TRIGGER fail_waiting_delete BEFORE DELETE ON stages WHEN OLD.name = 'waiting'
        BEGIN SELECT RAISE(ABORT, 'fail'); END`);
      v1.close();

      expect(() => openDatabase(dir)).toThrow();

      const after = openRaw();
      expect(userVersion(after)).toBe(3);
      expect(after.prepare('SELECT name FROM stages ORDER BY name').all()).toEqual(
        ['inProgress', 'mergeWait', 'ready', 'releaseWait', 'waiting'].map((name) => ({ name })),
      );
      expect(after.prepare('SELECT stage, last_computed_stage FROM tasks').all()).toEqual([
        { stage: 'waiting', last_computed_stage: 'waiting' },
      ]);
      after.close();
    });

    it('版 3 の移行途中で失敗したら、版 2 のままロールバックされる', () => {
      // 版 3 の段の最後の文（stages の削除）をトリガーで失敗させる
      const v1 = createV1Database();
      v1.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}')`);
      v1.exec(`INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, created_at)
        VALUES (10, 1, 'task', 'assigned', 'assigned', '${T}')`);
      v1.exec(`CREATE TRIGGER fail_stage_delete BEFORE DELETE ON stages
        BEGIN SELECT RAISE(ABORT, 'fail'); END`);
      v1.close();

      expect(() => openDatabase(dir)).toThrow();

      const after = openRaw();
      expect(userVersion(after)).toBe(2);
      expect(after.prepare('SELECT name FROM stages ORDER BY name').all()).toEqual(
        ['assigned', 'inProgress', 'mergeWait', 'ready', 'waiting'].map((name) => ({ name })),
      );
      expect(after.prepare('SELECT stage, last_computed_stage FROM tasks').all()).toEqual([
        { stage: 'assigned', last_computed_stage: 'assigned' },
      ]);
      after.close();
    });

    it('移行が失敗したら、DB は失敗した段の前の版のまま残る（部分的に反映されない）', () => {
      // 版 0 の DB に、版 1 の段の最後に作られる app_state を先に置いて、段の最後の文で失敗させる
      const raw = new Database(dbPath());
      raw.exec('CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      raw.close();

      expect(() => openDatabase(dir)).toThrow();

      const after = openRaw();
      expect(userVersion(after)).toBe(0);
      // 段で先に作られるはずのテーブルは残らず、先に置いた app_state だけが残る
      expect(tableNames(after)).toEqual(['app_state']);
      after.close();
    });

    // ADR-0061
    it('版 2 の移行途中で失敗したら、版 1 のままロールバックされる', () => {
      // 版 1 の DB に、版 2 の最後に作られる archived_task_dependencies を先に置いて失敗させる
      const v1 = createV1Database();
      v1.exec(`CREATE TABLE archived_task_dependencies (
        project_id INTEGER NOT NULL,
        task_id INTEGER NOT NULL,
        depends_on_task_id INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )`);
      v1.close();

      expect(() => openDatabase(dir)).toThrow();

      const after = openRaw();
      expect(userVersion(after)).toBe(1);
      expect(tableNames(after)).not.toContain('task_dependencies');
      const indexes = indexNames(after);
      expect(indexes).not.toContain('tasks_project_id_id');
      expect(indexes).not.toContain('task_dependencies_depends_on');
      expect(indexes).not.toContain('archived_tasks_project_id_id');
      after.close();
    });
  });
});

describe('DB: スキーマ', () => {
  // ADR-0068
  describe('stages マスタ（ADR-0068）', () => {
    const FIVE = ['backlog', 'inProgress', 'mergeWait', 'ready', 'releaseWait'];

    it('新しい DB に 5 つのステージが入る', () => {
      const fresh = openDatabase(dir);
      expect(readStageNames(fresh).sort()).toEqual(FIVE);
      fresh.close();
    });

    it('tasks.stage に stages に無い値を入れると外部キー違反になる', () => {
      const { db, tasks, projectId } = openFixture();
      const id = tasks.create(projectId, 'task');
      expect(
        constraintCode(() => db.prepare("UPDATE tasks SET stage = 'bogus' WHERE id = ?").run(id)),
      ).toBe('SQLITE_CONSTRAINT_FOREIGNKEY');
      expect(
        constraintCode(() =>
          db.prepare("UPDATE tasks SET last_computed_stage = 'bogus' WHERE id = ?").run(id),
        ),
      ).toBe('SQLITE_CONSTRAINT_FOREIGNKEY');
      db.close();
    });

    it('使用中のステージは削除できない', () => {
      const { db, tasks, projectId } = openFixture();
      tasks.create(projectId, 'task');
      // ON DELETE RESTRICT の違反は SQLite では SQLITE_CONSTRAINT_TRIGGER で返る
      expect(constraintCode(() => db.exec("DELETE FROM stages WHERE name = 'backlog'"))).toBe(
        'SQLITE_CONSTRAINT_TRIGGER',
      );
      expect(readStageNames(db)).toContain('backlog');
      db.close();
    });

    it('archived_tasks の stage / last_computed_stage には外部キーが付かない', () => {
      const { db } = openFixture();
      db.exec(`INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
        VALUES (50, 'old', '[]', '${T}', '${T}')`);
      expect(
        constraintCode(() =>
          db.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage,
            created_at, archived_at) VALUES (900, 50, 'x', 'bogus', 'nope', '${T}', '${T}')`),
        ),
      ).toBeNull();
      db.close();
    });
  });

  // ADR-0035
  describe('外部キー（ADR-0035）', () => {
    it('DB を開いた後は外部キーが有効', () => {
      const db = openDatabase(dir);
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      db.close();
    });

    it('存在しない親を指す行はどのテーブルでも外部キー違反になる', () => {
      const { db } = openFixture();
      const inserts = [
        `INSERT INTO tasks (project_id, title, stage, created_at) VALUES (999, 'x', 'ready', '${T}')`,
        `INSERT INTO project_repos (project_id, repo, added_at) VALUES (999, 'me/x', '${T}')`,
        `INSERT INTO task_github_links (task_id, kind, repo, number) VALUES (999, 'issue', 'me/api', 1)`,
        `INSERT INTO task_urls (task_id, url, created_at) VALUES (999, 'https://example.com', '${T}')`,
        `INSERT INTO archived_tasks (id, project_id, title, stage, created_at, archived_at)
          VALUES (900, 999, 'x', 'ready', '${T}', '${T}')`,
        `INSERT INTO archived_task_github_links (task_id, kind, repo, number)
          VALUES (999, 'issue', 'me/api', 1)`,
        `INSERT INTO archived_task_urls (id, task_id, url, created_at)
          VALUES (1, 999, 'https://example.com', '${T}')`,
      ];
      for (const sql of inserts) {
        expect(
          constraintCode(() => db.exec(sql)),
          sql,
        ).toBe('SQLITE_CONSTRAINT_FOREIGNKEY');
      }
      db.close();
    });
  });

  // ADR-0036
  describe('tasks.project_id は必須（ADR-0036）', () => {
    function projectIdNotNull(db: Database.Database): number | undefined {
      return db
        .prepare<[], { notnull: number }>(
          "SELECT \"notnull\" FROM pragma_table_info('tasks') WHERE name = 'project_id'",
        )
        .get()?.notnull;
    }

    it('新しい DB では NOT NULL', () => {
      const fresh = openDatabase(dir);
      expect(projectIdNotNull(fresh)).toBe(1);
      fresh.close();
    });

    it('NULL を入れると失敗する', () => {
      const { db } = openFixture();
      expect(
        constraintCode(() =>
          db.exec(
            `INSERT INTO tasks (project_id, title, stage, created_at) VALUES (NULL, 'x', 'ready', '${T}')`,
          ),
        ),
      ).toBe('SQLITE_CONSTRAINT_NOTNULL');
      db.close();
    });
  });

  // ADR-0048
  describe('タスクの項目（ADR-0048）', () => {
    it('tasks はタイトル・メモと管理用の列だけを持ち、本文・担当者・ゴールの列を持たない', () => {
      const db = openDatabase(dir);
      // Issue / PR は task_github_links に持つ（ADR-0037）
      expect(columns(db, 'tasks')).toEqual([
        'id',
        'project_id',
        'title',
        'stage',
        'last_computed_stage',
        'memo',
        'created_at',
        'done_at',
      ]);
      db.close();
    });
  });

  // ADR-0037
  describe('リンク用のテーブル（ADR-0037）', () => {
    it('tasks / archived_tasks に Issue / PR の列が無く、紐づけが task_github_links に入って一覧で取れる', () => {
      const { db, tasks, projectId } = openFixture();
      for (const col of ['issue_repo', 'issue_number', 'pr_repo', 'pr_number']) {
        expect(columns(db, 'tasks')).not.toContain(col);
        expect(columns(db, 'archived_tasks')).not.toContain(col);
      }

      const both = tasks.create(projectId, 'both');
      const issueOnly = tasks.create(projectId, 'issue only');
      const none = tasks.create(projectId, 'none');
      tasks.linkIssue(projectId, both, { repo: 'me/api', number: 3 });
      tasks.linkPr(projectId, both, { repo: 'me/web', number: 4 });
      tasks.linkIssue(projectId, issueOnly, { repo: 'me/api', number: 5 });

      expect(
        db
          .prepare(
            'SELECT task_id, kind, repo, number FROM task_github_links ORDER BY task_id, kind',
          )
          .all(),
      ).toEqual([
        { task_id: both, kind: 'issue', repo: 'me/api', number: 3 },
        { task_id: both, kind: 'pr', repo: 'me/web', number: 4 },
        { task_id: issueOnly, kind: 'issue', repo: 'me/api', number: 5 },
      ]);
      // 読み出し: ステージの計算・カードに載せる Issue の情報に使う repo と number が取れる
      expect(tasks.list(projectId).map((t) => ({ id: t.id, issue: t.issue, pr: t.pr }))).toEqual([
        { id: both, issue: { repo: 'me/api', number: 3 }, pr: { repo: 'me/web', number: 4 } },
        { id: issueOnly, issue: { repo: 'me/api', number: 5 }, pr: null },
        { id: none, issue: null, pr: null },
      ]);
      db.close();
    });

    it('task_github_links は (task_id, kind) の重複を拒否し、task_urls は 1 タスクに複数入る', () => {
      const { db, tasks, projectId } = openFixture();
      const id = tasks.create(projectId, 'task');
      db.prepare(
        "INSERT INTO task_github_links (task_id, kind, repo, number) VALUES (?, 'issue', 'me/api', 1)",
      ).run(id);
      expect(
        constraintCode(() =>
          db
            .prepare(
              "INSERT INTO task_github_links (task_id, kind, repo, number) VALUES (?, 'issue', 'me/api', 2)",
            )
            .run(id),
        ),
      ).toBe('SQLITE_CONSTRAINT_PRIMARYKEY');

      const insertUrl = db.prepare<[number, string, string]>(
        'INSERT INTO task_urls (task_id, url, created_at) VALUES (?, ?, ?)',
      );
      insertUrl.run(id, 'https://example.com/a', T);
      insertUrl.run(id, 'https://example.com/b', T);
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_urls WHERE task_id = ?').get(id)).toEqual({
        n: 2,
      });
      db.close();
    });

    it('アーカイブ側にも同じ形のテーブルがある', () => {
      const db = openDatabase(dir);
      expect(columns(db, 'archived_task_github_links')).toEqual(columns(db, 'task_github_links'));
      expect(columns(db, 'archived_task_urls')).toEqual(columns(db, 'task_urls'));
      expect(columns(db, 'archived_tasks')).toEqual([...columns(db, 'tasks'), 'archived_at']);
      db.close();
    });
  });

  // ADR-0038
  describe('リンクのリポジトリ名は大文字小文字を区別しない（ADR-0038）', () => {
    it('me/api と ME/API が検索で同じリポジトリとして扱われる', () => {
      const { db, tasks, projectId } = openFixture();
      const id = tasks.create(projectId, 'task');
      expect(tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 })).toEqual({ ok: true });
      expect(
        db
          .prepare(
            "SELECT task_id FROM task_github_links WHERE kind = 'issue' AND repo = 'ME/API' AND number = 1",
          )
          .all(),
      ).toEqual([{ task_id: id }]);
      db.close();
    });
  });

  // ADR-0061
  describe('タスク間の依存関係テーブル', () => {
    it('task_dependencies と archived_task_dependencies の列と必要なインデックスを持つ', () => {
      const db = openDatabase(dir);
      expect(columns(db, 'task_dependencies')).toEqual([
        'project_id',
        'task_id',
        'depends_on_task_id',
        'created_at',
      ]);
      expect(columns(db, 'archived_task_dependencies')).toEqual(columns(db, 'task_dependencies'));
      const indexes = indexNames(db);
      expect(indexes).toContain('tasks_project_id_id');
      expect(indexes).toContain('task_dependencies_depends_on');
      expect(indexes).toContain('archived_tasks_project_id_id');
      db.close();
    });

    it('多対多の依存関係を保存でき、重複と自己参照を拒否する', () => {
      const { db, tasks, projectId } = openFixture();
      const a = tasks.create(projectId, 'a');
      const b = tasks.create(projectId, 'b');
      const c = tasks.create(projectId, 'c');
      const d = tasks.create(projectId, 'd');
      const insertDep = db.prepare<[number, number, number, string]>(
        `INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at)
         VALUES (?, ?, ?, ?)`,
      );

      // a が b, c に依存し、b には a, d が依存する（多対多）
      insertDep.run(projectId, a, b, T);
      insertDep.run(projectId, a, c, T);
      insertDep.run(projectId, d, b, T);

      expect(
        db
          .prepare<[number], { depends_on_task_id: number }>(
            'SELECT depends_on_task_id FROM task_dependencies WHERE task_id = ? ORDER BY depends_on_task_id',
          )
          .all(a)
          .map((r) => r.depends_on_task_id),
      ).toEqual([b, c]);
      expect(
        db
          .prepare<[number], { task_id: number }>(
            'SELECT task_id FROM task_dependencies WHERE depends_on_task_id = ? ORDER BY task_id',
          )
          .all(b)
          .map((r) => r.task_id),
      ).toEqual([a, d]);

      // 重複の拒否
      expect(constraintCode(() => insertDep.run(projectId, a, b, T))).toBe(
        'SQLITE_CONSTRAINT_PRIMARYKEY',
      );
      // 自己参照の拒否
      expect(constraintCode(() => insertDep.run(projectId, a, a, T))).toBe(
        'SQLITE_CONSTRAINT_CHECK',
      );
      db.close();
    });

    it('存在しないタスク・別プロジェクトのタスク・project_id 不一致を複合外部キーで拒否する', () => {
      const { db, projects, tasks, projectId } = openFixture(['me/api']);
      const other = projects.create('beta', []);
      if (!other.ok) throw new Error(other.reason);
      const a = tasks.create(projectId, 'a');
      const b = tasks.create(other.id, 'b');
      const insertDep = db.prepare<[number, number, number, string]>(
        `INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at)
         VALUES (?, ?, ?, ?)`,
      );

      // 存在しないタスク
      expect(constraintCode(() => insertDep.run(projectId, 999, a, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      expect(constraintCode(() => insertDep.run(projectId, a, 999, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      // 別プロジェクトのタスクへの依存
      expect(constraintCode(() => insertDep.run(projectId, a, b, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      // project_id とタスクの所属プロジェクト不一致
      expect(constraintCode(() => insertDep.run(other.id, a, b, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      db.close();
    });

    it('参照先のタスクを削除すると依存関係がカスケード削除され、完了では残る', () => {
      const { db, tasks, projectId } = openFixture();
      const a = tasks.create(projectId, 'a');
      const b = tasks.create(projectId, 'b');
      const c = tasks.create(projectId, 'c');
      const insertDep = db.prepare<[number, number, number, string]>(
        `INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at)
         VALUES (?, ?, ?, ?)`,
      );
      insertDep.run(projectId, a, b, T);
      insertDep.run(projectId, b, c, T);

      // 完了しても依存関係の行は残る
      tasks.complete(projectId, c);
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_dependencies').get()).toEqual({ n: 2 });

      // b を削除すると、b が task_id の行も depends_on_task_id の行も消える
      db.prepare('DELETE FROM tasks WHERE id = ?').run(b);
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_dependencies').get()).toEqual({ n: 0 });
      db.close();
    });

    it('archived_task_dependencies も同じ制約とカスケード削除を持つ', () => {
      const { db } = openFixture();
      db.exec(`INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
        VALUES (10, 'p1', '[]', '${T}', '${T}'), (20, 'p2', '[]', '${T}', '${T}')`);
      db.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, created_at, archived_at)
        VALUES (100, 10, 'a', 'ready', '${T}', '${T}'),
               (101, 10, 'b', 'ready', '${T}', '${T}'),
               (200, 20, 'c', 'ready', '${T}', '${T}')`);
      const insertArchivedDep = db.prepare<[number, number, number, string]>(
        `INSERT INTO archived_task_dependencies (project_id, task_id, depends_on_task_id, created_at)
         VALUES (?, ?, ?, ?)`,
      );

      insertArchivedDep.run(10, 100, 101, T);
      // 重複禁止
      expect(constraintCode(() => insertArchivedDep.run(10, 100, 101, T))).toBe(
        'SQLITE_CONSTRAINT_PRIMARYKEY',
      );
      // 自己参照禁止
      expect(constraintCode(() => insertArchivedDep.run(10, 100, 100, T))).toBe(
        'SQLITE_CONSTRAINT_CHECK',
      );
      // 存在しないタスク禁止
      expect(constraintCode(() => insertArchivedDep.run(10, 100, 999, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      // 別アーカイブプロジェクトのタスク参照禁止
      expect(constraintCode(() => insertArchivedDep.run(10, 100, 200, T))).toBe(
        'SQLITE_CONSTRAINT_FOREIGNKEY',
      );
      // カスケード削除
      db.prepare('DELETE FROM archived_tasks WHERE id = ?').run(101);
      expect(db.prepare('SELECT COUNT(*) AS n FROM archived_task_dependencies').get()).toEqual({
        n: 0,
      });
      db.close();
    });
  });
});

describe('DB: タスク', () => {
  // ADR-0002
  describe('1 タスクの Issue・PR は種類ごとに 0〜1 件（ADR-0002）', () => {
    it('同じ種類のリンクの 2 件目は DB が拒否する', () => {
      const { db, tasks, projectId } = openFixture();
      const id = tasks.create(projectId, 'task');
      const insert = db.prepare<[number, string, string, number]>(
        'INSERT INTO task_github_links (task_id, kind, repo, number) VALUES (?, ?, ?, ?)',
      );
      insert.run(id, 'issue', 'me/api', 1);
      insert.run(id, 'pr', 'me/api', 2);
      expect(constraintCode(() => insert.run(id, 'issue', 'me/web', 3))).toBe(
        'SQLITE_CONSTRAINT_PRIMARYKEY',
      );
      expect(constraintCode(() => insert.run(id, 'pr', 'me/web', 4))).toBe(
        'SQLITE_CONSTRAINT_PRIMARYKEY',
      );
      db.close();
    });

    // ADR-0037
    it('Issue と PR を 1 件ずつ、片方だけ、どちらも無し、のどれも入れられる', () => {
      const { db, tasks, projectId } = openFixture();
      const both = tasks.create(projectId, 'both');
      const issueOnly = tasks.create(projectId, 'issue only');
      const prOnly = tasks.create(projectId, 'pr only');
      tasks.create(projectId, 'none');
      expect(tasks.linkIssue(projectId, both, { repo: 'me/api', number: 1 })).toEqual({ ok: true });
      expect(tasks.linkPr(projectId, both, { repo: 'me/api', number: 2 })).toEqual({ ok: true });
      expect(tasks.linkIssue(projectId, issueOnly, { repo: 'me/api', number: 3 })).toEqual({
        ok: true,
      });
      expect(tasks.linkPr(projectId, prOnly, { repo: 'me/api', number: 4 })).toEqual({ ok: true });

      expect(
        tasks.list(projectId).map((t) => ({ title: t.title, issue: t.issue, pr: t.pr })),
      ).toEqual([
        { title: 'both', issue: { repo: 'me/api', number: 1 }, pr: { repo: 'me/api', number: 2 } },
        { title: 'issue only', issue: { repo: 'me/api', number: 3 }, pr: null },
        { title: 'pr only', issue: null, pr: { repo: 'me/api', number: 4 } },
        { title: 'none', issue: null, pr: null },
      ]);
      db.close();
    });
  });

  // ADR-0003
  describe('1 つの Issue / PR に未完了のタスクは 1 件まで（ADR-0003）', () => {
    it('同じ Issue / PR を未完了の 2 件目のタスクに紐づけると拒否する', () => {
      const { db, tasks, projectId } = openFixture();
      const a = tasks.create(projectId, 'a');
      const b = tasks.create(projectId, 'b');
      expect(tasks.linkIssue(projectId, a, { repo: 'me/api', number: 1 })).toEqual({ ok: true });
      expect(tasks.linkPr(projectId, a, { repo: 'me/api', number: 2 })).toEqual({ ok: true });

      expect(tasks.linkIssue(projectId, b, { repo: 'me/api', number: 1 }).ok).toBe(false);
      expect(tasks.linkPr(projectId, b, { repo: 'me/api', number: 2 }).ok).toBe(false);
      expect(tasks.list(projectId).find((t) => t.id === b)).toMatchObject({
        issue: null,
        pr: null,
      });
      db.close();
    });

    it('別のプロジェクトのタスクでも数える', () => {
      const { db, projects, tasks, projectId } = openFixture(['me/api']);
      const other = projects.create('beta', []);
      if (!other.ok) throw new Error(other.reason);
      const a = tasks.create(projectId, 'a');
      const b = tasks.create(other.id, 'b');
      expect(tasks.linkIssue(projectId, a, { repo: 'me/api', number: 1 })).toEqual({ ok: true });
      expect(tasks.linkIssue(other.id, b, { repo: 'me/api', number: 1 }).ok).toBe(false);
      db.close();
    });

    it('先のタスクが完了済みなら紐づけられる', () => {
      const { db, tasks, projectId } = openFixture();
      const a = tasks.create(projectId, 'a');
      tasks.linkIssue(projectId, a, { repo: 'me/api', number: 1 });
      tasks.linkPr(projectId, a, { repo: 'me/api', number: 2 });
      tasks.complete(projectId, a);

      const b = tasks.create(projectId, 'b');
      expect(tasks.linkIssue(projectId, b, { repo: 'me/api', number: 1 })).toEqual({ ok: true });
      expect(tasks.linkPr(projectId, b, { repo: 'me/api', number: 2 })).toEqual({ ok: true });
      db.close();
    });

    // ADR-0038
    it('リポジトリ名の大文字小文字が違っても同じものとして数える', () => {
      const { db, tasks, projectId } = openFixture();
      const a = tasks.create(projectId, 'a');
      const b = tasks.create(projectId, 'b');
      tasks.linkIssue(projectId, a, { repo: 'me/api', number: 1 });
      tasks.linkPr(projectId, a, { repo: 'me/api', number: 2 });
      expect(tasks.linkIssue(projectId, b, { repo: 'ME/API', number: 1 }).ok).toBe(false);
      expect(tasks.linkPr(projectId, b, { repo: 'Me/Api', number: 2 }).ok).toBe(false);
      db.close();
    });
  });

  // ADR-0069
  describe('ステージの保存（ADR-0069）', () => {
    it('手動で選んだステージを保存し、開き直しても残る', () => {
      const first = openFixture();
      const id = first.tasks.create(first.projectId, 'task');
      expect(first.tasks.list(first.projectId)[0]?.stage).toBe('backlog');
      first.tasks.setStage(first.projectId, id, 'inProgress');
      first.db.close();

      const db = openDatabase(dir);
      expect(openTaskStore(db).list(first.projectId)[0]?.stage).toBe('inProgress');
      db.close();
    });

    it('自動の上書きはステージと前回の計算ステージを書き、その後の手動の変更も保存できる', () => {
      const { db, tasks, projectId } = openFixture();
      const id = tasks.create(projectId, 'task');
      tasks.applyReconcile(projectId, id, 'mergeWait', 'mergeWait');
      expect(tasks.list(projectId)[0]).toMatchObject({
        stage: 'mergeWait',
        lastComputedStage: 'mergeWait',
      });

      tasks.setStage(projectId, id, 'releaseWait');
      expect(tasks.list(projectId)[0]).toMatchObject({
        stage: 'releaseWait',
        lastComputedStage: 'mergeWait',
      });

      tasks.applyReconcile(projectId, id, 'releaseWait', null);
      expect(tasks.list(projectId)[0]).toMatchObject({
        stage: 'releaseWait',
        lastComputedStage: null,
      });
      db.close();
    });
  });

  // ADR-0067
  describe('完了は手動だけ（ADR-0067）', () => {
    it('完了にしたタスクは未完了の一覧から消え、行は残る', () => {
      const { db, tasks, projectId } = openFixture();
      const a = tasks.create(projectId, 'a');
      tasks.create(projectId, 'b');
      tasks.complete(projectId, a);
      expect(tasks.list(projectId).map((t) => t.title)).toEqual(['b']);
      expect(
        db.prepare('SELECT done_at IS NOT NULL AS done FROM tasks WHERE id = ?').get(a),
      ).toEqual({ done: 1 });
      db.close();
    });

    it('自動の上書き（ステージの書き込み）では完了にならない', () => {
      const { db, tasks, projectId } = openFixture();
      const id = tasks.create(projectId, 'task');
      tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 });
      tasks.applyReconcile(projectId, id, 'mergeWait', 'mergeWait');
      expect(tasks.list(projectId).map((t) => t.id)).toEqual([id]);
      db.close();
    });
  });

  // ADR-0044
  describe('Issue のメモは無い（ADR-0044）', () => {
    it('Issue を紐づけてもタスクのメモは変わらない', () => {
      const { db, tasks, projectId } = openFixture();
      const id = tasks.create(projectId, 'task');
      tasks.setMemo(projectId, id, 'task memo');

      expect(tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 })).toEqual({ ok: true });
      expect(tasks.list(projectId)[0]?.memo).toBe('task memo');

      tasks.linkIssue(projectId, id, null);
      expect(tasks.list(projectId)[0]).toMatchObject({ issue: null, memo: 'task memo' });
      db.close();
    });
  });
});

describe('DB: プロジェクト', () => {
  // ADR-0013
  describe('プロジェクトの保存（ADR-0013）', () => {
    it('作成・編集の結果が保存され、開き直しても残る', () => {
      const first = openFixture(['me/api']);
      expect(first.projects.rename(first.projectId, 'renamed')).toEqual({ ok: true });
      expect(first.projects.addRepo(first.projectId, 'me/web')).toEqual({ ok: true });
      expect(first.projects.removeRepo(first.projectId, 'me/api')).toEqual({ ok: true });
      first.db.close();

      const db = openDatabase(dir);
      expect(openProjectStore(db).list()).toEqual([
        { id: first.projectId, name: 'renamed', repos: ['me/web'] },
      ]);
      db.close();
    });
  });

  // ADR-0014
  describe('config.json の repos の取り込み（ADR-0014）', () => {
    it('プロジェクトが無いときに取り込むと「default」のプロジェクトができる', () => {
      const db = openDatabase(dir);
      const projects = openProjectStore(db);
      expect(projects.importConfigRepos(['me/api', 'me/web'])).toBe('import');
      expect(projects.list()).toMatchObject([{ name: 'default', repos: ['me/api', 'me/web'] }]);
      // 取り込んだ後は読まない
      expect(projects.importConfigRepos(['me/other'])).toBe('skip');
      expect(projects.list()).toHaveLength(1);
      db.close();
    });
  });

  // ADR-0016
  describe('プロジェクト名（ADR-0016）', () => {
    it('同じ名前のプロジェクトは作れず、名前の変更でも重ねられない', () => {
      const { db, projects } = openFixture([]);
      expect(projects.create('alpha', []).ok).toBe(false);
      const beta = projects.create('beta', []);
      if (!beta.ok) throw new Error(beta.reason);
      expect(projects.rename(beta.id, 'alpha').ok).toBe(false);
      db.close();
    });

    it('大文字小文字が違う名前は別の名前として作れる', () => {
      const db = openDatabase(dir);
      const projects = openProjectStore(db);
      expect(projects.create('Alpha', []).ok).toBe(true);
      expect(projects.create('alpha', []).ok).toBe(true);
      expect(projects.list().map((p) => p.name)).toEqual(['Alpha', 'alpha']);
      db.close();
    });
  });

  // ADR-0017
  describe('リポジトリは 1 つのプロジェクトだけに入る（ADR-0017）', () => {
    it('別のプロジェクトにあるリポジトリは追加も作成も拒否する', () => {
      const { db, projects, projectId } = openFixture(['me/api']);
      const beta = projects.create('beta', []);
      if (!beta.ok) throw new Error(beta.reason);
      expect(projects.addRepo(beta.id, 'me/api').ok).toBe(false);
      expect(projects.create('gamma', ['me/api']).ok).toBe(false);
      expect(projects.get(projectId)?.repos).toEqual(['me/api']);
      expect(projects.get(beta.id)?.repos).toEqual([]);
      db.close();
    });
  });

  // ADR-0019
  describe('未完了タスクが紐づくリポジトリは外せない（ADR-0019）', () => {
    it('Issue を紐づけた未完了タスクがあると外せず、紐付けを外すと外せる', () => {
      const { db, projects, tasks, projectId } = openFixture(['me/api']);
      const id = tasks.create(projectId, 'task');
      tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 });
      expect(projects.removeRepo(projectId, 'me/api').ok).toBe(false);

      tasks.linkIssue(projectId, id, null);
      expect(projects.removeRepo(projectId, 'me/api')).toEqual({ ok: true });
      db.close();
    });

    it('PR を紐づけた未完了タスクがあると外せず、タスクを完了にすると外せる', () => {
      const { db, projects, tasks, projectId } = openFixture(['me/api']);
      const id = tasks.create(projectId, 'task');
      tasks.linkPr(projectId, id, { repo: 'me/api', number: 2 });
      expect(projects.removeRepo(projectId, 'me/api').ok).toBe(false);

      tasks.complete(projectId, id);
      expect(projects.removeRepo(projectId, 'me/api')).toEqual({ ok: true });
      db.close();
    });
  });

  // ADR-0020
  describe('プロジェクトの削除（ADR-0020）', () => {
    it('未完了タスクがあると削除を拒否する', () => {
      const { db, projects, tasks, projectId } = openFixture();
      tasks.create(projectId, 'open');
      expect(projects.archive(projectId).ok).toBe(false);
      expect(projects.get(projectId)).not.toBeNull();
      db.close();
    });

    it('削除でプロジェクトと完了済みタスク（リンクを含む）がアーカイブ済みのテーブルへ移る', () => {
      const { db, projects, tasks, projectId } = openFixture(['me/api']);
      const id = tasks.create(projectId, 'done task');
      tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 });
      db.prepare<[number, string, string]>(
        'INSERT INTO task_urls (task_id, url, created_at) VALUES (?, ?, ?)',
      ).run(id, 'https://example.com', T);
      tasks.complete(projectId, id);

      expect(projects.archive(projectId)).toEqual({ ok: true });

      expect(projects.list()).toEqual([]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 });
      const archivedProject = db
        .prepare<[], { id: number; name: string; repos: string }>(
          'SELECT id, name, repos FROM archived_projects',
        )
        .all();
      expect(archivedProject).toHaveLength(1);
      expect(archivedProject[0]).toMatchObject({ id: projectId, name: 'alpha' });
      expect(archivedProject[0]?.repos).toContain('me/api');
      expect(db.prepare('SELECT id, project_id, title FROM archived_tasks').all()).toEqual([
        { id, project_id: projectId, title: 'done task' },
      ]);
      expect(
        db.prepare('SELECT task_id, kind, repo, number FROM archived_task_github_links').all(),
      ).toEqual([{ task_id: id, kind: 'issue', repo: 'me/api', number: 1 }]);
      expect(db.prepare('SELECT task_id, url FROM archived_task_urls').all()).toEqual([
        { task_id: id, url: 'https://example.com' },
      ]);
      db.close();
    });

    it('削除後に同じ名前・同じリポジトリでプロジェクトを作り直せる', () => {
      const { db, projects, projectId } = openFixture(['me/api']);
      expect(projects.archive(projectId)).toEqual({ ok: true });
      const again = projects.create('alpha', ['me/api']);
      expect(again.ok).toBe(true);
      db.close();
    });

    // ADR-0061
    it('削除で完了済みタスク間の依存関係が archived_task_dependencies へ移り、他プロジェクトには影響しない', () => {
      const { db, projects, tasks, projectId } = openFixture(['me/api']);
      const other = projects.create('beta', []);
      if (!other.ok) throw new Error(other.reason);

      const a = tasks.create(projectId, 'a');
      const b = tasks.create(projectId, 'b');
      const c = tasks.create(other.id, 'c');
      const d = tasks.create(other.id, 'd');
      const insertDep = db.prepare<[number, number, number, string]>(
        `INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at)
         VALUES (?, ?, ?, ?)`,
      );
      insertDep.run(projectId, a, b, T);
      insertDep.run(other.id, c, d, T);
      tasks.complete(projectId, a);
      tasks.complete(projectId, b);

      expect(projects.archive(projectId)).toEqual({ ok: true });

      expect(
        db
          .prepare(
            'SELECT project_id, task_id, depends_on_task_id, created_at FROM archived_task_dependencies',
          )
          .all(),
      ).toEqual([{ project_id: projectId, task_id: a, depends_on_task_id: b, created_at: T }]);
      expect(
        db
          .prepare(
            'SELECT project_id, task_id, depends_on_task_id, created_at FROM task_dependencies',
          )
          .all(),
      ).toEqual([{ project_id: other.id, task_id: c, depends_on_task_id: d, created_at: T }]);
      db.close();
    });
  });
});

describe('TaskStore.importIssues', () => {
  it('未完了タスクに紐づく Issue は別プロジェクトや大小文字違いでもスキップし、完了済みのみなら再作成する', () => {
    const { db, projects, tasks, projectId } = openFixture(['Acme/App', 'Acme/Lib']);
    const other = projects.create('beta', ['acme/other']);
    if (!other.ok) throw new Error(other.reason);

    const openTaskId = tasks.create(other.id, 'existing open');
    expect(tasks.linkIssue(other.id, openTaskId, { repo: 'acme/app', number: 1 })).toEqual({
      ok: true,
    });
    const doneTaskId = tasks.create(projectId, 'existing done');
    expect(tasks.linkIssue(projectId, doneTaskId, { repo: 'Acme/App', number: 2 })).toEqual({
      ok: true,
    });
    tasks.complete(projectId, doneTaskId);

    const result = tasks.importIssues(projectId, [
      {
        title: 'skip open',
        issue: { repo: 'Acme/App', number: 1 },
        stage: 'ready',
        lastComputedStage: 'ready',
      },
      {
        title: 'recreate closed task issue',
        issue: { repo: 'Acme/App', number: 2 },
        stage: 'inProgress',
        lastComputedStage: 'inProgress',
      },
      {
        title: 'new issue',
        issue: { repo: 'Acme/Lib', number: 3 },
        stage: 'ready',
        lastComputedStage: null,
      },
      {
        title: 'dup in batch',
        issue: { repo: 'acme/lib', number: 3 },
        stage: 'backlog',
        lastComputedStage: 'ready',
      },
    ]);

    expect(result.createdIds).toHaveLength(2);
    expect(result.skippedCount).toBe(2);
    const list = tasks.list(projectId);
    expect(
      list.map((t) => ({
        title: t.title,
        stage: t.stage,
        last: t.lastComputedStage,
        issue: t.issue,
      })),
    ).toEqual([
      {
        title: 'recreate closed task issue',
        stage: 'inProgress',
        last: 'inProgress',
        issue: { repo: 'Acme/App', number: 2 },
      },
      {
        title: 'new issue',
        stage: 'ready',
        last: null,
        issue: { repo: 'Acme/Lib', number: 3 },
      },
    ]);
    db.close();
  });

  it('途中で制約違反が起きた場合はトランザクション全体をロールバックする', () => {
    const { db, tasks, projectId } = openFixture(['acme/app']);
    db.exec(`CREATE TRIGGER fail_import_issue_13
      BEFORE INSERT ON task_github_links
      WHEN NEW.number = 13
      BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`);
    expect(() =>
      tasks.importIssues(projectId, [
        {
          title: 'should rollback',
          issue: { repo: 'acme/app', number: 12 },
          stage: 'ready',
          lastComputedStage: 'ready',
        },
        {
          title: 'triggers error',
          issue: { repo: 'acme/app', number: 13 },
          stage: 'ready',
          lastComputedStage: 'ready',
        },
      ]),
    ).toThrow('forced failure');
    expect(tasks.list(projectId)).toHaveLength(0);
    db.close();
  });
});

// ADR-0075
describe('TaskStore の依存関係', () => {
  it('登録して、未完了のタスクごとの相手を id 順で返す。解除すると消える', () => {
    const { db, tasks, projectId } = openFixture();
    const a = tasks.create(projectId, 'a');
    const b = tasks.create(projectId, 'b');
    const c = tasks.create(projectId, 'c');
    tasks.complete(projectId, c);

    expect(tasks.addDependency(projectId, a, c)).toEqual({ ok: true });
    expect(tasks.addDependency(projectId, a, b)).toEqual({ ok: true });
    const deps = tasks.listDependencies(projectId);
    expect([...deps.keys()]).toEqual([a]);
    expect(deps.get(a)?.map((d) => d.id)).toEqual([b, c]);
    expect(deps.get(a)?.[1]?.doneAt).not.toBeNull();

    expect(tasks.removeDependency(projectId, a, b)).toEqual({ ok: true });
    expect(tasks.removeDependency(projectId, a, b)).toEqual({ ok: true });
    expect(
      tasks
        .listDependencies(projectId)
        .get(a)
        ?.map((d) => d.id),
    ).toEqual([c]);
    db.close();
  });

  it('自分自身・別のプロジェクト・登録済み・循環・完了済みの待つ側は拒否して何も書かない', () => {
    const { db, projects, tasks, projectId } = openFixture();
    const other = projects.create('beta', []);
    if (!other.ok) throw new Error(other.reason);
    const a = tasks.create(projectId, 'a');
    const b = tasks.create(projectId, 'b');
    const c = tasks.create(projectId, 'c');
    const x = tasks.create(other.id, 'x');
    tasks.addDependency(projectId, a, b);
    tasks.addDependency(projectId, b, c);
    // 完了済みのタスクを通る循環も拒否する
    tasks.complete(projectId, b);

    expect(tasks.addDependency(projectId, a, a).ok).toBe(false);
    expect(tasks.addDependency(projectId, a, x).ok).toBe(false);
    expect(tasks.addDependency(projectId, a, b).ok).toBe(false);
    expect(tasks.addDependency(projectId, c, a).ok).toBe(false);
    expect(tasks.addDependency(projectId, b, a).ok).toBe(false);
    expect(tasks.removeDependency(projectId, b, c).ok).toBe(false);
    expect([...tasks.listDependencies(projectId).keys()]).toEqual([a]);
    db.close();
  });

  it('選択肢には完了済みを含むプロジェクトの全タスクを id 順で返す', () => {
    const { db, tasks, projectId } = openFixture();
    const a = tasks.create(projectId, 'a');
    const b = tasks.create(projectId, 'b');
    tasks.complete(projectId, a);
    expect(tasks.listDependencyCandidates(projectId).map((t) => t.id)).toEqual([a, b]);
    db.close();
  });
});
