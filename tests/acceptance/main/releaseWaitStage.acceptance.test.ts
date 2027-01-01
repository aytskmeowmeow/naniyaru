// 受け入れテスト: リリース待ちの追加と「Ready（担当者あり）」の廃止（docs/release-wait-stage/acceptance.md の AC-4・AC-7・AC-8）
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IssueData } from '../../../src/shared/types';
import {
  openDatabase,
  openProjectStore,
  openTaskStore,
  readStageNames,
} from '../../../src/main/db';
import { importProjectIssues, type IssueImportSource } from '../../../src/main/issueImporter';

const T = '2026-12-28T00:00:00.000Z';
const NEW_STAGES = ['inProgress', 'mergeWait', 'ready', 'releaseWait', 'waiting'];
const OLD_STAGES = ['assigned', 'inProgress', 'mergeWait', 'ready', 'waiting'];

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-release-wait-ac-'));
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function userVersion(db: Database.Database): number {
  const v = db.pragma('user_version', { simple: true });
  return typeof v === 'number' ? v : -1;
}

/** 版 2 のスキーマとデータを作る。extraSql は最後に実行する */
function createV2(extraSql: string = ''): void {
  const db = new Database(path.join(dir, 'naniyaru.db'));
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
    CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE UNIQUE INDEX tasks_project_id_id ON tasks (project_id, id);
    CREATE TABLE task_dependencies (
      project_id INTEGER NOT NULL,
      task_id INTEGER NOT NULL,
      depends_on_task_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (task_id, depends_on_task_id),
      CHECK (task_id != depends_on_task_id),
      FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE,
      FOREIGN KEY (project_id, depends_on_task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE
    );
    CREATE INDEX task_dependencies_depends_on ON task_dependencies (depends_on_task_id);
    CREATE UNIQUE INDEX archived_tasks_project_id_id ON archived_tasks (project_id, id);
    CREATE TABLE archived_task_dependencies (
      project_id INTEGER NOT NULL,
      task_id INTEGER NOT NULL,
      depends_on_task_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (task_id, depends_on_task_id),
      CHECK (task_id != depends_on_task_id),
      FOREIGN KEY (project_id, task_id) REFERENCES archived_tasks(project_id, id) ON DELETE CASCADE,
      FOREIGN KEY (project_id, depends_on_task_id) REFERENCES archived_tasks(project_id, id) ON DELETE CASCADE
    );

    INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}');
    INSERT INTO project_repos (project_id, repo, added_at) VALUES (1, 'acme/app', '${T}');
    INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, memo, created_at, done_at) VALUES
      (1, 1, 'assigned open', 'assigned', 'assigned', 'memo1', '${T}', NULL),
      (2, 1, 'assigned done', 'assigned', NULL, 'memo2', '${T}', '${T}'),
      (3, 1, 'last only', 'inProgress', 'assigned', '', '${T}', NULL),
      (4, 1, 'waiting', 'waiting', 'waiting', '', '${T}', NULL),
      (5, 1, 'ready', 'ready', 'ready', '', '${T}', NULL),
      (6, 1, 'merge', 'mergeWait', NULL, '', '${T}', NULL);
    INSERT INTO task_github_links (task_id, kind, repo, number) VALUES
      (1, 'issue', 'acme/app', 10), (6, 'pr', 'acme/app', 20);
    INSERT INTO task_urls (id, task_id, url, label, created_at) VALUES
      (1, 1, 'https://example.com/spec', 'spec', '${T}');
    INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at) VALUES
      (1, 1, 4, '${T}');
    INSERT INTO archived_projects (id, name, repos, created_at, archived_at) VALUES
      (9, 'old', '["acme/old"]', '${T}', '${T}');
    INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, memo, created_at, done_at, archived_at) VALUES
      (90, 9, 'old task', 'assigned', 'assigned', 'old memo', '${T}', '${T}', '${T}');
  `);
  db.exec(extraSql);
  db.pragma('user_version = 2');
  db.close();
}

/** stages 以外の、移行で中身を確かめるテーブル */
const TABLES = [
  'projects',
  'project_repos',
  'tasks',
  'task_github_links',
  'task_urls',
  'task_dependencies',
  'archived_projects',
  'archived_tasks',
] as const;

function dump(db: Database.Database): Record<string, unknown[]> {
  return Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
}

function dumpFile(): Record<string, unknown[]> {
  const db = new Database(path.join(dir, 'naniyaru.db'), { readonly: true });
  try {
    return dump(db);
  } finally {
    db.close();
  }
}

function taskRow(
  id: number,
  title: string,
  stage: string,
  last: string | null,
  memo: string = '',
  doneAt: string | null = null,
): Record<string, unknown> {
  return {
    id,
    project_id: 1,
    title,
    stage,
    last_computed_stage: last,
    memo,
    created_at: T,
    done_at: doneAt,
  };
}

describe('リリース待ちのステージ: DB とインポート（受け入れ）', () => {
  // ADR-0066
  it('AC-4: 担当者のいる Issue をインポートすると「着手可能」で作られる', async () => {
    const db = openDatabase(dir);
    try {
      const created = openProjectStore(db).create('alpha', ['acme/app']);
      if (!created.ok) throw new Error(created.reason);
      const tasks = openTaskStore(db);
      const issue: IssueData = {
        repo: 'acme/app',
        number: 1,
        title: 'issue 1',
        body: '',
        url: 'https://github.com/acme/app/issues/1',
        state: 'OPEN',
        labels: [],
        assignees: ['bob'],
        blockedBy: [],
        blocking: [],
        depSource: 'github',
      };
      const source: IssueImportSource = {
        fetchViewerLogin: () => Promise.resolve({ ok: true, login: 'alice' }),
        fetchRepo: (repo) =>
          Promise.resolve({ repo, issues: [issue], prs: [], prsOk: true, errors: [], fatal: null }),
      };
      await importProjectIssues({
        projectId: created.id,
        projectRepos: ['acme/app'],
        mode: 'all',
        repos: ['acme/app'],
        inProgressLabel: 'doing',
        taskStore: tasks,
        source,
      });
      expect(tasks.list(created.id).map((t) => [t.stage, t.lastComputedStage])).toEqual([
        ['ready', 'ready'],
      ]);
    } finally {
      db.close();
    }
  });

  // ADR-0065, ADR-0068
  it('AC-7: 版 2 の DB の assigned が ready に移り、ほかのデータは変わらない', () => {
    createV2();
    const expected = {
      ...dumpFile(),
      tasks: [
        taskRow(1, 'assigned open', 'ready', 'ready', 'memo1'),
        taskRow(2, 'assigned done', 'ready', null, 'memo2', T),
        taskRow(3, 'last only', 'inProgress', 'ready'),
        taskRow(4, 'waiting', 'waiting', 'waiting'),
        taskRow(5, 'ready', 'ready', 'ready'),
        taskRow(6, 'merge', 'mergeWait', null),
      ],
    };

    // 2 回目は、開き直しても中身が変わらないことを見る
    for (let i = 0; i < 2; i++) {
      const db = openDatabase(dir);
      try {
        expect(userVersion(db)).toBe(3);
        expect(readStageNames(db).sort()).toEqual(NEW_STAGES);
        expect(dump(db)).toEqual(expected);
      } finally {
        db.close();
      }
    }
  });

  // ADR-0068
  it('AC-8 (a): 新しい DB は版 3 で作られ、ステージは新しい 5 つになる', () => {
    const db = openDatabase(dir);
    try {
      expect(userVersion(db)).toBe(3);
      expect(readStageNames(db).sort()).toEqual(NEW_STAGES);
    } finally {
      db.close();
    }
  });

  // ADR-0042
  it('AC-8 (b): 移行の最後で失敗したら、版 2 のまま何も変わらない', () => {
    createV2(
      "CREATE TRIGGER fail_stage_delete BEFORE DELETE ON stages BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
    );
    const before = dumpFile();

    expect(() => openDatabase(dir).close()).toThrow();

    expect(dumpFile()).toEqual(before);
    const db = new Database(path.join(dir, 'naniyaru.db'), { readonly: true });
    try {
      expect(userVersion(db)).toBe(2);
      expect(readStageNames(db).sort()).toEqual(OLD_STAGES);
    } finally {
      db.close();
    }
  });
});
