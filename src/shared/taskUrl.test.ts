import { describe, expect, it } from 'vitest';
import {
  linkDisplayText,
  MAX_TASK_URL_LABEL_LENGTH,
  MAX_TASK_URL_LENGTH,
  parseTaskUrlInput,
} from './taskUrl';

function httpsUrlOfLength(length: number): string {
  const prefix = 'https://example.com/';
  return prefix + 'a'.repeat(length - prefix.length);
}

// ADR-0050・ADR-0051
describe('parseTaskUrlInput', () => {
  it('前後の空白を除いた URL とラベルを返す（正規化はしない）', () => {
    expect(parseTaskUrlInput('  https://Example.com/a  ', '  メモ  ')).toEqual({
      ok: true,
      url: 'https://Example.com/a',
      label: 'メモ',
    });
  });

  it('ラベルは空でもよい', () => {
    expect(parseTaskUrlInput('https://example.com', '   ')).toEqual({
      ok: true,
      url: 'https://example.com',
      label: '',
    });
  });

  it.each(['http://example.com', 'ftp://example.com', 'example.com', 'https://', '', '   '])(
    'https の URL として解釈できない %j は url のエラーにする',
    (url) => {
      const r = parseTaskUrlInput(url, '');
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.field).toBe('url');
    },
  );

  it('URL は 2,000 文字まで（前後の空白を除いた長さ）', () => {
    expect(parseTaskUrlInput(` ${httpsUrlOfLength(MAX_TASK_URL_LENGTH)} `, '').ok).toBe(true);
    const r = parseTaskUrlInput(httpsUrlOfLength(MAX_TASK_URL_LENGTH + 1), '');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe('url');
  });

  it('ラベルは 100 文字まで（前後の空白を除いた長さ）', () => {
    const ok = 'あ'.repeat(MAX_TASK_URL_LABEL_LENGTH);
    expect(parseTaskUrlInput('https://example.com', ` ${ok} `).ok).toBe(true);
    const r = parseTaskUrlInput('https://example.com', ok + 'あ');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe('label');
  });

  it('URL とラベルの両方が不正なら URL を先に返す', () => {
    const r = parseTaskUrlInput('nope', 'a'.repeat(MAX_TASK_URL_LABEL_LENGTH + 1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe('url');
  });
});

// ADR-0051
describe('linkDisplayText', () => {
  it('ラベルがあればラベルを返す', () => {
    expect(linkDisplayText('https://example.com/a', '仕様')).toBe('仕様');
  });

  it('ラベルが空なら URL のホスト名を返す', () => {
    expect(linkDisplayText('https://www.notion.so/page/abc', '')).toBe('www.notion.so');
  });

  it('ホスト名はポートを含まず小文字になる', () => {
    expect(linkDisplayText('https://Example.COM:8443/path', '')).toBe('example.com');
  });

  it('解釈できない URL は URL の文字列をそのまま返す', () => {
    expect(linkDisplayText('not a url', '')).toBe('not a url');
  });
});
