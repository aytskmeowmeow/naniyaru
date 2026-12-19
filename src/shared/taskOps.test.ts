import { describe, expect, it } from 'vitest';
import { taskKey, type ComputedStage } from './task';
import {
  buildBoardErrors,
  isTaskId,
  MAX_TITLE_LENGTH,
  parseTitle,
  readyKeysToSuppress,
  selectBoardComputed,
  shouldShowTrayAlert,
} from './taskOps';
import type { RepoError } from './types';

// ADR-0029
describe('shouldShowTrayAlert', () => {
  it('初回取得前 + エラー（カード 0 件）: true', () => {
    expect(shouldShowTrayAlert(1, [])).toBe(true);
  });
  it('取得後の致命的エラー（Issue カードあり）: false', () => {
    expect(shouldShowTrayAlert(1, [{ kind: 'issue', aliasKeys: [] }])).toBe(false);
  });
  it('Issue 統合のタスクカードだけ: 数えるので false', () => {
    expect(shouldShowTrayAlert(1, [{ kind: 'task', aliasKeys: ['me/app#1'] }])).toBe(false);
  });
  it('タスクカードだけ + エラー: true', () => {
    expect(shouldShowTrayAlert(1, [{ kind: 'task', aliasKeys: [] }])).toBe(true);
  });
  it('エラーなし: false', () => {
    expect(shouldShowTrayAlert(0, [])).toBe(false);
  });
});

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

// ADR-0011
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

// ADR-0024
describe('readyKeysToSuppress', () => {
  it('作成: タスクの key', () => {
    expect(readyKeysToSuppress({ kind: 'create', id: 4 })).toEqual(['task:4']);
  });
  it('手動で着手可能へ: タスクの key。他のステージへは何も足さない', () => {
    expect(readyKeysToSuppress({ kind: 'setStage', id: 4, stage: 'ready' })).toEqual(['task:4']);
    expect(readyKeysToSuppress({ kind: 'setStage', id: 4, stage: 'inProgress' })).toEqual([]);
  });
  it('Issue を外す: その Issue の key。Issue がなければ何も足さない', () => {
    const issue = { repo: 'me/app', number: 12 };
    expect(readyKeysToSuppress({ kind: 'unlinkIssue', issue })).toEqual(['me/app#12']);
    expect(readyKeysToSuppress({ kind: 'unlinkIssue', issue: null })).toEqual([]);
  });
  it('完了: 紐づけ Issue の key。Issue がなければ何も足さない', () => {
    const issue = { repo: 'me/app', number: 12 };
    expect(readyKeysToSuppress({ kind: 'complete', issue })).toEqual(['me/app#12']);
    expect(readyKeysToSuppress({ kind: 'complete', issue: null })).toEqual([]);
  });
});
