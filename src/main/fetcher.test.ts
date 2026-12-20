import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LookupTask } from '../shared/task';
import { fetchAll } from './fetcher';
import { runGh, type GhResult } from './gh';

vi.mock('./gh', () => ({ runGh: vi.fn() }));

const REPO = 'me/app';

/** gh の呼び出しを、引数の先頭（issue list / pr list / issue view / pr view / api graphql）で分ける */
type Responders = Partial<
  Record<'issue list' | 'pr list' | 'issue view' | 'pr view' | 'api graphql', GhResult>
>;

function ok(json: unknown): GhResult {
  return { ok: true, stdout: JSON.stringify(json) };
}

function fail(message: string, kind: 'other' | 'not-authenticated' = 'other'): GhResult {
  return { ok: false, error: { kind, message } };
}

const DEPS_OK = ok({
  data: { repository: { issues: { pageInfo: { hasNextPage: false }, nodes: [] } } },
});

function rawIssue(number: number, body = ''): Record<string, unknown> {
  return {
    number,
    title: `issue ${number}`,
    body,
    state: 'OPEN',
    url: `https://github.com/${REPO}/issues/${number}`,
    labels: [],
    assignees: [],
  };
}

/** 全部成功する gh を仕込む。responders で一部だけ差し替える */
function setupGh(responders: Responders = {}): void {
  const defaults: Required<Responders> = {
    'issue list': ok([]),
    'pr list': ok([]),
    'issue view': ok({ number: 1, title: 'linked', state: 'OPEN', url: 'https://example.com/1' }),
    'pr view': ok({ number: 1, title: 'pr', state: 'OPEN', url: 'https://example.com/pr/1' }),
    'api graphql': DEPS_OK,
  };
  const table = { ...defaults, ...responders };
  vi.mocked(runGh).mockImplementation((args: readonly string[]): Promise<GhResult> => {
    const head = `${args[0]} ${args[1]}`;
    for (const [name, res] of Object.entries(table)) {
      if (name === head) return Promise.resolve(res);
    }
    return Promise.resolve(fail(`unexpected gh call: ${head}`));
  });
}

function issueTask(id: number, number: number): LookupTask {
  return { id, issue: { repo: REPO, number }, pr: null };
}

function prTask(id: number, number: number): LookupTask {
  return { id, issue: null, pr: { repo: REPO, number } };
}

function viewCalls(): number {
  return vi.mocked(runGh).mock.calls.filter(([args]) => args[1] === 'view' && args[0] === 'issue')
    .length;
}

beforeEach(() => {
  vi.mocked(runGh).mockReset();
});

// ADR-0046
describe('fetchAll の「取得の失敗」（fetchFailed）', () => {
  it('全部成功なら fetchFailed は偽でエラーも空', async () => {
    setupGh();
    const res = await fetchAll([REPO], []);
    expect(res.fetchFailed).toBe(false);
    expect(res.errors).toEqual([]);
    expect(res.fatal).toBeNull();
  });

  it('issue list の失敗は fetchFailed が真で、エラー欄に出る', async () => {
    setupGh({ 'issue list': fail('boom') });
    const res = await fetchAll([REPO], []);
    expect(res.fetchFailed).toBe(true);
    expect(res.errors).toEqual([{ repo: REPO, message: 'Issue を取得できません: boom' }]);
  });

  it('Issue 一覧の解釈の失敗は fetchFailed が真で、エラー欄に出る', async () => {
    setupGh({ 'issue list': ok({ not: 'an array' }) });
    const res = await fetchAll([REPO], []);
    expect(res.fetchFailed).toBe(true);
    expect(res.errors).toEqual([
      { repo: REPO, message: 'Issue 一覧の形式を解釈できませんでした。' },
    ]);
  });

  it('pr list の失敗は fetchFailed が真で、エラー欄に出る', async () => {
    setupGh({ 'pr list': fail('boom') });
    const res = await fetchAll([REPO], []);
    expect(res.fetchFailed).toBe(true);
    expect(res.prListFailed).toBe(true);
    expect(res.errors).toEqual([{ repo: REPO, message: 'PR を取得できません: boom' }]);
  });

  it('PR 一覧の解釈の失敗（不正な JSON）は fetchFailed が真で、エラー欄に出る', async () => {
    setupGh({ 'pr list': { ok: true, stdout: 'not json' } });
    const res = await fetchAll([REPO], []);
    expect(res.fetchFailed).toBe(true);
    expect(res.prListFailed).toBe(true);
    expect(res.errors).toEqual([{ repo: REPO, message: 'PR 一覧の形式を解釈できませんでした。' }]);
  });

  it('複数リポジトリのうち 1 つだけ失敗しても fetchFailed は真', async () => {
    vi.mocked(runGh).mockImplementation((args: readonly string[], options): Promise<GhResult> => {
      const head = `${args[0]} ${args[1]}`;
      if (head === 'issue list' && options?.ghRepo === 'me/bad') {
        return Promise.resolve(fail('boom'));
      }
      if (head === 'api graphql') return Promise.resolve(DEPS_OK);
      return Promise.resolve(ok([]));
    });
    const res = await fetchAll(['me/good', 'me/bad'], []);
    expect(res.fetchFailed).toBe(true);
    expect(res.errors).toHaveLength(1);
  });

  it('致命的（未認証）の回は fatal が入り、fetchFailed は偽', async () => {
    setupGh({ 'issue list': fail('auth', 'not-authenticated') });
    const res = await fetchAll([REPO], []);
    expect(res.fatal?.kind).toBe('not-authenticated');
    expect(res.fetchFailed).toBe(false);
  });
});

// ADR-0008, ADR-0046
describe('fetchAll の紐づけ Issue / PR の個別取得の失敗', () => {
  it('Issue の個別取得の失敗は fetchFailed が真で、エラー欄に出て、linkedIssues に入らない', async () => {
    setupGh({ 'issue view': fail('not found') });
    const res = await fetchAll([REPO], [issueTask(1, 5)]);
    expect(res.fetchFailed).toBe(true);
    expect(res.errors).toEqual([
      { repo: REPO, message: '紐づけた Issue #5 を取得できません: not found' },
    ]);
    expect(res.linkedIssues.has(`${REPO}#5`)).toBe(false);
  });

  it('PR の個別取得の失敗は fetchFailed が真で、エラー欄に出て、linkedPrs に入らない', async () => {
    setupGh({ 'pr view': fail('not found') });
    const res = await fetchAll([REPO], [prTask(1, 7)]);
    expect(res.fetchFailed).toBe(true);
    expect(res.errors).toEqual([
      { repo: REPO, message: '紐づけた PR #7 を取得できません: not found' },
    ]);
    expect(res.linkedPrs.has(`${REPO}#7`)).toBe(false);
  });

  it('Issue の個別取得の出力の解釈の失敗も、fetchFailed が真でエラー欄に出る', async () => {
    setupGh({ 'issue view': ok({ state: 'WAT' }) });
    const res = await fetchAll([REPO], [issueTask(1, 5)]);
    expect(res.fetchFailed).toBe(true);
    expect(res.errors).toEqual([
      { repo: REPO, message: '紐づけた Issue #5 の形式を解釈できませんでした。' },
    ]);
    expect(res.linkedIssues.has(`${REPO}#5`)).toBe(false);
  });

  it('PR の個別取得の出力の解釈の失敗も、fetchFailed が真でエラー欄に出る', async () => {
    setupGh({ 'pr view': ok({ state: 'WAT' }) });
    const res = await fetchAll([REPO], [prTask(1, 7)]);
    expect(res.fetchFailed).toBe(true);
    expect(res.errors).toEqual([
      { repo: REPO, message: '紐づけた PR #7 の形式を解釈できませんでした。' },
    ]);
  });

  it('個別取得に成功すれば fetchFailed は偽で、linkedIssues に入る', async () => {
    setupGh();
    const res = await fetchAll([REPO], [issueTask(1, 5)]);
    expect(res.fetchFailed).toBe(false);
    expect(res.errors).toEqual([]);
    expect(res.linkedIssues.get(`${REPO}#5`)?.title).toBe('linked');
  });

  it('同じ Issue を 2 つのタスクが紐づけて失敗しても、エラー欄の文言は 1 件', async () => {
    setupGh({ 'issue view': fail('not found') });
    const res = await fetchAll([REPO], [issueTask(1, 5), issueTask(2, 5)]);
    expect(viewCalls()).toBe(2);
    expect(res.errors).toHaveLength(1);
  });

  it('open 一覧にある紐づけ Issue は個別に取りに行かない', async () => {
    setupGh({ 'issue list': ok([rawIssue(5)]) });
    const res = await fetchAll([REPO], [issueTask(1, 5)]);
    expect(viewCalls()).toBe(0);
    expect(res.fetchFailed).toBe(false);
  });
});

// ADR-0046
describe('fetchAll の警告（取得の失敗に数えない）', () => {
  it('open の Issue が上限件数なら、エラー欄には出るが fetchFailed は偽', async () => {
    const issues = Array.from({ length: 100 }, (_, i) => rawIssue(i + 1));
    setupGh({ 'issue list': ok(issues) });
    const res = await fetchAll([REPO], []);
    expect(res.errors).toHaveLength(1);
    expect(res.fetchFailed).toBe(false);
  });

  it('依存関係の取得の失敗（本文で代用）は、エラー欄には出るが fetchFailed は偽', async () => {
    setupGh({ 'api graphql': fail('graphql down') });
    const res = await fetchAll([REPO], []);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.message).toContain('本文');
    expect(res.fetchFailed).toBe(false);
  });

  it('個別取得の上限超過は lookupOverflow に入り、fetchFailed は偽', async () => {
    setupGh();
    const tasks = Array.from({ length: 31 }, (_, i) => issueTask(i + 1, i + 1));
    const res = await fetchAll([REPO], tasks);
    expect(res.lookupOverflow).toBe(1);
    expect(res.fetchFailed).toBe(false);
  });

  it('別のリポジトリのブロッカーの個別取得が失敗しても、fetchFailed は偽でエラーも足されない（状態不明）', async () => {
    setupGh({
      'issue list': ok([rawIssue(1, 'Blocked by other/repo#7')]),
      'api graphql': fail('graphql down'),
      'issue view': fail('not found'),
    });
    const res = await fetchAll([REPO], []);
    expect(viewCalls()).toBe(1);
    expect(res.fetchFailed).toBe(false);
    // 依存関係の取得の失敗の警告 1 件だけ。個別取得の失敗は足されない
    expect(res.errors).toHaveLength(1);
    expect(res.issues[0]?.blockedBy[0]?.state).toBeNull();
  });
});
