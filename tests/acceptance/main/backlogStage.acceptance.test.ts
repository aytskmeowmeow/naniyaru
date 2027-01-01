// 受け入れテスト: 「待機」の廃止・バックログの追加・GitHub の blocked by の撤去（docs/backlog-and-block/acceptance.md の AC-3・AC-8・AC-9・AC-10）
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeIssues } from '../../../src/shared/stage';
import { buildBoard, computeTaskStage } from '../../../src/shared/task';
import type { IssueData, PrData } from '../../../src/shared/types';
import {
  openDatabase,
  openProjectStore,
  openTaskStore,
  readStageNames,
  type Db,
  type TaskStore,
} from '../../../src/main/db';
import { fetchAll } from '../../../src/main/fetcher';
import { runGh, type GhResult } from '../../../src/main/gh';
import {
  importProjectIssues,
  type IssueImportSource,
  type RepoImportFetch,
} from '../../../src/main/issueImporter';

vi.mock('../../../src/main/gh', () => ({ runGh: vi.fn() }));

const T = '2026-12-29T00:00:00.000Z';
const REPO = 'acme/app';
const IN_PROGRESS_LABEL = 'doing';
const NEW_STAGES = ['backlog', 'inProgress', 'mergeWait', 'ready', 'releaseWait'];
const V3_STAGES = ['inProgress', 'mergeWait', 'ready', 'releaseWait', 'waiting'];
const V2_STAGES = ['assigned', 'inProgress', 'mergeWait', 'ready', 'waiting'];

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-backlog-ac-'));
  vi.mocked(runGh).mockReset();
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  db: Db;
  tasks: TaskStore;
  projectId: number;
}

function openFixture(): Fixture {
  const db = openDatabase(dir);
  const created = openProjectStore(db).create('alpha', [REPO]);
  if (!created.ok) throw new Error(created.reason);
  return { db, tasks: openTaskStore(db), projectId: created.id };
}

// ---- gh の代役（AC-3） ----

function ok(json: unknown): GhResult {
  return { ok: true, stdout: JSON.stringify(json) };
}

const BLOCKED_BODY = 'Blocked by #2, other/repo#3';

function depNode(repo: string, number: number): Record<string, unknown> {
  return { number, title: `dep ${number}`, state: 'OPEN', repository: { nameWithOwner: repo } };
}

/** #1 は #2 と other/repo#3 にブロックされている。GitHub がその関係を返しても使わないことを見る */
function graphqlNode(number: number): Record<string, unknown> {
  return {
    number,
    title: `issue ${number}`,
    body: number === 1 ? BLOCKED_BODY : '',
    url: `https://github.com/${REPO}/issues/${number}`,
    state: 'OPEN',
    labels: { nodes: [] },
    assignees: { nodes: [] },
    blockedBy: { nodes: number === 1 ? [depNode(REPO, 2), depNode('other/repo', 3)] : [] },
    blocking: { nodes: number === 2 ? [depNode(REPO, 1)] : [] },
  };
}

function listItem(number: number): Record<string, unknown> {
  return {
    number,
    title: `issue ${number}`,
    body: number === 1 ? BLOCKED_BODY : '',
    url: `https://github.com/${REPO}/issues/${number}`,
    state: 'OPEN',
    labels: [],
    assignees: [],
  };
}

function setupGh(): void {
  vi.mocked(runGh).mockImplementation((args: readonly string[]): Promise<GhResult> => {
    const head = `${args[0]} ${args[1]}`;
    if (head === 'issue list') return Promise.resolve(ok([listItem(1), listItem(2)]));
    if (head === 'pr list') return Promise.resolve(ok([]));
    if (head === 'api graphql') {
      return Promise.resolve(
        ok({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [graphqlNode(1), graphqlNode(2)],
              },
            },
          },
        }),
      );
    }
    return Promise.resolve({
      ok: false,
      error: { kind: 'other', message: `unexpected gh call: ${head}` },
    });
  });
}

/** gh への問い合わせに、GitHub の依存関係と、プロジェクトの外のリポジトリが出てこない */
function expectNoBlockerQueries(): void {
  const calls = vi
    .mocked(runGh)
    .mock.calls.map(([args, options]) => JSON.stringify([args, options ?? null]));
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call).not.toContain('blockedBy');
    expect(call).not.toContain('blocking');
    expect(call).not.toContain('other/repo');
  }
}

// ADR-0070, ADR-0072
describe('GitHub のブロッカーを使わない（受け入れ）', () => {
  it('AC-3: 取得しても、計算ステージ・カード・エラーにブロッカーが出てこない', async () => {
    setupGh();
    const result = await fetchAll([REPO], [{ id: 1, issue: { repo: REPO, number: 1 }, pr: null }]);
    expect(result.errors).toEqual([]);
    expect(result.fetchFailed).toBe(false);
    expectNoBlockerQueries();

    const issues = computeIssues({
      issues: result.issues,
      prs: result.prs,
      inProgressLabel: IN_PROGRESS_LABEL,
    });
    const key = `${REPO}#1`;
    const computed = computeTaskStage({
      issue: { repo: REPO, number: 1 },
      pr: null,
      linkedIssue: result.linkedIssues.get(key) ?? null,
      linkedPr: null,
      issueCard: issues.find((i) => i.key === key) ?? null,
      prListFailed: result.prListFailed,
      inProgressLabel: IN_PROGRESS_LABEL,
    });
    expect(computed).toBe('ready');

    const cards = buildBoard({
      issues,
      tasks: [
        {
          id: 1,
          title: 'task 1',
          stage: 'ready',
          lastComputedStage: 'ready',
          memo: '',
          issue: { repo: REPO, number: 1 },
          pr: null,
          urls: [],
        },
      ],
      linkedIssues: result.linkedIssues,
      linkedPrs: result.linkedPrs,
      computed: new Map([[1, computed]]),
    });
    expect(cards).toHaveLength(1);
    for (const field of ['openBlockers', 'blocking', 'inCycle', 'depSource']) {
      expect(cards[0]).not.toHaveProperty(field);
    }
  });

  it('AC-3: インポートしても、ブロッカーを問い合わせず「バックログ」で作る', async () => {
    setupGh();
    const { db, tasks, projectId } = openFixture();
    try {
      const outcome = await importProjectIssues({
        projectId,
        projectRepos: [REPO],
        mode: 'all',
        repos: [REPO],
        inProgressLabel: IN_PROGRESS_LABEL,
        taskStore: tasks,
      });
      expect(outcome.result).toEqual({ ok: true, createdCount: 2, skippedCount: 0, errors: [] });
      expectNoBlockerQueries();
      const issue1 = tasks.list(projectId).find((t) => t.issue?.number === 1);
      expect([issue1?.stage, issue1?.lastComputedStage]).toEqual(['backlog', 'ready']);
    } finally {
      db.close();
    }
  });
});

// ---- 新しいタスク（AC-8） ----

function issueData(number: number, labels: string[] = []): IssueData {
  return {
    repo: REPO,
    number,
    title: `issue ${number}`,
    body: '',
    url: `https://github.com/${REPO}/issues/${number}`,
    state: 'OPEN',
    labels,
    assignees: [],
  };
}

const PR_FOR_3: PrData = {
  repo: REPO,
  number: 50,
  title: 'pr for 3',
  url: `https://github.com/${REPO}/pull/50`,
  closingIssues: [{ repo: REPO, number: 3 }],
  ci: 'SUCCESS',
  review: 'APPROVED',
  mergeable: 'MERGEABLE',
};

function importSource(over: Partial<RepoImportFetch>): IssueImportSource {
  return {
    fetchViewerLogin: () => Promise.resolve({ ok: true, login: 'alice' }),
    fetchRepo: (repo: string): Promise<RepoImportFetch> =>
      Promise.resolve({ repo, issues: [], prs: [], prsOk: true, errors: [], fatal: null, ...over }),
  };
}

async function importedStages(
  over: Partial<RepoImportFetch>,
): Promise<Array<[number | undefined, string, string | null]>> {
  const { db, tasks, projectId } = openFixture();
  try {
    await importProjectIssues({
      projectId,
      projectRepos: [REPO],
      mode: 'all',
      repos: [REPO],
      inProgressLabel: IN_PROGRESS_LABEL,
      taskStore: tasks,
      source: importSource(over),
    });
    return tasks.list(projectId).map((t) => [t.issue?.number, t.stage, t.lastComputedStage]);
  } finally {
    db.close();
  }
}

// ADR-0073
describe('新しいタスクの初期ステージ（受け入れ）', () => {
  it('AC-8 (a): 新しいタスクは「バックログ」で作られる', () => {
    const { db, tasks, projectId } = openFixture();
    try {
      tasks.create(projectId, 'new');
      expect(tasks.list(projectId).map((t) => [t.stage, t.lastComputedStage])).toEqual([
        ['backlog', null],
      ]);
    } finally {
      db.close();
    }
  });

  it('AC-8 (d): インポートは、作業中と PR ありだけ計算ステージの列に入れる', async () => {
    const issues = [issueData(1), issueData(2, [IN_PROGRESS_LABEL]), issueData(3)];
    expect(await importedStages({ issues, prs: [PR_FOR_3] })).toEqual([
      [1, 'backlog', 'ready'],
      [2, 'inProgress', 'inProgress'],
      [3, 'mergeWait', 'mergeWait'],
    ]);
  });

  it('AC-8 (e): PR 一覧の取得に失敗したら「バックログ」に入れる', async () => {
    const over: Partial<RepoImportFetch> = {
      issues: [issueData(2, [IN_PROGRESS_LABEL])],
      prsOk: false,
      errors: [{ repo: REPO, message: 'PR を取得できません' }],
    };
    expect(await importedStages(over)).toEqual([[2, 'backlog', null]]);
  });
});

// ---- DB の移行（AC-9・AC-10） ----

function userVersion(db: Database.Database): number {
  const v = db.pragma('user_version', { simple: true });
  return typeof v === 'number' ? v : -1;
}

/** 版 2 と版 3 はテーブルが同じで、stages の中身だけが違う */
const SCHEMA = `
  CREATE TABLE stages (name TEXT PRIMARY KEY);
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
`;

/** [stage, last_computed_stage, 完了済みか]。id は 1 からの連番 */
type TaskSeed = readonly [string, string | null, boolean];

function createOldDb(
  version: 2 | 3,
  stages: readonly string[],
  seeds: readonly TaskSeed[],
  extraSql: string = '',
): void {
  const db = new Database(path.join(dir, 'naniyaru.db'));
  db.exec(SCHEMA);
  const insertStage = db.prepare<[string]>('INSERT INTO stages (name) VALUES (?)');
  for (const s of stages) insertStage.run(s);
  db.exec(`
    INSERT INTO projects (id, name, created_at) VALUES (1, 'alpha', '${T}');
    INSERT INTO project_repos (project_id, repo, added_at) VALUES (1, '${REPO}', '${T}');
  `);
  const insertTask = db.prepare<
    [number, string, string, string | null, string, string, string | null]
  >(
    `INSERT INTO tasks (id, project_id, title, stage, last_computed_stage, memo, created_at, done_at)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
  );
  seeds.forEach(([stage, last, done], i) => {
    insertTask.run(i + 1, `task ${i + 1}`, stage, last, `memo ${i + 1}`, T, done ? T : null);
  });
  db.exec(`
    INSERT INTO task_github_links (task_id, kind, repo, number) VALUES
      (1, 'issue', '${REPO}', 10), (2, 'pr', '${REPO}', 20);
    INSERT INTO task_urls (id, task_id, url, label, created_at) VALUES
      (1, 1, 'https://example.com/spec', 'spec', '${T}');
    INSERT INTO task_dependencies (project_id, task_id, depends_on_task_id, created_at) VALUES
      (1, 1, 2, '${T}');
    INSERT INTO archived_projects (id, name, repos, created_at, archived_at) VALUES
      (9, 'old', '["acme/old"]', '${T}', '${T}');
    INSERT INTO archived_tasks (id, project_id, title, stage, last_computed_stage, memo, created_at, done_at, archived_at) VALUES
      (90, 9, 'old task', 'waiting', 'waiting', 'old memo', '${T}', '${T}', '${T}');
  `);
  db.exec(extraSql);
  db.pragma(`user_version = ${version}`);
  db.close();
}

/** stages 以外の、移行で中身を確かめるテーブル */
const TABLES = [
  'projects',
  'project_repos',
  'task_github_links',
  'task_urls',
  'task_dependencies',
  'archived_projects',
  'archived_tasks',
] as const;

interface TaskRow {
  id: number;
  project_id: number;
  title: string;
  stage: string;
  last_computed_stage: string | null;
  memo: string;
  created_at: string;
  done_at: string | null;
}

interface Dump {
  tasks: TaskRow[];
  others: Record<string, unknown[]>;
}

function dump(db: Database.Database): Dump {
  return {
    tasks: db.prepare<[], TaskRow>('SELECT * FROM tasks ORDER BY id').all(),
    others: Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all()])),
  };
}

function dumpFile(): Dump {
  const db = new Database(path.join(dir, 'naniyaru.db'), { readonly: true });
  try {
    return dump(db);
  } finally {
    db.close();
  }
}

const V3_SEEDS: readonly TaskSeed[] = [
  ['waiting', 'waiting', false],
  ['waiting', 'waiting', true],
  ['waiting', 'ready', false],
  ['inProgress', 'waiting', false],
  ['ready', 'ready', false],
  ['inProgress', 'inProgress', false],
  ['mergeWait', null, false],
  ['releaseWait', 'releaseWait', false],
];

const V2_SEEDS: readonly TaskSeed[] = [
  ['waiting', 'waiting', false],
  ['waiting', 'waiting', true],
  ['assigned', 'assigned', false],
  ['assigned', 'waiting', true],
  ['mergeWait', 'mergeWait', false],
];

// ADR-0069
describe('「待機」を無くす DB の移行（受け入れ）', () => {
  it.each([
    { name: '(a) 版 3', version: 3 as const, stages: V3_STAGES, seeds: V3_SEEDS },
    { name: '(b) 版 2', version: 2 as const, stages: V2_STAGES, seeds: V2_SEEDS },
  ])(
    'AC-9 $name: waiting が ready に移り、ほかのデータは変わらない',
    ({ version, stages, seeds }) => {
      createOldDb(version, stages, seeds);
      const before = dumpFile();
      const move = (s: string): string => (s === 'waiting' || s === 'assigned' ? 'ready' : s);
      const expected: Dump = {
        tasks: before.tasks.map((t) => ({
          ...t,
          stage: move(t.stage),
          last_computed_stage: t.last_computed_stage === null ? null : move(t.last_computed_stage),
        })),
        others: before.others,
      };

      // 2 回目は、開き直しても中身が変わらないことを見る
      for (let i = 0; i < 2; i++) {
        const db = openDatabase(dir);
        try {
          expect(userVersion(db)).toBe(4);
          expect(readStageNames(db).sort()).toEqual(NEW_STAGES);
          expect(dump(db)).toEqual(expected);
        } finally {
          db.close();
        }
      }
    },
  );

  // ADR-0068
  it('AC-10 (a): 新しい DB は版 4 で作られ、ステージは新しい 5 つになる', () => {
    const db = openDatabase(dir);
    try {
      expect(userVersion(db)).toBe(4);
      expect(readStageNames(db).sort()).toEqual(NEW_STAGES);
    } finally {
      db.close();
    }
  });

  // ADR-0042
  it('AC-10 (b): 移行の最後で失敗したら、版 3 のまま何も変わらない', () => {
    createOldDb(
      3,
      V3_STAGES,
      V3_SEEDS,
      "CREATE TRIGGER fail_stage_delete BEFORE DELETE ON stages BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
    );
    const before = dumpFile();

    expect(() => openDatabase(dir).close()).toThrow();

    expect(dumpFile()).toEqual(before);
    const db = new Database(path.join(dir, 'naniyaru.db'), { readonly: true });
    try {
      expect(userVersion(db)).toBe(3);
      expect(readStageNames(db).sort()).toEqual(V3_STAGES);
    } finally {
      db.close();
    }
  });
});
