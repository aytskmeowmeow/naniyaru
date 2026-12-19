import { describe, expect, it } from 'vitest';
import { newlyReady } from './stage';
import type { Card } from './types';

function card(key: string, over: Partial<Card> = {}): Card {
  return {
    key,
    kind: 'issue',
    aliasKeys: [],
    task: null,
    repo: 'me/app',
    number: 1,
    title: key,
    url: null,
    stage: 'ready',
    labels: [],
    assignees: [],
    openBlockers: [],
    blocking: [],
    prs: [],
    goal: null,
    inCycle: false,
    depSource: 'github',
    ...over,
  };
}

// ADR-0024
describe('newlyReady: aliasKeys 対応', () => {
  it('前回が null（初回）なら通知しない', () => {
    expect(newlyReady(null, [card('a')])).toEqual([]);
  });

  it('key が前回の集合にあれば新しくない', () => {
    expect(newlyReady(new Set(['a']), [card('a')])).toEqual([]);
  });

  it('key が無く aliasKeys のどれかが前回の集合にあれば新しくない（Issue をタスクへ統合した場合）', () => {
    const merged = card('task:1', { kind: 'task', aliasKeys: ['me/app#1'] });
    expect(newlyReady(new Set(['me/app#1']), [merged])).toEqual([]);
  });

  it('key も aliasKeys も集合に無ければ新しく着手可能になった', () => {
    const merged = card('task:1', { kind: 'task', aliasKeys: ['me/app#1'] });
    expect(newlyReady(new Set(['other']), [merged])).toEqual([merged]);
  });

  it('着手可能でないカードは対象外', () => {
    expect(newlyReady(new Set(), [card('a', { stage: 'waiting' })])).toEqual([]);
  });
});
