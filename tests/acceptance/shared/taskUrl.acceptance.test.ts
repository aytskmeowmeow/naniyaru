// 受け入れテスト: 関連リンクのカードに出す文字（docs/task-links/acceptance.md の AC-12）
import { describe, expect, it } from 'vitest';
import { linkDisplayText } from '../../../src/shared/taskUrl';

// ADR-0051
describe('関連リンクの表示の文字（受け入れ）', () => {
  it('AC-12: ラベルがあればラベル、空ならホスト名（ポートなし・小文字）', () => {
    expect(linkDisplayText('https://www.notion.so/page-1?x=1', '仕様')).toBe('仕様');
    expect(linkDisplayText('https://www.notion.so/page-1?x=1', '')).toBe('www.notion.so');
    expect(linkDisplayText('https://Docs.Example.COM:8443/a', '')).toBe('docs.example.com');
  });
});
