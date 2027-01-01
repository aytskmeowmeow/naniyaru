// 受け入れテスト: Issue インポートの DB 保存・取得・ステージ計算・エラー処理（docs/import-issues/acceptance.md の AC-3〜AC-9）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readyKeysToSuppress } from '../../../src/shared/taskOps';
import type { IssueData, PrData } from '../../../src/shared/types';
import {
  openDatabase,
  openProjectStore,
  openTaskStore,
  type Db,
  type ImportTaskItem,
  type ProjectStore,
  type TaskStore,
} from '../../../src/main/db';
import { runGh, type GhResult } from '../../../src/main/gh';
import {
  importProjectIssues,
  type IssueImportSource,
  type RepoImportFetch,
} from '../../../src/main/issueImporter';

vi.mock('../../../src/main/gh', () => ({ runGh: vi.fn() }));

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-import-ac-'));
  vi.mocked(runGh).mockReset();
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  db: Db;
  projects: ProjectStore;
  tasks: TaskStore;
  projectId: number;
}

function openFixture(repos: readonly string[] = ['Acme/App', 'acme/api']): Fixture {
  const db = openDatabase(dir);
  const projects = openProjectStore(db);
  const tasks = openTaskStore(db);
  const created = projects.create('alpha', [...repos]);
  if (!created.ok) throw new Error(created.reason);
  return { db, projects, tasks, projectId: created.id };
}

function createProject(projects: ProjectStore, name: string, repos: readonly string[]): number {
  const created = projects.create(name, [...repos]);
  if (!created.ok) throw new Error(created.reason);
  return created.id;
}

function makeIssue(repo: string, number: number, overrides: Partial<IssueData> = {}): IssueData {
  return {
    repo,
    number,
    title: `issue ${number}`,
    body: '',
    url: `https://github.com/${repo}/issues/${number}`,
    state: 'OPEN',
    labels: [],
    assignees: [],
    blockedBy: [],
    blocking: [],
    depSource: 'github',
    ...overrides,
  };
}

function okFetch(
  repo: string,
  issues: IssueData[],
  overrides: Partial<RepoImportFetch> = {},
): RepoImportFetch {
  return {
    repo,
    issues,
    prs: [],
    prsOk: true,
    errors: [],
    fatal: null,
    ...overrides,
  };
}

function countTableRows(db: Db, table: 'tasks' | 'task_github_links'): number {
  const row = db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).get();
  return row?.n ?? -1;
}

function makeGraphqlIssueNode(repo: string, number: number, state: 'OPEN' | 'CLOSED'): Record<string, unknown> {
  return {
    number,
    title: `issue ${number}`,
    body: '',
    url: `https://github.com/${repo}/issues/${number}`,
    state,
    labels: { nodes: [] },
    assignees: { nodes: [] },
    blockedBy: { nodes: [] },
    blocking: { nodes: [] },
  };
}

function makeRestIssueItem(
  repo: string,
  number: number,
  state: 'open' | 'closed',
  isPr: boolean,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    number,
    title: `issue ${number}`,
    body: '',
    html_url: `https://github.com/${repo}/issues/${number}`,
    state,
    labels: [],
    assignees: [],
  };
  if (isPr) base['pull_request'] = {};
  return base;
}

// ADR-0064
describe('Issue インポート: DB 一括保存（受け入れ）', () => {
  it('AC-3: 重複スキップ（別プロジェクト・大小文字無視）・完了済み再作成・同一バッチ重複・冪等性', () => {
    const { db, projects, tasks, projectId } = openFixture(['Acme/App']);
    const otherProjectId = createProject(projects, 'beta', ['other/repo']);

    // P1 の未完了タスク: Acme/App#1
    const existingP1 = tasks.create(projectId, 'existing p1');
    expect(tasks.linkIssue(projectId, existingP1, { repo: 'Acme/App', number: 1 })).toEqual({
      ok: true,
    });

    // P2 の未完了タスク: Acme/App#2
    const existingP2 = tasks.create(otherProjectId, 'existing p2');
    const directLink = db.prepare<[number, string, string, number]>(
      'INSERT INTO task_github_links (task_id, kind, repo, number) VALUES (?, ?, ?, ?)',
    );
    directLink.run(existingP2, 'issue', 'Acme/App', 2);

    // P1 の完了済みタスク: Acme/App#3
    const doneP1 = tasks.create(projectId, 'done p1');
    expect(tasks.linkIssue(projectId, doneP1, { repo: 'Acme/App', number: 3 })).toEqual({
      ok: true,
    });
    tasks.complete(projectId, doneP1);

    const items: ImportTaskItem[] = [
      {
        title: 'dup p1',
        issue: { repo: 'acme/app', number: 1 },
        stage: 'ready',
        lastComputedStage: 'ready',
      },
      {
        title: 'dup p2',
        issue: { repo: 'ACME/APP', number: 2 },
        stage: 'ready',
        lastComputedStage: 'ready',
      },
      {
        title: 'reimport done',
        issue: { repo: 'Acme/App', number: 3 },
        stage: 'ready',
        lastComputedStage: 'ready',
      },
      {
        title: 'new issue 4',
        issue: { repo: 'Acme/App', number: 4 },
        stage: 'waiting',
        lastComputedStage: 'waiting',
      },
      {
        title: 'batch dup 4',
        issue: { repo: 'acme/app', number: 4 },
        stage: 'inProgress',
        lastComputedStage: 'inProgress',
      },
    ];

    const first = tasks.importIssues(projectId, items);
    expect(first.createdIds).toHaveLength(2);
    expect(first.skippedCount).toBe(3);

    const openP1 = tasks.list(projectId);
    const created3 = openP1.find((t) => t.issue?.number === 3);
    const created4 = openP1.find((t) => t.issue?.number === 4);
    expect(created3).toBeDefined();
    expect(created4).toEqual({
      id: first.createdIds[1],
      title: 'new issue 4',
      stage: 'waiting',
      lastComputedStage: 'waiting',
      memo: '',
      issue: { repo: 'Acme/App', number: 4 },
      pr: null,
      urls: [],
    });

    const taskCountBefore = countTableRows(db, 'tasks');
    const linkCountBefore = countTableRows(db, 'task_github_links');

    const second = tasks.importIssues(projectId, items);
    expect(second.createdIds).toEqual([]);
    expect(second.skippedCount).toBe(5);
    expect(countTableRows(db, 'tasks')).toBe(taskCountBefore);
    expect(countTableRows(db, 'task_github_links')).toBe(linkCountBefore);

    db.close();
  });

  it('AC-4: バッチ途中で DB 例外が発生したら全体をロールバックし半端な行を残さない', () => {
    const { db, tasks, projectId } = openFixture(['Acme/App']);
    db.exec(
      "CREATE TEMP TRIGGER fail_second_import BEFORE INSERT ON tasks WHEN NEW.title = '__FAIL__' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
    );

    const items: ImportTaskItem[] = [
      {
        title: 'ok',
        issue: { repo: 'Acme/App', number: 1 },
        stage: 'ready',
        lastComputedStage: 'ready',
      },
      {
        title: '__FAIL__',
        issue: { repo: 'Acme/App', number: 2 },
        stage: 'ready',
        lastComputedStage: 'ready',
      },
    ];

    expect((): void => {
      tasks.importIssues(projectId, items);
    }).toThrow();

    expect(countTableRows(db, 'tasks')).toBe(0);
    expect(countTableRows(db, 'task_github_links')).toBe(0);

    db.close();
  });
});

// ADR-0064
describe('Issue インポート: 取得・ステージ計算・エラー処理（受け入れ）', () => {
  it('AC-5: mode=all で 105 件を正規化・表記揃えで取り込み、mode=assigned で大小文字無視の絞り込みを行う', async () => {
    const { db, tasks, projectId } = openFixture(['Acme/App']);

    const manyIssues: IssueData[] = Array.from({ length: 105 }, (_v, idx): IssueData => {
      const n = idx + 1;
      if (n === 1) return makeIssue('acme/app', n, { title: '  前後空白  ' });
      if (n === 2) return makeIssue('acme/app', n, { title: 'x'.repeat(205) });
      if (n === 3) return makeIssue('acme/app', n, { title: '   ' });
      return makeIssue('acme/app', n, { title: `Issue ${n}` });
    });

    const sourceAll: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: true; login: string }> =>
        Promise.resolve({ ok: true, login: 'Alice' }),
      fetchRepo: (repo: string): Promise<RepoImportFetch> =>
        Promise.resolve(okFetch(repo, manyIssues)),
    };

    const allOutcome = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App'],
      mode: 'all',
      repos: ['acme/app'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: sourceAll,
    });

    expect(allOutcome.result).toEqual({
      ok: true,
      createdCount: 105,
      skippedCount: 0,
      errors: [],
    });
    expect(allOutcome.createdIds).toHaveLength(105);

    const savedAll = tasks.list(projectId);
    expect(savedAll.find((t) => t.issue?.number === 1)?.title).toBe('前後空白');
    expect(savedAll.find((t) => t.issue?.number === 2)?.title).toBe('x'.repeat(200));
    expect(savedAll.find((t) => t.issue?.number === 3)?.title).toBe('Acme/App#3');
    expect(savedAll.every((t) => t.issue?.repo === 'Acme/App')).toBe(true);

    // mode = 'assigned' は別プロジェクトで検証
    const project2 = createProject(openProjectStore(db), 'assigned-proj', ['Acme/Api']);
    const receivedAssignees: Array<string | null> = [];
    const mixedIssues: IssueData[] = [
      makeIssue('acme/api', 1, { assignees: ['alice'] }),
      makeIssue('acme/api', 2, { assignees: ['bob', 'ALICE'] }),
      makeIssue('acme/api', 3, { assignees: ['bob'] }),
      makeIssue('acme/api', 4, { assignees: [] }),
    ];

    const sourceAssigned: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: true; login: string }> =>
        Promise.resolve({ ok: true, login: 'Alice' }),
      fetchRepo: (repo: string, assignee: string | null): Promise<RepoImportFetch> => {
        receivedAssignees.push(assignee);
        return Promise.resolve(okFetch(repo, mixedIssues));
      },
    };

    const assignedOutcome = await importProjectIssues({
      projectId: project2,
      projectRepos: ['Acme/Api'],
      mode: 'assigned',
      repos: ['acme/api'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: sourceAssigned,
    });

    expect(receivedAssignees).toEqual(['Alice']);
    expect(assignedOutcome.result).toEqual({
      ok: true,
      createdCount: 2,
      skippedCount: 0,
      errors: [],
    });
    const assignedNumbers = tasks
      .list(project2)
      .map((t) => t.issue?.number)
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(assignedNumbers).toEqual([1, 2]);

    db.close();
  });

  it('AC-6: source 省略の実 gh 経路でページネーション全件取得し closed Issue と PR を除外する', async () => {
    const { db, tasks, projectId } = openFixture(['acme/app']);

    const page1Nodes = Array.from({ length: 100 }, (_v, idx) =>
      makeGraphqlIssueNode('acme/app', idx + 1, 'OPEN'),
    );
    const page2Nodes = [
      ...Array.from({ length: 5 }, (_v, idx) =>
        makeGraphqlIssueNode('acme/app', idx + 101, 'OPEN'),
      ),
      makeGraphqlIssueNode('acme/app', 999, 'CLOSED'),
    ];
    const restPage1 = Array.from({ length: 100 }, (_v, idx) =>
      makeRestIssueItem('acme/app', idx + 1, 'open', false),
    );
    const restPage2 = [
      ...Array.from({ length: 5 }, (_v, idx) =>
        makeRestIssueItem('acme/app', idx + 101, 'open', false),
      ),
      makeRestIssueItem('acme/app', 999, 'closed', false),
      makeRestIssueItem('acme/app', 888, 'open', true),
    ];

    let usedPagination = false;
    vi.mocked(runGh).mockImplementation((args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr' && args[1] === 'list') {
        return Promise.resolve({ ok: true, stdout: '[]' });
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        const joined = args.join(' ');
        const isPage2 = joined.includes('cursor-page-2');
        if (isPage2) usedPagination = true;
        const payload = {
          data: {
            repository: {
              issues: {
                pageInfo: {
                  hasNextPage: !isPage2,
                  endCursor: isPage2 ? null : 'cursor-page-2',
                },
                nodes: isPage2 ? page2Nodes : page1Nodes,
              },
            },
          },
        };
        return Promise.resolve({ ok: true, stdout: JSON.stringify(payload) });
      }
      if (args[0] === 'api' && args.some((a) => a.includes('/issues'))) {
        if (args.includes('--paginate')) usedPagination = true;
        const hasSlurp = args.includes('--slurp');
        const payload = hasSlurp ? [restPage1, restPage2] : [...restPage1, ...restPage2];
        return Promise.resolve({ ok: true, stdout: JSON.stringify(payload) });
      }
      return Promise.resolve({
        ok: false,
        error: { kind: 'other', message: `unexpected gh call: ${args.join(' ')}` },
      });
    });

    const outcome = await importProjectIssues({
      projectId,
      projectRepos: ['acme/app'],
      mode: 'all',
      repos: ['acme/app'],
      inProgressLabel: 'doing',
      taskStore: tasks,
    });

    expect(usedPagination).toBe(true);
    expect(outcome.result).toEqual({
      ok: true,
      createdCount: 105,
      skippedCount: 0,
      errors: [],
    });

    const numbers = tasks
      .list(projectId)
      .map((t) => t.issue?.number)
      .sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(numbers).toHaveLength(105);
    expect(numbers).not.toContain(999);
    expect(numbers).not.toContain(888);
    expect(numbers[0]).toBe(1);
    expect(numbers[104]).toBe(105);

    db.close();
  });

  it('AC-7: 各ステージと本文 Blocked by 代用、および PR 一覧取得失敗時のフォールバックを計算して保存する', async () => {
    const { db, tasks, projectId } = openFixture(['acme/app', 'acme/api']);

    const appIssues: IssueData[] = [
      makeIssue('acme/app', 1, {
        depSource: 'github',
        blockedBy: [{ repo: 'acme/app', number: 2, title: 'open blocker', state: 'OPEN' }],
      }),
      makeIssue('acme/app', 2),
      makeIssue('acme/app', 3, { assignees: ['bob'] }),
      makeIssue('acme/app', 4, { labels: ['doing'] }),
      makeIssue('acme/app', 5),
      makeIssue('acme/app', 6, {
        depSource: 'body',
        body: 'Blocked by #2',
        blockedBy: [{ repo: 'acme/app', number: 2, title: null, state: null }],
      }),
    ];
    const appPrs: PrData[] = [
      {
        repo: 'acme/app',
        number: 50,
        title: 'pr for 5',
        url: 'https://github.com/acme/app/pull/50',
        closingIssues: [{ repo: 'acme/app', number: 5 }],
        ci: 'SUCCESS',
        review: 'APPROVED',
        mergeable: 'MERGEABLE',
      },
    ];
    const apiIssues: IssueData[] = [makeIssue('acme/api', 10, { labels: ['doing'] })];

    const source: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: true; login: string }> =>
        Promise.resolve({ ok: true, login: 'alice' }),
      fetchRepo: (repo: string): Promise<RepoImportFetch> => {
        if (repo === 'acme/app') {
          return Promise.resolve(okFetch(repo, appIssues, { prs: appPrs, prsOk: true }));
        }
        return Promise.resolve(
          okFetch(repo, apiIssues, {
            prs: [],
            prsOk: false,
            errors: [{ repo, message: 'PR を取得できません' }],
          }),
        );
      },
    };

    const outcome = await importProjectIssues({
      projectId,
      projectRepos: ['acme/app', 'acme/api'],
      mode: 'all',
      repos: ['acme/app', 'acme/api'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source,
    });

    expect(outcome.result.ok).toBe(true);
    const byKey = new Map(
      tasks.list(projectId).map((t) => [`${t.issue?.repo}#${t.issue?.number}`, t]),
    );

    expect(byKey.get('acme/app#1')?.stage).toBe('waiting');
    expect(byKey.get('acme/app#1')?.lastComputedStage).toBe('waiting');
    expect(byKey.get('acme/app#2')?.stage).toBe('ready');
    expect(byKey.get('acme/app#2')?.lastComputedStage).toBe('ready');
    expect(byKey.get('acme/app#3')?.stage).toBe('ready');
    expect(byKey.get('acme/app#3')?.lastComputedStage).toBe('ready');
    expect(byKey.get('acme/app#4')?.stage).toBe('inProgress');
    expect(byKey.get('acme/app#4')?.lastComputedStage).toBe('inProgress');
    expect(byKey.get('acme/app#5')?.stage).toBe('mergeWait');
    expect(byKey.get('acme/app#5')?.lastComputedStage).toBe('mergeWait');
    expect(byKey.get('acme/app#6')?.stage).toBe('waiting');
    expect(byKey.get('acme/app#6')?.lastComputedStage).toBe('waiting');
    expect(byKey.get('acme/api#10')?.stage).toBe('ready');
    expect(byKey.get('acme/api#10')?.lastComputedStage).toBeNull();

    db.close();
  });

  it('AC-8: 部分成功・致命的エラー・認証ユーザー取得失敗・不正リポジトリ拒否を正しく扱う', async () => {
    const { db, tasks, projectId } = openFixture(['acme/app', 'acme/api']);

    // (a) 部分成功
    const partialSource: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: true; login: string }> =>
        Promise.resolve({ ok: true, login: 'alice' }),
      fetchRepo: (repo: string): Promise<RepoImportFetch> => {
        if (repo === 'acme/app') {
          return Promise.resolve(okFetch(repo, [makeIssue(repo, 1), makeIssue(repo, 2)]));
        }
        return Promise.resolve({
          repo,
          issues: null,
          prs: [],
          prsOk: false,
          errors: [{ repo, message: '取得失敗' }],
          fatal: null,
        });
      },
    };
    const partial = await importProjectIssues({
      projectId,
      projectRepos: ['acme/app', 'acme/api'],
      mode: 'all',
      repos: ['acme/app', 'acme/api'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: partialSource,
    });
    expect(partial.result).toEqual({
      ok: true,
      createdCount: 2,
      skippedCount: 0,
      errors: [{ repo: 'acme/api', message: '取得失敗' }],
    });
    expect(partial.createdIds).toHaveLength(2);
    expect(tasks.list(projectId)).toHaveLength(2);

    // (b) 1 リポジトリ目成功、2 リポジトリ目が致命的エラー（not-authenticated）
    const p2 = createProject(openProjectStore(db), 'fatal-auth', ['org/a', 'org/b']);
    const fatalAuthSource: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: true; login: string }> =>
        Promise.resolve({ ok: true, login: 'alice' }),
      fetchRepo: (repo: string): Promise<RepoImportFetch> => {
        if (repo === 'org/a') return Promise.resolve(okFetch(repo, [makeIssue(repo, 1)]));
        return Promise.resolve({
          repo,
          issues: null,
          prs: [],
          prsOk: false,
          errors: [],
          fatal: { kind: 'not-authenticated', message: '未認証' },
        });
      },
    };
    const fatalAuth = await importProjectIssues({
      projectId: p2,
      projectRepos: ['org/a', 'org/b'],
      mode: 'all',
      repos: ['org/a', 'org/b'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: fatalAuthSource,
    });
    expect(fatalAuth.result).toEqual({ ok: false, reason: '未認証' });
    expect(fatalAuth.createdIds).toEqual([]);
    expect(tasks.list(p2)).toHaveLength(0);

    // (c) mode=all で not-installed
    const fatalNotInstalledSource: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: true; login: string }> =>
        Promise.resolve({ ok: true, login: 'alice' }),
      fetchRepo: (repo: string): Promise<RepoImportFetch> =>
        Promise.resolve({
          repo,
          issues: null,
          prs: [],
          prsOk: false,
          errors: [],
          fatal: { kind: 'not-installed', message: 'gh なし' },
        }),
    };
    const fatalAll = await importProjectIssues({
      projectId: p2,
      projectRepos: ['org/a', 'org/b'],
      mode: 'all',
      repos: ['org/a'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: fatalNotInstalledSource,
    });
    expect(fatalAll.result).toEqual({ ok: false, reason: 'gh なし' });
    expect(fatalAll.createdIds).toEqual([]);
    expect(tasks.list(p2)).toHaveLength(0);

    // (d) mode=assigned で viewer 取得失敗
    const viewerFailSource: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: false; error: { kind: 'not-installed'; message: string } }> =>
        Promise.resolve({ ok: false, error: { kind: 'not-installed', message: 'gh なし' } }),
      fetchRepo: (repo: string): Promise<RepoImportFetch> =>
        Promise.resolve(okFetch(repo, [makeIssue(repo, 1)])),
    };
    const viewerFail = await importProjectIssues({
      projectId: p2,
      projectRepos: ['org/a', 'org/b'],
      mode: 'assigned',
      repos: ['org/a'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: viewerFailSource,
    });
    expect(viewerFail.result).toEqual({ ok: false, reason: 'gh なし' });
    expect(viewerFail.createdIds).toEqual([]);
    expect(tasks.list(p2)).toHaveLength(0);

    // (e) 空リポジトリ / 未登録リポジトリ
    const emptyRepos = await importProjectIssues({
      projectId: p2,
      projectRepos: ['org/a', 'org/b'],
      mode: 'all',
      repos: [],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: partialSource,
    });
    expect(emptyRepos.result.ok).toBe(false);
    expect(emptyRepos.createdIds).toEqual([]);
    expect(tasks.list(p2)).toHaveLength(0);

    const unknownRepos = await importProjectIssues({
      projectId: p2,
      projectRepos: ['org/a', 'org/b'],
      mode: 'all',
      repos: ['other/repo'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source: partialSource,
    });
    expect(unknownRepos.result.ok).toBe(false);
    expect(unknownRepos.createdIds).toEqual([]);
    expect(tasks.list(p2)).toHaveLength(0);

    db.close();
  });

  it('AC-9: 新規作成したタスクの ID だけを createdIds で返し、抑止キーに変換できる', async () => {
    const { db, tasks, projectId } = openFixture(['acme/app']);
    const existingId = tasks.create(projectId, 'already exists');
    expect(tasks.linkIssue(projectId, existingId, { repo: 'acme/app', number: 1 })).toEqual({
      ok: true,
    });

    const source: IssueImportSource = {
      fetchViewerLogin: (): Promise<{ ok: true; login: string }> =>
        Promise.resolve({ ok: true, login: 'alice' }),
      fetchRepo: (repo: string): Promise<RepoImportFetch> =>
        Promise.resolve(okFetch(repo, [makeIssue(repo, 1), makeIssue(repo, 2), makeIssue(repo, 3)])),
    };

    const outcome = await importProjectIssues({
      projectId,
      projectRepos: ['acme/app'],
      mode: 'all',
      repos: ['acme/app'],
      inProgressLabel: 'doing',
      taskStore: tasks,
      source,
    });

    expect(outcome.result).toEqual({
      ok: true,
      createdCount: 2,
      skippedCount: 1,
      errors: [],
    });
    expect(outcome.createdIds).toHaveLength(2);
    const suppressed = readyKeysToSuppress({ kind: 'import', ids: outcome.createdIds });
    expect(suppressed).toEqual(outcome.createdIds.map((id) => `task:${id}`));
    expect(suppressed).not.toContain(`task:${existingId}`);

    db.close();
  });
});
