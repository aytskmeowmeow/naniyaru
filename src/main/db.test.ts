import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  openDatabase,
  openNotesStore,
  openProjectStore,
  openTaskStore,
  readStageNames,
  type Db,
  type ProjectStore,
  type TaskStore,
} from './db';
import { mergeMemo } from '../shared/task';

/** 移行の最新の版 */
const LATEST_VERSION = 2;
const BACKUP_NAME = 'naniyaru.v1-backup.db';

/** 版 1 の DB のスキーマ（版 1 の migrateToV1 が作ったテーブル）。過去の版なので変わらない */
const V1_SCHEMA = `
  CREATE TABLE issue_notes (
    repo TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    memo TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (repo, issue_number)
  );
  CREATE TABLE tasks (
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
    done_at TEXT,
    project_id INTEGER
  );
  CREATE UNIQUE INDEX tasks_open_issue ON tasks (issue_repo, issue_number)
    WHERE done_at IS NULL AND issue_repo IS NOT NULL;
  CREATE UNIQUE INDEX tasks_open_pr ON tasks (pr_repo, pr_number)
    WHERE done_at IS NULL AND pr_repo IS NOT NULL;
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE project_repos (
    project_id INTEGER NOT NULL,
    repo TEXT NOT NULL COLLATE NOCASE UNIQUE,
    added_at TEXT NOT NULL
  );
  CREATE TABLE archived_projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    repos TEXT NOT NULL,
    created_at TEXT NOT NULL,
    archived_at TEXT NOT NULL
  );
  CREATE TABLE archived_tasks (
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
  );
  CREATE TABLE app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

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

/** 版 1 の DB を作り、seed で行を入れて閉じる */
function createV1Db(seed: (raw: Database.Database) => void = (): void => {}): void {
  const raw = new Database(dbPath());
  raw.exec(V1_SCHEMA);
  seed(raw);
  raw.pragma('user_version = 1');
  raw.close();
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
  // ADR-0039
  describe('版ごとの移行（ADR-0039）', () => {
    it('新しい空の DB（版 0）を最新の版まで移行する', () => {
      const db = openDatabase(dir);
      expect(userVersion(db)).toBe(LATEST_VERSION);
      db.close();
    });

    it('版 1 の DB を最新の版まで移行する', () => {
      createV1Db();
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
      // 版 2 の段の前処理（バックアップ）も走らない
      expect(fs.existsSync(path.join(dir, BACKUP_NAME))).toBe(false);
    });
  });

  // ADR-0040
  describe('版 2 への移行で使えない行を片付ける（ADR-0040）', () => {
    function seedUnusableRows(raw: Database.Database): void {
      raw.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'p1', '${T}')`);
      raw.exec(
        `INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
         VALUES (10, 'old', '[]', '${T}', '${T}')`,
      );
      raw.exec(`INSERT INTO project_repos (project_id, repo, added_at) VALUES
        (1, 'me/api', '${T}'), (99, 'me/ghost', '${T}')`);
      raw.exec(`INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, created_at) VALUES
        (1, 1, 'bad stage', 'bogus', 'nope', '${T}'),
        (2, NULL, 'no project', 'ready', NULL, '${T}'),
        (3, 99, 'missing project', 'ready', NULL, '${T}'),
        (4, 1, 'good', 'inProgress', 'mergeWait', '${T}')`);
      raw.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, created_at, archived_at) VALUES
        (5, 10, 'archived ok', 'whatever', '${T}', '${T}'),
        (6, 77, 'archived orphan', 'ready', '${T}', '${T}')`);
    }

    it('使えない行を消し・寄せ、消えない行は残す。外部キー違反で失敗しない', () => {
      createV1Db(seedUnusableRows);
      const db = openDatabase(dir);

      const tasks = db
        .prepare<[], { id: number; stage: string; last_computed_stage: string | null }>(
          'SELECT id, stage, last_computed_stage FROM tasks ORDER BY id',
        )
        .all();
      expect(tasks).toEqual([
        // 5 値以外の stage は ready、5 値以外の last_computed_stage は NULL
        { id: 1, stage: 'ready', last_computed_stage: null },
        // project_id が NULL（2）・存在しないプロジェクト（3）のタスクは消える
        { id: 4, stage: 'inProgress', last_computed_stage: 'mergeWait' },
      ]);

      const repos = db
        .prepare<[], { repo: string }>('SELECT repo FROM project_repos ORDER BY rowid')
        .all();
      expect(repos.map((r) => r.repo)).toEqual(['me/api']);

      const archived = db
        .prepare<[], { id: number; stage: string }>(
          'SELECT id, stage FROM archived_tasks ORDER BY id',
        )
        .all();
      // アーカイブ側の stage は寄せない（外部キーが無い。ADR-0033）
      expect(archived).toEqual([{ id: 5, stage: 'whatever' }]);

      expect(db.pragma('foreign_key_check')).toEqual([]);
      db.close();
    });
  });

  // ADR-0041
  describe('版 2 への移行の前のバックアップ（ADR-0041）', () => {
    const backupPath = (): string => path.join(dir, BACKUP_NAME);

    it('版 1 の DB を開くと、移行前の中身のバックアップが同じフォルダにできる', () => {
      createV1Db((raw) => {
        raw.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'p1', '${T}')`);
        raw.exec(`INSERT INTO tasks (id, project_id, title, stage, issue_repo, issue_number, created_at)
          VALUES (1, 1, 'task', 'ready', 'me/api', 3, '${T}')`);
      });
      openDatabase(dir).close();

      const backup = openRaw(backupPath());
      expect(userVersion(backup)).toBe(1);
      expect(columns(backup, 'tasks')).toContain('issue_repo');
      expect(
        backup.prepare<[], { issue_repo: string }>('SELECT issue_repo FROM tasks').get(),
      ).toEqual({ issue_repo: 'me/api' });
      backup.close();
    });

    it('バックアップがすでにあれば上書きしない', () => {
      createV1Db();
      fs.writeFileSync(backupPath(), 'existing');
      openDatabase(dir).close();
      expect(fs.readFileSync(backupPath(), 'utf8')).toBe('existing');
    });

    it('新しい空の DB ではバックアップを作らない', () => {
      openDatabase(dir).close();
      expect(fs.existsSync(backupPath())).toBe(false);
    });

    it('複製に失敗したら移行が走らず、DB は版 1 のまま残る', () => {
      createV1Db();
      // 一時ファイルの場所に中身のあるフォルダを置き、複製の準備で失敗させる
      const tmp = `${backupPath()}.tmp`;
      fs.mkdirSync(tmp);
      fs.writeFileSync(path.join(tmp, 'x'), 'x');

      expect(() => openDatabase(dir)).toThrow();

      const raw = openRaw();
      expect(userVersion(raw)).toBe(1);
      expect(columns(raw, 'tasks')).toContain('issue_repo');
      raw.close();
      expect(fs.existsSync(backupPath())).toBe(false);
    });
  });

  // ADR-0042
  describe('移行の失敗（ADR-0042）', () => {
    it('移行が失敗したら、DB は失敗した段の前の版のまま残る（部分的に反映されない）', () => {
      createV1Db((raw) => {
        raw.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'p1', '${T}')`);
        raw.exec(`INSERT INTO tasks (id, project_id, title, stage, created_at)
          VALUES (1, 1, 'task', 'ready', '${T}')`);
        // 版 2 の段が作る stages を先に置いて、段の途中で失敗させる
        raw.exec('CREATE TABLE stages (name TEXT PRIMARY KEY)');
      });

      expect(() => openDatabase(dir)).toThrow();

      const raw = openRaw();
      expect(userVersion(raw)).toBe(1);
      const tables = tableNames(raw);
      expect(tables).toContain('tasks');
      expect(tables).not.toContain('tasks_v1');
      expect(tables).not.toContain('task_github_links');
      expect(columns(raw, 'tasks')).toContain('issue_repo');
      expect(raw.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 1 });
      raw.close();
    });
  });
});

describe('DB: スキーマ', () => {
  // ADR-0033
  describe('stages マスタ（ADR-0033）', () => {
    const FIVE = ['assigned', 'inProgress', 'mergeWait', 'ready', 'waiting'];

    it('新しい DB と版 1 からの移行後に 5 つのステージが入る', () => {
      const fresh = openDatabase(dir);
      expect(readStageNames(fresh).sort()).toEqual(FIVE);
      fresh.close();

      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir);
      createV1Db();
      const migrated = openDatabase(dir);
      expect(readStageNames(migrated).sort()).toEqual(FIVE);
      migrated.close();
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
      expect(constraintCode(() => db.exec("DELETE FROM stages WHERE name = 'ready'"))).toBe(
        'SQLITE_CONSTRAINT_TRIGGER',
      );
      expect(readStageNames(db)).toContain('ready');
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

    it('新しい DB でも版 1 からの移行後でも NOT NULL', () => {
      const fresh = openDatabase(dir);
      expect(projectIdNotNull(fresh)).toBe(1);
      fresh.close();

      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir);
      createV1Db();
      const migrated = openDatabase(dir);
      expect(projectIdNotNull(migrated)).toBe(1);
      migrated.close();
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

  // ADR-0011
  describe('タスクの項目（ADR-0011）', () => {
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
    it('版 1 の Issue / PR の 4 列が task_github_links に写り、tasks に残らない', () => {
      createV1Db((raw) => {
        raw.exec(`INSERT INTO projects (id, name, created_at) VALUES (1, 'p1', '${T}')`);
        raw.exec(`INSERT INTO tasks (id, project_id, title, stage, issue_repo, issue_number,
            pr_repo, pr_number, created_at) VALUES
          (1, 1, 'both', 'ready', 'me/api', 3, 'me/web', 4, '${T}'),
          (2, 1, 'issue only', 'ready', 'me/api', 5, NULL, NULL, '${T}'),
          (3, 1, 'none', 'ready', NULL, NULL, NULL, NULL, '${T}')`);
        raw.exec(`INSERT INTO archived_projects (id, name, repos, created_at, archived_at)
          VALUES (10, 'old', '[]', '${T}', '${T}')`);
        raw.exec(`INSERT INTO archived_tasks (id, project_id, title, stage, pr_repo, pr_number,
            created_at, archived_at) VALUES (8, 10, 'archived', 'ready', 'me/web', 9, '${T}', '${T}')`);
      });
      const db = openDatabase(dir);

      expect(
        db
          .prepare(
            'SELECT task_id, kind, repo, number FROM task_github_links ORDER BY task_id, kind',
          )
          .all(),
      ).toEqual([
        { task_id: 1, kind: 'issue', repo: 'me/api', number: 3 },
        { task_id: 1, kind: 'pr', repo: 'me/web', number: 4 },
        { task_id: 2, kind: 'issue', repo: 'me/api', number: 5 },
      ]);
      expect(
        db.prepare('SELECT task_id, kind, repo, number FROM archived_task_github_links').all(),
      ).toEqual([{ task_id: 8, kind: 'pr', repo: 'me/web', number: 9 }]);
      for (const col of ['issue_repo', 'issue_number', 'pr_repo', 'pr_number']) {
        expect(columns(db, 'tasks')).not.toContain(col);
        expect(columns(db, 'archived_tasks')).not.toContain(col);
      }

      // 読み出し: ステージの計算・カードの統合に使う repo と number が取れる
      expect(
        openTaskStore(db)
          .list(1)
          .map((t) => ({ id: t.id, issue: t.issue, pr: t.pr })),
      ).toEqual([
        { id: 1, issue: { repo: 'me/api', number: 3 }, pr: { repo: 'me/web', number: 4 } },
        { id: 2, issue: { repo: 'me/api', number: 5 }, pr: null },
        { id: 3, issue: null, pr: null },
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

  // ADR-0005
  describe('ステージの保存（ADR-0005）', () => {
    it('手動で選んだステージを保存し、開き直しても残る', () => {
      const first = openFixture();
      const id = first.tasks.create(first.projectId, 'task');
      expect(first.tasks.list(first.projectId)[0]?.stage).toBe('ready');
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

      tasks.setStage(projectId, id, 'assigned');
      expect(tasks.list(projectId)[0]).toMatchObject({
        stage: 'assigned',
        lastComputedStage: 'mergeWait',
      });

      tasks.applyReconcile(projectId, id, 'assigned', null);
      expect(tasks.list(projectId)[0]).toMatchObject({
        stage: 'assigned',
        lastComputedStage: null,
      });
      db.close();
    });
  });

  // ADR-0009
  describe('完了は手動だけ（ADR-0009）', () => {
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

  // ADR-0012
  describe('メモの移し替え（ADR-0012）', () => {
    it('Issue を紐づけると Issue のメモがタスクのメモへ移り、Issue 側から消える', () => {
      const { db, tasks, projectId } = openFixture();
      const notes = openNotesStore(db);
      notes.set('me/api', 1, 'issue memo');
      const id = tasks.create(projectId, 'task');
      tasks.setMemo(projectId, id, 'task memo');

      expect(tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 })).toEqual({ ok: true });
      expect(tasks.list(projectId)[0]?.memo).toBe(mergeMemo('task memo', 'issue memo'));
      expect(notes.getAll()).toEqual({});
      db.close();
    });

    it('紐付けを外してもメモはタスクに残り、Issue のメモは戻らない', () => {
      const { db, tasks, projectId } = openFixture();
      const notes = openNotesStore(db);
      notes.set('me/api', 1, 'issue memo');
      const id = tasks.create(projectId, 'task');
      tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 });

      tasks.linkIssue(projectId, id, null);
      expect(tasks.list(projectId)[0]).toMatchObject({ issue: null, memo: 'issue memo' });
      expect(notes.getAll()).toEqual({});
      db.close();
    });

    it('完了にしてもメモはタスクに残り、Issue のメモは戻らない', () => {
      const { db, tasks, projectId } = openFixture();
      const notes = openNotesStore(db);
      notes.set('me/api', 1, 'issue memo');
      const id = tasks.create(projectId, 'task');
      tasks.linkIssue(projectId, id, { repo: 'me/api', number: 1 });

      tasks.complete(projectId, id);
      expect(db.prepare('SELECT memo FROM tasks WHERE id = ?').get(id)).toEqual({
        memo: 'issue memo',
      });
      expect(notes.getAll()).toEqual({});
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
  });
});
