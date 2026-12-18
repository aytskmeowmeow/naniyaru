import { describe, expect, it } from 'vitest';
import {
  REPO_NAME_RE,
  extractGoalSection,
  isAllowedExternalUrl,
  parseBlockedByLines,
  splitLinks,
} from './parse';

describe('parseBlockedByLines', () => {
  it('同一リポジトリと別リポジトリの参照を取り出す', () => {
    const body = 'はじめに\nBlocked by #12, #15, other/lib#3\n終わり';
    expect(parseBlockedByLines(body, 'me/app', 1)).toEqual([
      { repo: 'me/app', number: 12 },
      { repo: 'me/app', number: 15 },
      { repo: 'other/lib', number: 3 },
    ]);
  });

  it('大文字小文字・箇条書き・コロンを許容し、重複と自己参照を除く', () => {
    const body = '- **blocked by:** #2 #2\n> BLOCKED BY #1 #4';
    expect(parseBlockedByLines(body, 'me/app', 1)).toEqual([
      { repo: 'me/app', number: 2 },
      { repo: 'me/app', number: 4 },
    ]);
  });

  it('行頭以外の "blocked by" は拾わない', () => {
    expect(parseBlockedByLines('this is not blocked by #3', 'me/app', 1)).toEqual([]);
  });
});

describe('extractGoalSection', () => {
  it('## ゴール から次の同レベル見出しまで', () => {
    const body = '## 背景\nx\n## ゴール\n- A できる\n### 詳細\nB\n## 補足\nC';
    expect(extractGoalSection(body)).toBe('- A できる\n### 詳細\nB');
  });

  it('無ければ null', () => {
    expect(extractGoalSection('## 背景\nx')).toBeNull();
    expect(extractGoalSection('## ゴール\n\n## 次')).toBeNull();
  });
});

describe('splitLinks / isAllowedExternalUrl', () => {
  it('https の URL だけをリンクにし、末尾の句読点は外す', () => {
    expect(splitLinks('見て https://example.com/a. と http://x.test')).toEqual([
      { kind: 'text', text: '見て ' },
      { kind: 'link', url: 'https://example.com/a' },
      { kind: 'text', text: '. と http://x.test' },
    ]);
  });

  it('https 以外は許可しない', () => {
    expect(isAllowedExternalUrl('https://github.com')).toBe(true);
    expect(isAllowedExternalUrl('http://github.com')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedExternalUrl('not a url')).toBe(false);
  });
});

describe('REPO_NAME_RE', () => {
  it('owner/name 形式のみ', () => {
    expect(REPO_NAME_RE.test('me/app')).toBe(true);
    expect(REPO_NAME_RE.test('me/app.js')).toBe(true);
    expect(REPO_NAME_RE.test('me')).toBe(false);
    expect(REPO_NAME_RE.test('me/app; rm -rf /')).toBe(false);
    expect(REPO_NAME_RE.test('--repo=x/y')).toBe(false);
  });
});
