import { describe, expect, it } from 'vitest';
import {
  formatImportToast,
  normalizeImportedTitle,
  parseImportInput,
  validateImportRepos,
} from './issueImport';
import { MAX_TITLE_LENGTH } from './taskOps';

describe('normalizeImportedTitle', () => {
  it('前後空白を除いて返す', () => {
    expect(normalizeImportedTitle('  Issue title  ', 'acme/app', 12)).toBe('Issue title');
  });

  it('空白のみなら <repo>#<number> にフォールバックする', () => {
    expect(normalizeImportedTitle('   \t\n  ', 'acme/app', 12)).toBe('acme/app#12');
    expect(normalizeImportedTitle('', 'acme/app', 3)).toBe('acme/app#3');
  });

  it('200 文字ちょうどはそのまま、201 文字以上は先頭 200 文字に切り詰める', () => {
    const exact = 'a'.repeat(MAX_TITLE_LENGTH);
    expect(normalizeImportedTitle(` ${exact} `, 'acme/app', 1)).toBe(exact);
    expect(normalizeImportedTitle('b'.repeat(MAX_TITLE_LENGTH + 5), 'acme/app', 1)).toBe(
      'b'.repeat(MAX_TITLE_LENGTH),
    );
  });
});

describe('validateImportRepos', () => {
  it('空配列を拒否する', () => {
    const result = validateImportRepos([], ['acme/app']);
    expect(result.ok).toBe(false);
  });

  it('プロジェクトに未登録のリポジトリを拒否する', () => {
    const result = validateImportRepos(['acme/other'], ['acme/app']);
    expect(result.ok).toBe(false);
  });

  it('大文字小文字を区別せず照合し、重複を除いてプロジェクト側表記で返す', () => {
    expect(
      validateImportRepos(['ACME/APP', 'acme/app', 'Acme/Api'], ['Acme/App', 'acme/api']),
    ).toEqual({ ok: true, repos: ['Acme/App', 'acme/api'] });
  });
});

describe('parseImportInput', () => {
  it('有効な all / assigned 入力を受け付ける', () => {
    expect(parseImportInput({ mode: 'all', repos: ['ACME/APP'] }, ['acme/app'])).toEqual({
      ok: true,
      mode: 'all',
      repos: ['acme/app'],
    });
    expect(parseImportInput({ mode: 'assigned', repos: ['acme/app'] }, ['acme/app'])).toEqual({
      ok: true,
      mode: 'assigned',
      repos: ['acme/app'],
    });
  });

  it('不正な型・mode・repos を拒否する', () => {
    expect(parseImportInput(null, ['acme/app']).ok).toBe(false);
    expect(parseImportInput([], ['acme/app']).ok).toBe(false);
    expect(parseImportInput({ mode: 'invalid', repos: ['acme/app'] }, ['acme/app']).ok).toBe(false);
    expect(parseImportInput({ mode: 'all', repos: 'acme/app' }, ['acme/app']).ok).toBe(false);
    expect(parseImportInput({ mode: 'all', repos: [123] }, ['acme/app']).ok).toBe(false);
    expect(parseImportInput({ mode: 'all', repos: [] }, ['acme/app']).ok).toBe(false);
    expect(parseImportInput({ mode: 'all', repos: ['acme/unknown'] }, ['acme/app']).ok).toBe(false);
    const tooManyRepos = Array.from({ length: 51 }, (_, i) => `acme/r${i}`);
    expect(parseImportInput({ mode: 'all', repos: tooManyRepos }, ['acme/app']).ok).toBe(false);
    const tooLongRepo = 'a'.repeat(501);
    expect(parseImportInput({ mode: 'all', repos: [tooLongRepo] }, ['acme/app']).ok).toBe(false);
  });
});

describe('formatImportToast', () => {
  it('作成・スキップ件数の 4 パターンを整形する', () => {
    expect(formatImportToast(3, 2)).toBe(
      '3 件をインポートしました（2 件は既存タスクのためスキップ）',
    );
    expect(formatImportToast(3, 0)).toBe('3 件をインポートしました');
    expect(formatImportToast(0, 2)).toBe(
      '新しくインポートする Issue はありませんでした（2 件は既存タスクのためスキップ）',
    );
    expect(formatImportToast(0, 0)).toBe('インポート対象の open Issue はありませんでした');
  });
});
