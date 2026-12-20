import { ESLint } from 'eslint';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkAdrConsistency } from './check-adr.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: ROOT_DIR });

async function lintTs(code, relPath = 'src/shared/__lint_sample__.ts') {
  const results = await eslint.lintText(code, { filePath: path.join(ROOT_DIR, relPath) });
  return results[0]?.messages ?? [];
}

describe('ESLint: @typescript-eslint/explicit-function-return-type', () => {
  it('戻り値型を省略した関数宣言・アロー関数代入をエラーにする', async () => {
    const messages = await lintTs(
      [
        'export function add(a: number, b: number) {',
        '  return a + b;',
        '}',
        'export const make = (x: number) => ({ x });',
      ].join('\n'),
    );
    const ruleIds = messages.map((m) => m.ruleId);
    expect(ruleIds.filter((id) => id === '@typescript-eslint/explicit-function-return-type')).toHaveLength(
      2,
    );
  });

  it('戻り値型を明示した関数と式としての短いコールバックは許可する', async () => {
    const messages = await lintTs(
      [
        'export function add(a: number, b: number): number {',
        '  return a + b;',
        '}',
        'export function pickNames(items: readonly { name: string }[]): string[] {',
        '  return items.map((item) => item.name);',
        '}',
      ].join('\n'),
    );
    expect(messages).toEqual([]);
  });
});

describe('ESLint: no-restricted-syntax (DOM クエリ型引数禁止)', () => {
  it('querySelector / querySelectorAll / closest に型引数を渡すとエラーにする', async () => {
    const messages = await lintTs(
      [
        'export function find(root: Document): void {',
        "  root.querySelector<HTMLInputElement>('input');",
        "  root.querySelectorAll<HTMLButtonElement>('button');",
        "  root.body.closest<HTMLElement>('.card');",
        '}',
      ].join('\n'),
      'src/renderer/src/__lint_sample__.ts',
    );
    const restricted = messages.filter((m) => m.ruleId === 'no-restricted-syntax');
    expect(restricted).toHaveLength(3);
    expect(restricted[0]?.message).toContain('instanceof');
    expect(restricted[0]?.message).toContain('ts-type-safety');
  });

  it('型引数なしの DOM クエリ＋instanceof や通常のジェネリック呼び出しは許可する', async () => {
    const messages = await lintTs(
      [
        'function identity<T>(v: T): T {',
        '  return v;',
        '}',
        'export function find(root: Document): HTMLButtonElement | null {',
        '  identity<string>("ok");',
        "  const el = root.querySelector('button');",
        '  return el instanceof HTMLButtonElement ? el : null;',
        '}',
      ].join('\n'),
      'src/renderer/src/__lint_sample__.ts',
    );
    expect(messages).toEqual([]);
  });
});

const tempDirs = [];

function createTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-adr-lint-'));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, 'docs', 'adr', 'active'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'shared'), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('checkAdrConsistency (scripts/check-adr.mjs)', () => {
  it('正常な ADR テスト欄と有効な ADR ID 参照は違反 0 件になる', () => {
    const dir = createTempRepo();
    fs.writeFileSync(
      path.join(dir, 'docs', 'adr', 'active', '0001-ok.md'),
      '# ADR-0001. テスト\n\n- テスト: 既存。確認済み\n',
    );
    fs.writeFileSync(
      path.join(dir, 'docs', 'adr', 'active', '0002-partial.md'),
      '# ADR-0002. 一部未作成\n\n- テスト: 未作成（一部）。既存あり、画面は未作成\n',
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'shared', 'sample.test.ts'),
      '// ADR-0001\n// ADR-0002\n',
    );

    expect(checkAdrConsistency(dir)).toEqual([]);
  });

  it('テスト欄に「未作成」を含むのに先頭が「- テスト: 未作成」でない ADR（空白揺れ・継続行含む）を検出する', () => {
    const dir = createTempRepo();
    fs.writeFileSync(
      path.join(dir, 'docs', 'adr', 'active', '0003-bad-header.md'),
      '# ADR-0003. 表記ミス\n\n- テスト: 既存（一部）。画面は未作成\n',
    );
    fs.writeFileSync(
      path.join(dir, 'docs', 'adr', 'active', '0004-bad-spacing.md'),
      '# ADR-0004. スペース揺れ\n\n- テスト:  未作成。\n',
    );
    fs.writeFileSync(
      path.join(dir, 'docs', 'adr', 'active', '0005-multiline.md'),
      '# ADR-0005. 複数行\n\n- テスト: 既存（一部）\n  - 未作成: 画面テスト\n',
    );
    fs.writeFileSync(
      path.join(dir, 'docs', 'adr', 'active', '0006-body-ignored.md'),
      '# ADR-0006. 本文の箇条書きは無視\n\n- テスト: 既存。\n\n## 決定\n\n- テスト: 本文に未作成と書いても無視\n',
    );

    const errors = checkAdrConsistency(dir);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('docs/adr/active/0003-bad-header.md:3');
    expect(errors[0]).toContain('未作成（一部）');
    expect(errors[0]).toContain('ny-adr');
    expect(errors[1]).toContain('docs/adr/active/0004-bad-spacing.md:3');
    expect(errors[2]).toContain('docs/adr/active/0005-multiline.md:3');
  });

  it('src/ 内で active に存在しない ADR ID を参照していると検出する', () => {
    const dir = createTempRepo();
    fs.writeFileSync(
      path.join(dir, 'docs', 'adr', 'active', '0048-valid.md'),
      '# ADR-0048. 有効\n\n- テスト: 既存。\n',
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'shared', 'stale.test.ts'),
      '// ADR-0011\n// ADR-0048\n// ADR-9999\n',
    );

    const errors = checkAdrConsistency(dir);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('src/shared/stale.test.ts:1');
    expect(errors[0]).toContain('ADR-0011');
    expect(errors[0]).toContain('ny-adr');
    expect(errors[1]).toContain('src/shared/stale.test.ts:3');
    expect(errors[1]).toContain('ADR-9999');
  });
});
