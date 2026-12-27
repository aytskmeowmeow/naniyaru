import { describe, expect, it } from 'vitest';
import {
  extractGraphqlError,
  parseIssueView,
  parseOpenIssuesPage,
  parsePrView,
  parseViewerLogin,
} from './ghParse';

describe('parseIssueView', () => {
  it('title / state / url を返す', () => {
    expect(
      parseIssueView({
        number: 1,
        title: 't',
        state: 'CLOSED',
        url: 'https://github.com/me/app/issues/1',
      }),
    ).toEqual({ title: 't', state: 'CLOSED', url: 'https://github.com/me/app/issues/1' });
  });

  it('url が無ければ空文字', () => {
    expect(parseIssueView({ title: 't', state: 'OPEN' })).toEqual({
      title: 't',
      state: 'OPEN',
      url: '',
    });
  });

  it('state が不正・オブジェクトでなければ null', () => {
    expect(parseIssueView({ title: 't', state: 'WAT' })).toBeNull();
    expect(parseIssueView(null)).toBeNull();
    expect(parseIssueView([])).toBeNull();
  });
});

describe('parsePrView', () => {
  const ok = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  const base = {
    number: 5,
    title: 'pr',
    url: 'https://github.com/me/app/pull/5',
    state: 'OPEN',
    statusCheckRollup: ok,
    reviewDecision: 'APPROVED',
    mergeable: 'MERGEABLE',
  };

  it('open の PR は CI・レビュー・コンフリクトからマージ可能を判定する', () => {
    expect(parsePrView(base, 'me/app')).toEqual({
      repo: 'me/app',
      number: 5,
      title: 'pr',
      url: 'https://github.com/me/app/pull/5',
      ci: 'SUCCESS',
      review: 'APPROVED',
      mergeable: 'MERGEABLE',
      ready: true,
      state: 'OPEN',
    });
  });

  it('merged / closed の PR はマージ可能にしない', () => {
    expect(parsePrView({ ...base, state: 'MERGED' }, 'me/app')?.state).toBe('MERGED');
    expect(parsePrView({ ...base, state: 'MERGED' }, 'me/app')?.ready).toBe(false);
    expect(parsePrView({ ...base, state: 'CLOSED' }, 'me/app')?.ready).toBe(false);
  });

  it('CI 失敗・変更要求・コンフリクトは ready にならない', () => {
    const failed = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }];
    expect(parsePrView({ ...base, statusCheckRollup: failed }, 'me/app')?.ready).toBe(false);
    expect(parsePrView({ ...base, reviewDecision: 'CHANGES_REQUESTED' }, 'me/app')?.ready).toBe(
      false,
    );
    expect(parsePrView({ ...base, mergeable: 'CONFLICTING' }, 'me/app')?.ready).toBe(false);
  });

  it('項目が欠けていれば既定値になる', () => {
    const v = parsePrView({ number: 1, state: 'OPEN' }, 'me/app');
    expect(v).toMatchObject({ ci: 'NONE', review: 'NONE', mergeable: 'UNKNOWN', title: '' });
  });

  it('state が不正・番号が無い・オブジェクトでなければ null', () => {
    expect(parsePrView({ ...base, state: 'DRAFT' }, 'me/app')).toBeNull();
    expect(parsePrView({ state: 'OPEN' }, 'me/app')).toBeNull();
    expect(parsePrView('x', 'me/app')).toBeNull();
  });
});

describe('parseViewerLogin', () => {
  it('viewer.login を trim して返す', () => {
    expect(parseViewerLogin({ data: { viewer: { login: ' octocat ' } } })).toBe('octocat');
  });

  it('errors あり・空文字・不正な形は null', () => {
    expect(
      parseViewerLogin({ errors: [{ message: 'fail' }], data: { viewer: { login: 'a' } } }),
    ).toBeNull();
    expect(parseViewerLogin({ data: { viewer: { login: '  ' } } })).toBeNull();
    expect(parseViewerLogin({ data: {} })).toBeNull();
    expect(parseViewerLogin(null)).toBeNull();
  });
});

describe('parseOpenIssuesPage', () => {
  it('OPEN のみ抽出し、ページ情報と依存関係を返す', () => {
    const json = {
      data: {
        repository: {
          issues: {
            pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
            nodes: [
              {
                number: 1,
                title: 'open issue',
                body: 'body',
                url: 'https://github.com/acme/app/issues/1',
                state: 'OPEN',
                labels: { nodes: [{ name: 'in-progress' }] },
                assignees: { nodes: [{ login: 'alice' }] },
                blockedBy: {
                  nodes: [
                    {
                      number: 2,
                      title: 'blocker',
                      state: 'OPEN',
                      repository: { nameWithOwner: 'acme/app' },
                    },
                  ],
                },
                blocking: { nodes: [] },
              },
              {
                number: 2,
                title: 'closed issue',
                body: '',
                url: 'https://github.com/acme/app/issues/2',
                state: 'CLOSED',
                labels: { nodes: [] },
                assignees: { nodes: [] },
              },
            ],
          },
        },
      },
    };
    const parsed = parseOpenIssuesPage(json, 'acme/app', 'github');
    expect(parsed).toEqual({
      hasNextPage: true,
      endCursor: 'cursor-1',
      issues: [
        {
          repo: 'acme/app',
          number: 1,
          title: 'open issue',
          body: 'body',
          url: 'https://github.com/acme/app/issues/1',
          state: 'OPEN',
          labels: ['in-progress'],
          assignees: ['alice'],
          blockedBy: [{ repo: 'acme/app', number: 2, title: 'blocker', state: 'OPEN' }],
          blocking: [],
          depSource: 'github',
        },
      ],
    });
  });

  it('depSource=body のとき本文の Blocked by 行をパースする', () => {
    const json = {
      data: {
        repository: {
          issues: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                number: 5,
                title: 'blocked by body',
                body: 'Blocked by #2',
                url: 'https://github.com/acme/app/issues/5',
                state: 'OPEN',
                labels: { nodes: [] },
                assignees: { nodes: [] },
              },
            ],
          },
        },
      },
    };
    const parsed = parseOpenIssuesPage(json, 'acme/app', 'body');
    expect(parsed?.issues[0]?.blockedBy).toEqual([
      { repo: 'acme/app', number: 2, title: null, state: null },
    ]);
    expect(parsed?.issues[0]?.depSource).toBe('body');
  });

  it('errors あり・構造不正は null を返す', () => {
    expect(parseOpenIssuesPage({ errors: [{ message: 'boom' }] }, 'acme/app', 'github')).toBeNull();
    expect(parseOpenIssuesPage({ data: { repository: null } }, 'acme/app', 'github')).toBeNull();
    expect(parseOpenIssuesPage(null, 'acme/app', 'github')).toBeNull();
  });
});

describe('extractGraphqlError', () => {
  it('errors 配列の先頭メッセージを返し、無ければ null を返す', () => {
    expect(extractGraphqlError({ errors: [{ message: 'rate limit exceeded' }] })).toBe(
      'rate limit exceeded',
    );
    expect(extractGraphqlError({ errors: [{}] })).toBe('GraphQL エラーが発生しました。');
    expect(extractGraphqlError({ data: {} })).toBeNull();
    expect(extractGraphqlError(null)).toBeNull();
  });
});
