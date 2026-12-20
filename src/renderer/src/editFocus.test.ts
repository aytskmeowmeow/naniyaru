import { describe, expect, it } from 'vitest';
import { editButtonSelector, shouldRestoreEditFocus } from './editFocus';

describe('editButtonSelector', () => {
  it('タスクの id から属性セレクタを作る', () => {
    expect(editButtonSelector(12)).toBe('[data-edit-task-id="12"]');
  });
});

describe('shouldRestoreEditFocus', () => {
  it('ふつうに閉じたときは戻す', () => {
    expect(shouldRestoreEditFocus(1, null)).toBe(true);
  });

  it('別のタスクの完了中でも戻す', () => {
    expect(shouldRestoreEditFocus(1, 2)).toBe(true);
  });

  it('このタスクの「完了」で閉じたときは戻さない', () => {
    expect(shouldRestoreEditFocus(1, 1)).toBe(false);
  });
});
