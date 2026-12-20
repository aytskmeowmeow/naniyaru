import { describe, expect, it } from 'vitest';
import {
  MAX_TASK_URL_LABEL_LENGTH,
  MAX_TASK_URL_LENGTH,
  parseTaskUrl,
  parseTaskUrlLabel,
} from './taskUrl';

describe('parseTaskUrl', () => {
  it('https:// の URL を前後空白 trim して受け付ける', () => {
    expect(parseTaskUrl('  https://example.com/docs/spec?id=1#top  ')).toEqual({
      ok: true,
      url: 'https://example.com/docs/spec?id=1#top',
    });
  });

  it('GitHub の Issue / PR URL も受け付ける', () => {
    expect(parseTaskUrl('https://github.com/owner/repo/issues/1')).toEqual({
      ok: true,
      url: 'https://github.com/owner/repo/issues/1',
    });
  });

  it('http:// や javascript: や空文字や不正 URL を拒否する', () => {
    expect(parseTaskUrl('http://example.com').ok).toBe(false);
    expect(parseTaskUrl('javascript:alert(1)').ok).toBe(false);
    expect(parseTaskUrl('   ').ok).toBe(false);
    expect(parseTaskUrl('not-a-url').ok).toBe(false);
  });

  it('2,000 文字以内は許可し、2,001 文字は拒否する', () => {
    const prefix = 'https://example.com/';
    const exact = prefix + 'a'.repeat(MAX_TASK_URL_LENGTH - prefix.length);
    const over = `${exact}b`;
    expect(parseTaskUrl(exact)).toEqual({ ok: true, url: exact });
    expect(parseTaskUrl(over).ok).toBe(false);
  });
});

describe('parseTaskUrlLabel', () => {
  it('空文字・空白のみは空文字として受け付ける', () => {
    expect(parseTaskUrlLabel('')).toEqual({ ok: true, label: '' });
    expect(parseTaskUrlLabel('   ')).toEqual({ ok: true, label: '' });
  });

  it('前後空白を trim し、100 文字（コードポイント数）以内を受け付ける', () => {
    const exact = 'a'.repeat(MAX_TASK_URL_LABEL_LENGTH);
    const over = 'a'.repeat(MAX_TASK_URL_LABEL_LENGTH + 1);
    const emojis = '📝'.repeat(MAX_TASK_URL_LABEL_LENGTH);
    expect(parseTaskUrlLabel(`  ${exact}  `)).toEqual({ ok: true, label: exact });
    expect(parseTaskUrlLabel(emojis)).toEqual({ ok: true, label: emojis });
    expect(parseTaskUrlLabel(over).ok).toBe(false);
  });
});
