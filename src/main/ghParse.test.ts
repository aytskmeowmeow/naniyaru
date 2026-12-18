import { describe, expect, it } from 'vitest';
import { parseIssueView, parsePrView } from './ghParse';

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
