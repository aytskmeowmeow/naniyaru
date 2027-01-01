import { describe, expect, it } from 'vitest';
import { computeIssues, decideStage, newlyReady } from './stage';
import type { Card, ComputedIssue, IssueData, PrData } from './types';

const REPO = 'me/app';

function issue(number: number, over: Partial<IssueData> = {}): IssueData {
  return {
    repo: REPO,
    number,
    title: `issue ${number}`,
    body: '',
    url: `https://github.com/${REPO}/issues/${number}`,
    state: 'OPEN',
    labels: [],
    assignees: [],
    ...over,
  };
}

function pr(number: number, closes: number[], over: Partial<PrData> = {}): PrData {
  return {
    repo: REPO,
    number,
    title: `pr ${number}`,
    url: `https://github.com/${REPO}/pull/${number}`,
    closingIssues: closes.map((n) => ({ repo: REPO, number: n })),
    ci: 'SUCCESS',
    review: 'APPROVED',
    mergeable: 'MERGEABLE',
    ...over,
  };
}

function byNumber(cards: ComputedIssue[], n: number): ComputedIssue {
  const c = cards.find((x) => x.number === n);
  if (!c) throw new Error(`card ${n} not found`);
  return c;
}

const base = { inProgressLabel: 'in progress', prs: [] };

// ADR-0070
describe('decideStage', () => {
  it('open の PR があればマージ待ち（作業中ラベルより優先）', () => {
    expect(decideStage({ prCount: 1, hasInProgressLabel: false })).toBe('mergeWait');
    expect(decideStage({ prCount: 1, hasInProgressLabel: true })).toBe('mergeWait');
  });

  it('PR が無く作業中ラベルがあれば作業中', () => {
    expect(decideStage({ prCount: 0, hasInProgressLabel: true })).toBe('inProgress');
  });

  it('どちらも無ければ着手前', () => {
    expect(decideStage({ prCount: 0, hasInProgressLabel: false })).toBe('ready');
  });
});

// ADR-0070
describe('computeIssues: ステージ判定', () => {
  it('担当者・ラベルなしは着手前', () => {
    const cards = computeIssues({ ...base, issues: [issue(1)] });
    expect(byNumber(cards, 1).stage).toBe('ready');
  });

  it('担当者ありでラベルなしも着手前', () => {
    const cards = computeIssues({ ...base, issues: [issue(1, { assignees: ['me'] })] });
    expect(byNumber(cards, 1).stage).toBe('ready');
  });

  it('inProgress ラベルありは作業中', () => {
    const cards = computeIssues({ ...base, issues: [issue(1, { labels: ['in progress'] })] });
    expect(byNumber(cards, 1).stage).toBe('inProgress');
  });

  it('紐づく PR があればマージ待ち（作業中ラベルより優先）', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { labels: ['in progress'] })],
      prs: [pr(10, [1])],
    });
    expect(byNumber(cards, 1).stage).toBe('mergeWait');
    expect(byNumber(cards, 1).prs[0]?.ready).toBe(true);
  });

  it('本文の「Blocked by」行はステージに影響しない', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { body: 'Blocked by #2' }), issue(2)],
    });
    expect(byNumber(cards, 1).stage).toBe('ready');
  });

  it('closed の Issue はカードにしない', () => {
    const cards = computeIssues({ ...base, issues: [issue(1, { state: 'CLOSED' })] });
    expect(cards).toEqual([]);
  });
});

describe('computeIssues: マージ待ちの並び', () => {
  it('マージ可能なものを上に並べる', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1), issue(2), issue(3)],
      prs: [pr(11, [1], { ci: 'FAILURE' }), pr(12, [2]), pr(13, [3], { mergeable: 'CONFLICTING' })],
    });
    const merge = cards.filter((c) => c.stage === 'mergeWait').map((c) => c.number);
    expect(merge[0]).toBe(2);
  });

  it('承認なし・CI 未完了はマージ可能ではない', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1), issue(2)],
      prs: [pr(11, [1], { review: 'REVIEW_REQUIRED' }), pr(12, [2], { ci: 'PENDING' })],
    });
    expect(cards.every((c) => c.prs.every((p) => !p.ready))).toBe(true);
  });
});

function taskCard(id: number, stage: Card['stage']): Card {
  return {
    key: `task:${id}`,
    aliasKeys: [],
    task: {
      id,
      memo: '',
      urls: [],
      dependencies: [],
      issueRef: null,
      issue: null,
      prRef: null,
      pr: null,
      unknown: false,
      computedStage: null,
      conflict: false,
      completable: false,
    },
    repo: null,
    number: null,
    title: `task ${id}`,
    url: null,
    stage,
    blocked: false,
    labels: [],
    assignees: [],
    prs: [],
    goal: null,
  };
}

describe('newlyReady', () => {
  it('初回は通知しない', () => {
    expect(newlyReady(null, [taskCard(1, 'ready')])).toEqual([]);
  });

  it('前回に無かった着手前だけを返す（バックログは含めない）', () => {
    const cards = [
      taskCard(1, 'ready'),
      taskCard(2, 'ready'),
      taskCard(3, 'releaseWait'),
      taskCard(4, 'backlog'),
    ];
    expect(newlyReady(new Set(['task:1']), cards).map((c) => c.key)).toEqual(['task:2']);
  });

  it('ブロック中の着手前は返さない', () => {
    const cards = [{ ...taskCard(1, 'ready'), blocked: true }];
    expect(newlyReady(new Set(), cards)).toEqual([]);
  });
});
