import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IssueData, PrData } from '../shared/types';
import { openDatabase, openProjectStore, openTaskStore, type Db, type TaskStore } from './db';
import type { GhError, GhResult } from './gh';
import {
  createGhImportSource,
  importProjectIssues,
  type GhRunner,
  type IssueImportSource,
  type RepoImportFetch,
} from './issueImporter';

type ViewerLoginResult = { ok: true; login: string } | { ok: false; error: GhError };

let dir: string;
let db: Db;
let taskStore: TaskStore;
let projectId: number;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-importer-test-'));
  db = openDatabase(dir);
  const projectStore = openProjectStore(db);
  taskStore = openTaskStore(db);
  const created = projectStore.create('alpha', ['Acme/App', 'Acme/Api']);
  if (!created.ok) throw new Error(created.reason);
  projectId = created.id;
});

afterEach((): void => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeIssue(overrides: Partial<IssueData> & { repo: string; number: number }): IssueData {
  return {
    title: `Issue ${overrides.number}`,
    body: '',
    url: `https://github.com/${overrides.repo}/issues/${overrides.number}`,
    state: 'OPEN',
    labels: [],
    assignees: [],
    ...overrides,
  };
}

function makePr(overrides: Partial<PrData> & { repo: string; number: number }): PrData {
  return {
    title: `PR ${overrides.number}`,
    url: `https://github.com/${overrides.repo}/pull/${overrides.number}`,
    closingIssues: [],
    ci: 'SUCCESS',
    review: 'APPROVED',
    mergeable: 'MERGEABLE',
    ...overrides,
  };
}

function graphqlIssuesStdout(
  nodes: readonly Record<string, unknown>[],
  hasNextPage: boolean,
  endCursor: string | null,
): string {
  return JSON.stringify({
    data: {
      repository: {
        issues: {
          pageInfo: { hasNextPage, endCursor },
          nodes,
        },
      },
    },
  });
}

function issueNode(number: number, title: string): Record<string, unknown> {
  return {
    number,
    title,
    body: '',
    url: `https://github.com/acme/app/issues/${number}`,
    state: 'OPEN',
    labels: { nodes: [] },
    assignees: { nodes: [] },
  };
}

describe('importProjectIssues', () => {
  it('未登録・空リポジトリを拒否し、source を呼ばない', async () => {
    let called = false;
    const source: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        called = true;
        return { ok: true, login: 'alice' };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        called = true;
        return { repo, issues: [], prs: [], prsOk: true, errors: [], fatal: null };
      },
    };
    const empty = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App'],
      mode: 'all',
      repos: [],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
    });
    expect(empty.result.ok).toBe(false);
    expect(called).toBe(false);

    const unknown = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App'],
      mode: 'all',
      repos: ['acme/unknown'],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
    });
    expect(unknown.result.ok).toBe(false);
    expect(called).toBe(false);
  });

  it('計算ステージを算出してプロジェクト側表記で保存し、PR 失敗時は backlog/null にする', async () => {
    const source: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        return { ok: true, login: 'alice' };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        if (repo === 'Acme/App') {
          return {
            repo: 'acme/app',
            issues: [
              makeIssue({ repo: 'acme/app', number: 1, title: '  ready issue  ' }),
              makeIssue({ repo: 'acme/app', number: 2, title: '   ', labels: ['in-progress'] }),
              makeIssue({ repo: 'acme/app', number: 3, title: 'has pr' }),
              makeIssue({ repo: 'acme/app', number: 4, title: 'closed ignored', state: 'CLOSED' }),
            ],
            prs: [
              makePr({
                repo: 'acme/app',
                number: 10,
                closingIssues: [{ repo: 'ACME/APP', number: 3 }],
              }),
            ],
            prsOk: true,
            errors: [],
            fatal: null,
          };
        }
        return {
          repo,
          issues: [
            makeIssue({ repo, number: 5, title: 'pr fetch failed', labels: ['in-progress'] }),
          ],
          prs: [],
          prsOk: false,
          errors: [{ repo, message: 'PR を取得できません' }],
          fatal: null,
        };
      },
    };

    const outcome = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App', 'Acme/Api'],
      mode: 'all',
      repos: ['acme/app', 'ACME/API'],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
    });

    expect(outcome.result).toEqual({
      ok: true,
      createdCount: 4,
      skippedCount: 0,
      errors: [{ repo: 'Acme/Api', message: 'PR を取得できません' }],
    });
    expect(outcome.createdIds).toHaveLength(4);
    expect(
      taskStore.list(projectId).map((t) => ({
        title: t.title,
        issue: t.issue,
        stage: t.stage,
        last: t.lastComputedStage,
      })),
    ).toEqual([
      {
        title: 'ready issue',
        issue: { repo: 'Acme/App', number: 1 },
        stage: 'backlog',
        last: 'ready',
      },
      {
        title: 'Acme/App#2',
        issue: { repo: 'Acme/App', number: 2 },
        stage: 'inProgress',
        last: 'inProgress',
      },
      {
        title: 'has pr',
        issue: { repo: 'Acme/App', number: 3 },
        stage: 'mergeWait',
        last: 'mergeWait',
      },
      {
        title: 'pr fetch failed',
        issue: { repo: 'Acme/Api', number: 5 },
        stage: 'backlog',
        last: null,
      },
    ]);
  });

  it('複数リポジトリ横断の closing PR（大文字小文字違い）を mergeWait として計算する', async () => {
    const source: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        return { ok: true, login: 'alice' };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        if (repo === 'Acme/App') {
          return {
            repo,
            issues: [makeIssue({ repo, number: 1, title: 'cross-repo issue' })],
            prs: [],
            prsOk: true,
            errors: [],
            fatal: null,
          };
        }
        return {
          repo,
          issues: [],
          prs: [
            makePr({
              repo: 'acme/api',
              number: 20,
              closingIssues: [{ repo: 'acme/app', number: 1 }],
            }),
          ],
          prsOk: true,
          errors: [],
          fatal: null,
        };
      },
    };

    const outcome = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App', 'Acme/Api'],
      mode: 'all',
      repos: ['Acme/App', 'Acme/Api'],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
    });

    expect(outcome.result).toEqual({ ok: true, createdCount: 1, skippedCount: 0, errors: [] });
    expect(taskStore.list(projectId)[0]?.stage).toBe('mergeWait');
    expect(taskStore.list(projectId)[0]?.lastComputedStage).toBe('mergeWait');
  });

  it('mode=assigned は未絞り込みの source でも認証ユーザー（大小文字無視）で絞り込む', async () => {
    const source: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        return { ok: true, login: 'Alice' };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        return {
          repo,
          issues: [
            makeIssue({ repo, number: 1, title: 'assigned issue', assignees: ['alice'] }),
            makeIssue({ repo, number: 2, title: 'others issue', assignees: ['bob'] }),
          ],
          prs: [],
          prsOk: true,
          errors: [],
          fatal: null,
        };
      },
    };

    const outcome = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App'],
      mode: 'assigned',
      repos: ['Acme/App'],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
    });

    expect(outcome.result).toEqual({ ok: true, createdCount: 1, skippedCount: 0, errors: [] });
    expect(taskStore.list(projectId).map((t) => t.issue?.number)).toEqual([1]);
    expect(taskStore.list(projectId)[0]?.stage).toBe('backlog');
  });

  it('致命的エラー・viewer 取得失敗時はタスクを作成せず全体失敗を返す', async () => {
    const viewerFailSource: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        return { ok: false, error: { kind: 'not-authenticated', message: '未認証' } };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        return {
          repo,
          issues: [makeIssue({ repo, number: 1 })],
          prs: [],
          prsOk: true,
          errors: [],
          fatal: null,
        };
      },
    };
    const res1 = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App'],
      mode: 'assigned',
      repos: ['Acme/App'],
      inProgressLabel: 'in-progress',
      taskStore,
      source: viewerFailSource,
    });
    expect(res1).toEqual({ result: { ok: false, reason: '未認証' }, createdIds: [] });
    expect(taskStore.list(projectId)).toHaveLength(0);

    const partialFatalSource: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        return { ok: true, login: 'alice' };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        if (repo === 'Acme/App') {
          return {
            repo,
            issues: [makeIssue({ repo, number: 1 })],
            prs: [],
            prsOk: true,
            errors: [],
            fatal: null,
          };
        }
        return {
          repo,
          issues: null,
          prs: [],
          prsOk: false,
          errors: [],
          fatal: { kind: 'not-installed', message: 'gh 未インストール' },
        };
      },
    };
    const res2 = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App', 'Acme/Api'],
      mode: 'all',
      repos: ['Acme/App', 'Acme/Api'],
      inProgressLabel: 'in-progress',
      taskStore,
      source: partialFatalSource,
    });
    expect(res2).toEqual({ result: { ok: false, reason: 'gh 未インストール' }, createdIds: [] });
    expect(taskStore.list(projectId)).toHaveLength(0);
  });

  it('保存直前にプロジェクト削除を検知したら作成せずエラーを返し、外されたリポジトリはスキップする', async () => {
    const source: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        return { ok: true, login: 'alice' };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        return {
          repo,
          issues: [makeIssue({ repo, number: repo === 'Acme/App' ? 1 : 2 })],
          prs: [],
          prsOk: true,
          errors: [],
          fatal: null,
        };
      },
    };

    const deleted = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App', 'Acme/Api'],
      mode: 'all',
      repos: ['Acme/App', 'Acme/Api'],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
      getCurrentProjectRepos: (): readonly string[] | null => null,
    });
    expect(deleted).toEqual({
      result: { ok: false, reason: 'プロジェクトが見つかりません' },
      createdIds: [],
    });
    expect(taskStore.list(projectId)).toHaveLength(0);

    const notifiedIds: number[] = [];
    const removed = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App', 'Acme/Api'],
      mode: 'all',
      repos: ['Acme/App', 'Acme/Api'],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
      getCurrentProjectRepos: (): readonly string[] | null => ['Acme/App'],
      onCreated: (ids: readonly number[]): void => {
        notifiedIds.push(...ids);
      },
    });
    expect(removed.result).toEqual({
      ok: true,
      createdCount: 1,
      skippedCount: 0,
      errors: [
        { repo: 'Acme/Api', message: 'インポート中にプロジェクトから外されたためスキップしました' },
      ],
    });
    expect(notifiedIds).toEqual(removed.createdIds);
    expect(taskStore.list(projectId).map((t) => t.issue)).toEqual([
      { repo: 'Acme/App', number: 1 },
    ]);
  });

  it('Issue 取得に失敗したリポジトリが実行中に外されてもエラーを重複させない', async () => {
    const source: IssueImportSource = {
      async fetchViewerLogin(): Promise<ViewerLoginResult> {
        return { ok: true, login: 'alice' };
      },
      async fetchRepo(repo: string): Promise<RepoImportFetch> {
        if (repo === 'Acme/Api') {
          return {
            repo,
            issues: null,
            prs: [],
            prsOk: false,
            errors: [{ repo, message: 'Issue を取得できません' }],
            fatal: null,
          };
        }
        return {
          repo,
          issues: [makeIssue({ repo, number: 1 })],
          prs: [],
          prsOk: true,
          errors: [],
          fatal: null,
        };
      },
    };

    const outcome = await importProjectIssues({
      projectId,
      projectRepos: ['Acme/App', 'Acme/Api'],
      mode: 'all',
      repos: ['Acme/App', 'Acme/Api'],
      inProgressLabel: 'in-progress',
      taskStore,
      source,
      getCurrentProjectRepos: (): readonly string[] | null => ['Acme/App'],
    });

    expect(outcome.result).toEqual({
      ok: true,
      createdCount: 1,
      skippedCount: 0,
      errors: [{ repo: 'Acme/Api', message: 'Issue を取得できません' }],
    });
  });
});

describe('createGhImportSource', () => {
  it('ページネーションで全ページを取得し、カーソルを引き継ぐ', async () => {
    const cursors: Array<string | null> = [];
    const pagedGh: GhRunner = async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr') return { ok: true, stdout: '[]' };
      const cursorArg = args.find((a) => a.startsWith('cursor=')) ?? null;
      cursors.push(cursorArg);
      if (cursorArg === null) {
        return { ok: true, stdout: graphqlIssuesStdout([issueNode(1, 'page1')], true, 'cur-1') };
      }
      return { ok: true, stdout: graphqlIssuesStdout([issueNode(2, 'page2')], false, null) };
    };
    const res = await createGhImportSource(pagedGh).fetchRepo('Acme/App', null);
    expect(cursors).toEqual([null, 'cursor=cur-1']);
    expect(res.issues?.map((i) => i.number)).toEqual([1, 2]);
  });

  // ADR-0072
  it('クエリに依存関係の項目を含めない', async () => {
    const queries: string[] = [];
    const gh: GhRunner = async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr') return { ok: true, stdout: '[]' };
      queries.push(args.find((a) => a.startsWith('query=')) ?? '');
      return { ok: true, stdout: graphqlIssuesStdout([], false, null) };
    };
    await createGhImportSource(gh).fetchRepo('Acme/App', 'alice');
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toContain('blockedBy');
    expect(queries[0]).not.toContain('blocking');
  });

  it('カーソル欠落・重複時はエラー終了する', async () => {
    let missingCalls = 0;
    const missingCursorGh: GhRunner = async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr') return { ok: true, stdout: '[]' };
      missingCalls += 1;
      return { ok: true, stdout: graphqlIssuesStdout([issueNode(1, 'one')], true, null) };
    };
    const res1 = await createGhImportSource(missingCursorGh).fetchRepo('Acme/App', null);
    expect(missingCalls).toBe(1);
    expect(res1.issues).toBeNull();
    expect(res1.errors[0]?.message).toContain('カーソル');

    let dupCalls = 0;
    const dupCursorGh: GhRunner = async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr') return { ok: true, stdout: '[]' };
      dupCalls += 1;
      return { ok: true, stdout: graphqlIssuesStdout([issueNode(dupCalls, 'x')], true, 'same') };
    };
    const res2 = await createGhImportSource(dupCursorGh).fetchRepo('Acme/App', null);
    expect(dupCalls).toBe(2);
    expect(res2.issues).toBeNull();
    expect(res2.errors[0]?.message).toContain('カーソル');
  });

  it('ネットワークエラーも GraphQL errors も 1 回で終わり、原因メッセージを保持する', async () => {
    let netCalls = 0;
    const netGh: GhRunner = async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr') return { ok: true, stdout: '[]' };
      netCalls += 1;
      return { ok: false, error: { kind: 'network', message: 'timeout' } };
    };
    const res1 = await createGhImportSource(netGh).fetchRepo('Acme/App', null);
    expect(netCalls).toBe(1);
    expect(res1.issues).toBeNull();
    expect(res1.errors[0]?.message).toContain('timeout');

    let gqlCalls = 0;
    const gqlFailGh: GhRunner = async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr') return { ok: true, stdout: '[]' };
      gqlCalls += 1;
      return {
        ok: true,
        stdout: JSON.stringify({ errors: [{ message: 'API rate limit exceeded' }] }),
      };
    };
    const res2 = await createGhImportSource(gqlFailGh).fetchRepo('Acme/App', null);
    expect(gqlCalls).toBe(1);
    expect(res2.issues).toBeNull();
    expect(res2.errors[0]?.message).toContain('API rate limit exceeded');
  });

  it('prRes の致命的エラーを fatal として返す', async () => {
    const gh: GhRunner = async (args: readonly string[]): Promise<GhResult> => {
      if (args[0] === 'pr') {
        return { ok: false, error: { kind: 'not-authenticated', message: '未認証です' } };
      }
      return { ok: true, stdout: graphqlIssuesStdout([issueNode(1, 'one')], false, null) };
    };
    const res = await createGhImportSource(gh).fetchRepo('Acme/App', null);
    expect(res.fatal).toEqual({ kind: 'not-authenticated', message: '未認証です' });
    expect(res.issues).toBeNull();
  });

  it('fetchViewerLogin の GraphQL errors と異常応答をエラーとして返す', async () => {
    const gqlErr = await createGhImportSource(async (): Promise<GhResult> => ({
      ok: true,
      stdout: JSON.stringify({ errors: [{ message: 'viewer forbidden' }] }),
    })).fetchViewerLogin();
    expect(gqlErr).toEqual({ ok: false, error: { kind: 'other', message: 'viewer forbidden' } });

    const invalid = await createGhImportSource(async (): Promise<GhResult> => ({
      ok: true,
      stdout: JSON.stringify({ data: {} }),
    })).fetchViewerLogin();
    expect(invalid.ok).toBe(false);
  });
});
