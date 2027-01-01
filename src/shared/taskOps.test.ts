import { describe, expect, it } from 'vitest';
import { newlyReady } from './stage';
import { taskKey, type ComputedStage } from './task';
import {
  buildBoardErrors,
  isTaskId,
  MAX_TITLE_LENGTH,
  parseTitle,
  readyKeys,
  readyKeysToSuppress,
  remainingLinkSuppressed,
  selectBoardComputed,
} from './taskOps';
import type { Card, RepoError } from './types';

// ADR-0008
describe('selectBoardComputed', () => {
  const records = [
    { id: 1, issue: null, pr: null },
    { id: 2, issue: { repo: 'me/app', number: 3 }, pr: null },
    { id: 3, issue: null, pr: { repo: 'me/lib', number: 4 } },
  ];
  const computed = new Map<number, ComputedStage>([
    [1, null],
    [2, 'ready'],
    [3, 'mergeWait'],
  ]);

  it('致命的エラーの回: 紐づけなしは null', () => {
    expect(selectBoardComputed(true, records, computed).get(1)).toBeNull();
  });
  it('致命的エラーの回: Issue 紐づけは unknown', () => {
    expect(selectBoardComputed(true, records, computed).get(2)).toBe('unknown');
  });
  it('致命的エラーの回: PR 紐づけは unknown', () => {
    expect(selectBoardComputed(true, records, computed).get(3)).toBe('unknown');
  });
  it('致命的エラーでない回: 通常の計算結果をそのまま使う', () => {
    expect(selectBoardComputed(false, records, computed)).toBe(computed);
  });
});

describe('taskKey', () => {
  it('task:<id> の形にする', () => {
    expect(taskKey(7)).toBe('task:7');
  });
});

describe('isTaskId', () => {
  it('正の安全な整数だけ true', () => {
    expect(isTaskId(1)).toBe(true);
    expect(isTaskId(0)).toBe(false);
    expect(isTaskId(-1)).toBe(false);
    expect(isTaskId(1.5)).toBe(false);
    expect(isTaskId(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
    expect(isTaskId('1')).toBe(false);
    expect(isTaskId(null)).toBe(false);
  });
});

// ADR-0048
describe('parseTitle', () => {
  it('trim して返す', () => {
    expect(parseTitle('  やること  ')).toBe('やること');
  });
  it('空・空白だけ・文字列以外は null', () => {
    expect(parseTitle('')).toBeNull();
    expect(parseTitle('   ')).toBeNull();
    expect(parseTitle(1)).toBeNull();
    expect(parseTitle(null)).toBeNull();
  });
  it('200 文字までは通り、201 文字は null', () => {
    expect(parseTitle('a'.repeat(MAX_TITLE_LENGTH))).toBe('a'.repeat(MAX_TITLE_LENGTH));
    expect(parseTitle('a'.repeat(MAX_TITLE_LENGTH + 1))).toBeNull();
  });
  it('trim 後の長さで判定する', () => {
    expect(parseTitle(` ${'a'.repeat(MAX_TITLE_LENGTH)} `)).toBe('a'.repeat(MAX_TITLE_LENGTH));
  });
});

// ADR-0007, ADR-0008
describe('buildBoardErrors', () => {
  const fetchError: RepoError = { repo: 'me/app', message: '取得に失敗' };
  const fatal: RepoError = { repo: null, message: 'gh が未認証です' };

  it('何もなければ空', () => {
    expect(
      buildBoardErrors({ statusError: null, fetchErrors: [], conflictCount: 0, lookupOverflow: 0 }),
    ).toEqual([]);
  });
  it('取得エラーの後ろに矛盾件数・上限超過件数を足す', () => {
    const errors = buildBoardErrors({
      statusError: null,
      fetchErrors: [fetchError],
      conflictCount: 2,
      lookupOverflow: 3,
    });
    expect(errors).toHaveLength(3);
    expect(errors[0]).toBe(fetchError);
    expect(errors[1]?.message).toContain('2 件');
    expect(errors[2]?.message).toContain('3 件');
  });
  it('件数が 0 のものは出さない', () => {
    const errors = buildBoardErrors({
      statusError: null,
      fetchErrors: [],
      conflictCount: 0,
      lookupOverflow: 1,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('1 件');
  });
  it('致命的エラーの回は、そのメッセージだけ', () => {
    expect(
      buildBoardErrors({
        statusError: fatal,
        fetchErrors: [fetchError],
        conflictCount: 2,
        lookupOverflow: 3,
      }),
    ).toEqual([fatal]);
  });
});

// ADR-0045
describe('readyKeysToSuppress', () => {
  it('作成: タスクの key', () => {
    expect(readyKeysToSuppress({ kind: 'create', id: 4 })).toEqual(['task:4']);
  });
  it('手動で着手前へ: タスクの key。他のステージへは何も足さない', () => {
    expect(readyKeysToSuppress({ kind: 'setStage', id: 4, stage: 'ready' })).toEqual(['task:4']);
    expect(readyKeysToSuppress({ kind: 'setStage', id: 4, stage: 'inProgress' })).toEqual([]);
  });
  it('インポート: 作成された全タスクの key', () => {
    expect(readyKeysToSuppress({ kind: 'import', ids: [2, 5, 8] })).toEqual([
      'task:2',
      'task:5',
      'task:8',
    ]);
    expect(readyKeysToSuppress({ kind: 'import', ids: [] })).toEqual([]);
  });
});

// ADR-0045
describe('remainingLinkSuppressed', () => {
  const taskCard = (id: number, unknown: boolean): Pick<Card, 'key' | 'task'> => ({
    key: `task:${id}`,
    task: {
      id,
      memo: '',
      urls: [],
      dependencies: [],
      issueRef: null,
      issue: null,
      prRef: null,
      pr: null,
      unknown,
      computedStage: null,
      conflict: false,
      completable: false,
    },
  });

  it('状態不明（計算ステージが決まっていない）のタスクの key は残す', () => {
    const out = remainingLinkSuppressed(new Set(['task:1']), [taskCard(1, true)]);
    expect([...out]).toEqual(['task:1']);
  });

  it('計算ステージが決まった（unknown が偽の）タスクの key は外す', () => {
    const out = remainingLinkSuppressed(new Set(['task:1', 'task:2']), [
      taskCard(1, false),
      taskCard(2, true),
    ]);
    expect([...out]).toEqual(['task:2']);
  });

  it('カードが無い（完了した）タスクの key は外す', () => {
    const out = remainingLinkSuppressed(new Set(['task:9']), [taskCard(1, true)]);
    expect(out.size).toBe(0);
  });

  it('空なら空', () => {
    expect(remainingLinkSuppressed(new Set(), [taskCard(1, true)]).size).toBe(0);
  });
});

// ADR-0045
describe('Issue の紐づけで着手前に入ったときの通知の抑止', () => {
  const readyCard = (id: number): Card => ({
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
      computedStage: 'ready',
      conflict: false,
      completable: false,
    },
    repo: null,
    number: null,
    title: `task ${id}`,
    url: null,
    stage: 'ready',
    blocked: false,
    labels: [],
    assignees: [],
    prs: [],
    goal: null,
  });

  it('抑止中の key を前回の集合と合わせて newlyReady に渡すと、そのタスクは通知されない', () => {
    const prev = new Set<string>(['task:2']);
    const pending = new Set<string>(['task:1']);
    const cards = [readyCard(1), readyCard(2), readyCard(3)];
    expect(newlyReady(new Set([...prev, ...pending]), cards).map((c) => c.key)).toEqual(['task:3']);
  });
});

// ADR-0045
describe('readyKeys', () => {
  it('着手前にあってブロック中でないカードの key だけを返す', () => {
    const keys = readyKeys([
      { key: 'task:1', stage: 'ready', blocked: false },
      { key: 'task:2', stage: 'ready', blocked: true },
      { key: 'task:3', stage: 'backlog', blocked: false },
    ]);
    expect([...keys]).toEqual(['task:1']);
  });
});
