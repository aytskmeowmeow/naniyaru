import { describe, expect, it } from 'vitest';
import { parseGithubRef } from './parse';

describe('parseGithubRef', () => {
  it('owner/repo#123 は Issue / PR どちらでも受ける', () => {
    expect(parseGithubRef('me/app#12', 'issue')).toEqual({ repo: 'me/app', number: 12 });
    expect(parseGithubRef('me/app#12', 'pr')).toEqual({ repo: 'me/app', number: 12 });
  });

  it('前後の空白は無視する', () => {
    expect(parseGithubRef('  me/app#3\n', 'issue')).toEqual({ repo: 'me/app', number: 3 });
  });

  it('Issue の URL は issue だけが受ける', () => {
    const url = 'https://github.com/me/app/issues/7';
    expect(parseGithubRef(url, 'issue')).toEqual({ repo: 'me/app', number: 7 });
    expect(parseGithubRef(url, 'pr')).toBeNull();
  });

  it('PR の URL は pr だけが受ける', () => {
    const url = 'https://github.com/me/app/pull/8';
    expect(parseGithubRef(url, 'pr')).toEqual({ repo: 'me/app', number: 8 });
    expect(parseGithubRef(url, 'issue')).toBeNull();
  });

  it('URL 末尾のスラッシュは許す', () => {
    expect(parseGithubRef('https://github.com/me/app/pull/8/', 'pr')).toEqual({
      repo: 'me/app',
      number: 8,
    });
  });

  it('番号 0・負数・数字以外は null', () => {
    expect(parseGithubRef('me/app#0', 'issue')).toBeNull();
    expect(parseGithubRef('me/app#-1', 'issue')).toBeNull();
    expect(parseGithubRef('me/app#abc', 'issue')).toBeNull();
    expect(parseGithubRef('me/app#99999999999999999999', 'issue')).toBeNull();
  });

  it('リポジトリ省略・空文字・別ホストの URL・http は null', () => {
    expect(parseGithubRef('#12', 'issue')).toBeNull();
    expect(parseGithubRef('', 'issue')).toBeNull();
    expect(parseGithubRef('https://example.com/me/app/issues/1', 'issue')).toBeNull();
    expect(parseGithubRef('http://github.com/me/app/issues/1', 'issue')).toBeNull();
    expect(parseGithubRef('me/app#1 extra', 'issue')).toBeNull();
  });
});
