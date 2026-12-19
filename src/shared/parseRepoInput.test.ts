import { describe, expect, it } from 'vitest';
import { parseRepoInput } from './parse';

// ADR-0032
describe('parseRepoInput', () => {
  it('owner/name をそのまま返す', () => {
    expect(parseRepoInput('me/app')).toBe('me/app');
  });

  it('前後の空白・末尾の / と .git を除く', () => {
    expect(parseRepoInput('  me/app  ')).toBe('me/app');
    expect(parseRepoInput('me/app/')).toBe('me/app');
    expect(parseRepoInput('me/app.git')).toBe('me/app');
  });

  it('GitHub の URL から owner/name を取り出す', () => {
    expect(parseRepoInput('https://github.com/me/app')).toBe('me/app');
    expect(parseRepoInput('https://github.com/me/app/')).toBe('me/app');
    expect(parseRepoInput('https://github.com/me/app.git')).toBe('me/app');
  });

  it('URL のサブパス・クエリ・フラグメントを除く', () => {
    expect(parseRepoInput('https://github.com/me/app/issues')).toBe('me/app');
    expect(parseRepoInput('https://github.com/me/app/pull/12')).toBe('me/app');
    expect(parseRepoInput('https://github.com/me/app?tab=readme')).toBe('me/app');
    expect(parseRepoInput('https://github.com/me/app#readme')).toBe('me/app');
  });

  it('形式が合わなければ null', () => {
    expect(parseRepoInput('')).toBeNull();
    expect(parseRepoInput('app')).toBeNull();
    expect(parseRepoInput('me/app/issues')).toBeNull();
    expect(parseRepoInput('https://github.com/me')).toBeNull();
    expect(parseRepoInput('https://github.com/')).toBeNull();
    expect(parseRepoInput('https://example.com/me/app')).toBeNull();
    expect(parseRepoInput('http://github.com/me/app')).toBeNull();
    expect(parseRepoInput('me/app extra')).toBeNull();
  });
});
