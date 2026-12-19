import { describe, expect, it } from 'vitest';
import { nonEmptyRepoTexts, splitReasonLines } from './projectForm';

describe('nonEmptyRepoTexts', () => {
  it('空行と空白だけの行を除き、前後の空白を削る', () => {
    expect(nonEmptyRepoTexts(['  me/app ', '', '   ', 'me/lib'])).toEqual(['me/app', 'me/lib']);
  });

  it('すべて空なら空配列', () => {
    expect(nonEmptyRepoTexts(['', ' '])).toEqual([]);
  });
});

describe('splitReasonLines', () => {
  it('改行で分けて空行を除く', () => {
    expect(splitReasonLines('a が見つかりません\n\nb が見つかりません\n')).toEqual([
      'a が見つかりません',
      'b が見つかりません',
    ]);
  });

  it('改行が無ければ 1 行', () => {
    expect(splitReasonLines('同じ名前のプロジェクトがあります')).toEqual([
      '同じ名前のプロジェクトがあります',
    ]);
  });
});
