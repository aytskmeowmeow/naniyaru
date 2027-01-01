// 受け入れテスト: Issue インポートの入力検証・整形・通知抑止・トースト文言（docs/import-issues/acceptance.md の AC-1・AC-2・AC-9）
import { describe, expect, it } from 'vitest';
import {
  formatImportToast,
  normalizeImportedTitle,
  parseImportInput,
  validateImportRepos,
} from '../../../src/shared/issueImport';
import { readyKeysToSuppress } from '../../../src/shared/taskOps';

// ADR-0064
describe('Issue インポート: タイトル正規化（受け入れ）', () => {
  it('AC-1: 通常・前後空白・200文字境界・201文字超・空白のみのタイトルを正規化する', () => {
    expect(normalizeImportedTitle('バグを直す', 'acme/app', 42)).toBe('バグを直す');
    expect(normalizeImportedTitle('  前後空白  ', 'acme/app', 42)).toBe('前後空白');

    const exact200 = 'あ'.repeat(200);
    expect(normalizeImportedTitle(exact200, 'acme/app', 42)).toBe(exact200);

    const over200 = 'a'.repeat(205);
    expect(normalizeImportedTitle(over200, 'acme/app', 42)).toBe('a'.repeat(200));

    expect(normalizeImportedTitle('', 'acme/app', 42)).toBe('acme/app#42');
    expect(normalizeImportedTitle('   \t\n ', 'acme/app', 42)).toBe('acme/app#42');
  });
});

// ADR-0064
describe('Issue インポート: 対象リポジトリと IPC 入力の検証（受け入れ）', () => {
  const projectRepos = ['Acme/App', 'acme/api'];

  it('AC-2: 空配列・未登録リポジトリ・不正入力を拒否し、重複を除いて表記を揃える', () => {
    expect(validateImportRepos([], projectRepos).ok).toBe(false);
    expect(validateImportRepos(['other/repo'], projectRepos).ok).toBe(false);
    expect(validateImportRepos(['acme/app', 'other/repo'], projectRepos).ok).toBe(false);
    expect(validateImportRepos(['acme/app', 'ACME/APP', 'ACME/API'], projectRepos)).toEqual({
      ok: true,
      repos: ['Acme/App', 'acme/api'],
    });

    expect(parseImportInput(null, projectRepos).ok).toBe(false);
    expect(parseImportInput({ mode: 'invalid', repos: ['acme/app'] }, projectRepos).ok).toBe(false);
    expect(parseImportInput({ mode: 'all', repos: 'acme/app' }, projectRepos).ok).toBe(false);
    expect(parseImportInput({ mode: 'assigned', repos: ['acme/app'] }, projectRepos)).toEqual({
      ok: true,
      mode: 'assigned',
      repos: ['Acme/App'],
    });
  });
});

// ADR-0064
describe('Issue インポート: 通知抑止キー生成とトースト文言（受け入れ）', () => {
  it('AC-9: インポートで作成された全タスク ID から抑止キーを作り、4 パターンのトースト文言を返す', () => {
    expect(readyKeysToSuppress({ kind: 'import', ids: [10, 20] })).toEqual(['task:10', 'task:20']);
    expect(readyKeysToSuppress({ kind: 'import', ids: [] })).toEqual([]);

    expect(formatImportToast(2, 1)).toBe(
      '2 件をインポートしました（1 件は既存タスクのためスキップ）',
    );
    expect(formatImportToast(2, 0)).toBe('2 件をインポートしました');
    expect(formatImportToast(0, 3)).toBe(
      '新しくインポートする Issue はありませんでした（3 件は既存タスクのためスキップ）',
    );
    expect(formatImportToast(0, 0)).toBe('インポート対象の open Issue はありませんでした');
  });
});
