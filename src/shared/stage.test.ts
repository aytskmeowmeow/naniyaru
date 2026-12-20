import { describe, expect, it } from 'vitest';
import { computeIssues, findCycleNodes, newlyReady } from './stage';
import type { Card, ComputedIssue, DepRef, IssueData, PrData } from './types';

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
    blockedBy: [],
    blocking: [],
    depSource: 'github',
    ...over,
  };
}

function dep(number: number, state: DepRef['state'], repo: string = REPO): DepRef {
  return { repo, number, title: `dep ${number}`, state };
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

// ADR-0006
describe('computeIssues: ステージ判定', () => {
  it('ブロッカー・担当者・ラベルなしは着手可能', () => {
    const cards = computeIssues({ ...base, issues: [issue(1)] });
    expect(byNumber(cards, 1).stage).toBe('ready');
  });

  it('担当者ありでラベルなしは Ready(担当者あり)', () => {
    const cards = computeIssues({ ...base, issues: [issue(1, { assignees: ['me'] })] });
    expect(byNumber(cards, 1).stage).toBe('assigned');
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

  it('open のブロッカーが残っていれば PR があっても待機', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { blockedBy: [dep(2, 'OPEN')] }), issue(2)],
      prs: [pr(10, [1])],
    });
    const c = byNumber(cards, 1);
    expect(c.stage).toBe('waiting');
    expect(c.prs).toHaveLength(1);
    expect(c.openBlockers.map((b) => [b.number, b.place])).toEqual([[2, 'ready']]);
  });

  it('ブロッカーがすべて closed なら着手可能に移る', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { blockedBy: [dep(2, 'CLOSED'), dep(3, 'CLOSED')] })],
    });
    const c = byNumber(cards, 1);
    expect(c.stage).toBe('ready');
    expect(c.openBlockers).toEqual([]);
  });

  it('一部だけ closed なら待機のまま', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { blockedBy: [dep(2, 'CLOSED'), dep(3, 'OPEN')] }), issue(3)],
    });
    expect(byNumber(cards, 1).stage).toBe('waiting');
    expect(byNumber(cards, 1).openBlockers.map((b) => b.number)).toEqual([3]);
  });

  it('ボード上にある Issue は依存ノードの状態が古くても open とみなす', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { blockedBy: [dep(2, 'CLOSED')] }), issue(2)],
    });
    expect(byNumber(cards, 1).stage).toBe('waiting');
  });

  it('状態不明のブロッカーは未完了扱い（安全側）', () => {
    const cards = computeIssues({ ...base, issues: [issue(1, { blockedBy: [dep(9, null)] })] });
    const c = byNumber(cards, 1);
    expect(c.stage).toBe('waiting');
    expect(c.openBlockers[0]?.place).toBe('unknown');
  });

  it('closed の Issue はカードにしない', () => {
    const cards = computeIssues({ ...base, issues: [issue(1, { state: 'CLOSED' })] });
    expect(cards).toEqual([]);
  });
});

describe('computeIssues: 別リポジトリ', () => {
  // ADR-0030
  it('ボード外の別リポジトリのブロッカーは external として表示', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { blockedBy: [dep(5, 'OPEN', 'other/lib')] })],
    });
    const c = byNumber(cards, 1);
    expect(c.stage).toBe('waiting');
    expect(c.openBlockers[0]).toMatchObject({
      key: 'other/lib#5',
      repo: 'other/lib',
      place: 'external',
    });
  });

  it('別リポジトリのブロッカーが closed なら着手可能', () => {
    const cards = computeIssues({
      ...base,
      issues: [issue(1, { blockedBy: [dep(5, 'CLOSED', 'other/lib')] })],
    });
    expect(byNumber(cards, 1).stage).toBe('ready');
  });

  it('ボード上の別リポジトリの Issue はそのステージを表示', () => {
    const cards = computeIssues({
      ...base,
      issues: [
        issue(1, { blockedBy: [dep(5, 'OPEN', 'other/lib')] }),
        issue(5, { repo: 'other/lib', labels: ['in progress'] }),
      ],
    });
    expect(byNumber(cards, 1).openBlockers[0]?.place).toBe('inProgress');
  });
});

describe('computeIssues: 逆方向の参照', () => {
  it('ブロッカー側に待たせているタスクを表示（ボード内とボード外の blocking を合算）', () => {
    const cards = computeIssues({
      ...base,
      issues: [
        issue(1, { blockedBy: [dep(3, 'OPEN')] }),
        issue(2, { blockedBy: [dep(3, 'OPEN')] }),
        issue(3, { blocking: [dep(1, 'OPEN'), dep(7, 'OPEN', 'other/lib'), dep(8, 'CLOSED')] }),
      ],
    });
    const keys = byNumber(cards, 3)
      .blocking.map((b) => b.key)
      .sort();
    expect(keys).toEqual(['me/app#1', 'me/app#2', 'other/lib#7']);
  });
});

describe('computeIssues: 循環依存', () => {
  it('2 ノードの循環を検出し、停止する', () => {
    const cards = computeIssues({
      ...base,
      issues: [
        issue(1, { blockedBy: [dep(2, 'OPEN')] }),
        issue(2, { blockedBy: [dep(1, 'OPEN')] }),
        issue(3, { blockedBy: [dep(1, 'OPEN')] }),
      ],
    });
    expect(byNumber(cards, 1).inCycle).toBe(true);
    expect(byNumber(cards, 2).inCycle).toBe(true);
    expect(byNumber(cards, 3).inCycle).toBe(false);
    expect(byNumber(cards, 1).stage).toBe('waiting');
  });

  it('自己参照も循環として扱う', () => {
    const cards = computeIssues({ ...base, issues: [issue(1, { blockedBy: [dep(1, 'OPEN')] })] });
    expect(byNumber(cards, 1).inCycle).toBe(true);
  });

  it('別リポジトリをまたぐ 3 ノードの循環', () => {
    const cards = computeIssues({
      ...base,
      issues: [
        issue(1, { blockedBy: [dep(2, 'OPEN', 'other/lib')] }),
        issue(2, { repo: 'other/lib', blockedBy: [dep(3, 'OPEN')] }),
        issue(3, { blockedBy: [dep(1, 'OPEN')] }),
      ],
    });
    expect(cards.every((c) => c.inCycle)).toBe(true);
  });

  it('closed のブロッカーを経由する場合は循環にしない', () => {
    const cards = computeIssues({
      ...base,
      issues: [
        issue(1, { blockedBy: [dep(2, 'CLOSED')] }),
        issue(3, { blockedBy: [dep(1, 'OPEN')] }),
      ],
    });
    expect(cards.some((c) => c.inCycle)).toBe(false);
  });
});

describe('findCycleNodes', () => {
  it('大きな鎖でも停止し、循環なしを返す', () => {
    const edges = new Map<string, string[]>();
    for (let i = 0; i < 5000; i += 1) edges.set(`n${i}`, [`n${i + 1}`]);
    expect(findCycleNodes(edges).size).toBe(0);
  });

  it('鎖の末尾の循環だけを返す', () => {
    const edges = new Map<string, string[]>([
      ['a', ['b']],
      ['b', ['c']],
      ['c', ['d']],
      ['d', ['c']],
    ]);
    expect([...findCycleNodes(edges)].sort()).toEqual(['c', 'd']);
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
    labels: [],
    assignees: [],
    openBlockers: [],
    blocking: [],
    prs: [],
    goal: null,
    inCycle: false,
    depSource: 'github',
  };
}

describe('newlyReady', () => {
  it('初回は通知しない', () => {
    expect(newlyReady(null, [taskCard(1, 'ready')])).toEqual([]);
  });

  it('前回に無かった着手可能だけを返す', () => {
    const cards = [taskCard(1, 'ready'), taskCard(2, 'ready'), taskCard(3, 'assigned')];
    expect(newlyReady(new Set(['task:1']), cards).map((c) => c.key)).toEqual(['task:2']);
  });
});
