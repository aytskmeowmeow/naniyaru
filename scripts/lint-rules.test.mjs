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
    expect(
      ruleIds.filter((id) => id === '@typescript-eslint/explicit-function-return-type'),
    ).toHaveLength(2);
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

describe('ESLint: local/require-disable-description', () => {
  it('理由なしの eslint-disable 系コメント（空理由・空白のみ・* のみ・区切りなし）をエラーにする', async () => {
    const cases = [
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any\nexport const a = 1;\n',
      '// eslint-disable-line no-console\n',
      '/* eslint-disable no-console */\n/* eslint-enable no-console */\n',
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any --\nexport const b = 1;\n',
      '// eslint-disable-next-line @typescript-eslint/no-explicit-any --   \nexport const c = 1;\n',
      '/* eslint-disable no-console -- *** */\n/* eslint-enable no-console */\n',
      '/* eslint-disable no-console --\n * \n */\n/* eslint-enable no-console */\n',
      '// eslint-disable-next-line no-console --理由\nexport const d = 1;\n',
      '// eslint-disable-next-line no-console --- 理由\nexport const e = 1;\n',
      '// eslint-disable-next-line no-console --- 理由 -- 補足\nexport const f = 1;\n',
      '// eslint-disable-next-line no-console -- ---\nexport const g = 1;\n',
      '// eslint-disable-next-line no-console 理由だけ書いた\nexport const h = 1;\n',
    ];

    for (const code of cases) {
      const messages = await lintTs(code);
      const matched = messages.filter((m) => m.ruleId === 'local/require-disable-description');
      expect(matched, `expected violation for:\n${code}`).toHaveLength(1);
      expect(matched[0]?.message).toContain('-- <理由>');
      expect(matched[0]?.message).toContain('ai-friendly-lint-rules');
    }
  });

  it('ルール名なしの裸ディレクティブおよび自ルール指定もエラーにする（重複なし）', async () => {
    const cases = [
      '/* eslint-disable */\nexport const a = 1;\n',
      'export const b = 1; // eslint-disable-line\n',
      '// eslint-disable-next-line local/require-disable-description\nexport const c = 1;\n',
      '/* eslint-disable local/require-disable-description */\nexport const d = 1;\n',
      '/* eslint-disable local/require-disable-description -- 理由あり */\n// eslint-disable-next-line no-console\nexport const e = 1;\n',
    ];

    for (const code of cases) {
      const messages = await lintTs(code);
      const matched = messages.filter((m) => m.ruleId === 'local/require-disable-description');
      expect(matched, `expected violation for:\n${code}`).toHaveLength(1);
    }
  });

  it('.mjs ファイルでも同様に理由なしの disable コメントをエラーにする', async () => {
    const messages = await lintTs(
      '// eslint-disable-next-line no-console\nconsole.log(1);\n',
      'scripts/__lint_sample__.mjs',
    );
    const matched = messages.filter((m) => m.ruleId === 'local/require-disable-description');
    expect(matched).toHaveLength(1);
  });

  it('理由付きの disable コメント・eslint-enable・通常コメント・文字列リテラルは許可する', async () => {
    const messages = await lintTs(
      [
        '// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- テスト用サンプル',
        'export const f = () => 1;',
        'export const g = 1; // eslint-disable-line no-console -- デバッグ出力用',
        '/* eslint-disable no-console -- CLI の標準出力制御のため */',
        '/* eslint-enable no-console */',
        '/* eslint-disable no-console --',
        ' * 複数行ブロックコメントの理由',
        ' */',
        '/* eslint-enable no-console */',
        '// ここでは eslint-disable を使わない',
        '// eslint-disable は原則使わない',
        "export const text = '// eslint-disable-next-line no-console';",
        'export const re = /eslint-disable-next-line no-console/;',
      ].join('\n'),
    );
    const matched = messages.filter((m) => m.ruleId === 'local/require-disable-description');
    expect(matched).toEqual([]);
  });

  it('processor に supportsAutofix: true を設定しているため他ルールの autofix が機能し続ける', async () => {
    const fixer = new ESLint({ cwd: ROOT_DIR, fix: true });
    const results = await fixer.lintText('export function f(): number { let x = 1; return x; }\n', {
      filePath: path.join(ROOT_DIR, 'src/shared/__lint_sample__.ts'),
    });
    expect(results[0]?.output).toContain('const x = 1;');
  });
});

describe('ESLint: tests/ への適用', () => {
  it('tests/ の下のファイルにも src/ と同じ型のルールが効く', async () => {
    const messages = await lintTs(
      [
        'export function f(v: unknown) {',
        '  return v as string;',
        '}',
        'export const a: any = 1;',
      ].join('\n'),
      'tests/acceptance/main/__lint_sample__.ts',
    );
    const ruleIds = messages.map((m) => m.ruleId);
    expect(ruleIds).toContain('@typescript-eslint/explicit-function-return-type');
    expect(ruleIds).toContain('@typescript-eslint/consistent-type-assertions');
    expect(ruleIds).toContain('@typescript-eslint/no-explicit-any');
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

  it('tests/ 内で active に存在しない ADR ID を参照していると検出する', () => {
    const dir = createTempRepo();
    fs.mkdirSync(path.join(dir, 'tests', 'acceptance', 'main'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'tests', 'acceptance', 'main', 'stale.acceptance.test.ts'),
      '// ADR-9999\n',
    );

    const errors = checkAdrConsistency(dir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('tests/acceptance/main/stale.acceptance.test.ts:1');
    expect(errors[0]).toContain('ADR-9999');
  });
});

/**
 * ADR-0010 のテスト欄と、src/shared/sample.test.ts を置いた一時リポジトリを作る。
 * @param {string} testField `- テスト:` の後ろの本文
 * @param {string[] | null} testLines テストファイルの行（null なら置かない）
 * @returns {string}
 */
function createRepoWithTestRef(testField, testLines) {
  const dir = createTempRepo();
  fs.writeFileSync(
    path.join(dir, 'docs', 'adr', 'active', '0010-sample.md'),
    `# ADR-0010. 名指し\n\n- テスト: ${testField}\n`,
  );
  fs.writeFileSync(
    path.join(dir, 'docs', 'adr', 'active', '0011-other.md'),
    '# ADR-0011. 別\n\n- テスト: 既存。\n',
  );
  if (testLines) {
    fs.writeFileSync(path.join(dir, 'src', 'shared', 'sample.test.ts'), testLines.join('\n'));
  }
  return dir;
}

describe('checkAdrConsistency: テスト欄が名指ししたテストのテスト側の ID', () => {
  const FILE = '`src/shared/sample.test.ts`';

  it.each([
    [
      '直前のコメントに ID がある',
      `${FILE} の \`describe('a')\``,
      ['// ADR-0010', "describe('a', () => {", '});'],
    ],
    [
      '名前に ID がある',
      `${FILE} の \`describe('a（ADR-0010）')\``,
      ["describe('a（ADR-0010）', () => {", '});'],
    ],
    [
      '続くコメントの行の 2 行目に ID がある',
      `${FILE} の \`describe('a')\``,
      ['// 説明', '// ADR-0010', "describe('a', () => {", '});'],
    ],
    [
      '字下げしたコメントに ID がある',
      `${FILE} の \`describe('b')\``,
      ["describe('a', () => {", '  // ADR-0010', "  describe('b', () => {", '  });', '});'],
    ],
    [
      'describe の中の it にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      ["describe('a', () => {", '  // ADR-0010', "  it('x', () => {});", '});'],
    ],
    [
      '中に空行がある describe の、空行の後の it にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      [
        "describe('a', () => {",
        "  it('x', () => {});",
        '',
        '  // ADR-0010',
        "  it('y', () => {});",
        '});',
      ],
    ],
    [
      '中に字下げ 0 の行を含むテンプレートリテラルがある describe の、その後の it にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      [
        "describe('a', () => {",
        "  it('x', () => {",
        '    const s = `',
        'echo hi',
        '`;',
        '  });',
        '  // ADR-0010',
        "  it('y', () => {});",
        '});',
      ],
    ],
    [
      '入れ子の奥の it にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      [
        "describe('a', () => {",
        "  describe('b', () => {",
        '    // ADR-0010',
        "    it('x', () => {});",
        '  });',
        '});',
      ],
    ],
    [
      '同じ名前が複数あり、1 つだけに ID がある',
      `${FILE} の \`it('x')\``,
      [
        "describe('a', () => {",
        "  it('x', () => {});",
        '});',
        "describe('b', () => {",
        '  // ADR-0010',
        "  it('x', () => {});",
        '});',
      ],
    ],
    [
      'テスト側の名前が " で書かれている',
      `${FILE} の \`it('x')\``,
      ['// ADR-0010', 'it("x", () => {});'],
    ],
    [
      'テスト側の名前がテンプレートリテラル',
      `${FILE} の \`it('x')\``,
      ['// ADR-0010', 'it(`x`, () => {});'],
    ],
    [
      'it の名指し',
      `${FILE} の \`it('x')\``,
      ["describe('a', () => {", '  // ADR-0010', "  it('x', () => {});", '});'],
    ],
    [
      'describe の中の it.each にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      [
        "describe('a', () => {",
        '  // ADR-0010',
        '  it.each([1])(',
        "    'x %s',",
        '    () => {},',
        '  );',
        '});',
      ],
    ],
    [
      '呼び出しの形でない `it.each` や裸の it の名前は名指しとして読まない',
      `${FILE} の \`describe('a')\`（\`it.each\` で回す、\`it renders\`）`,
      ['// ADR-0010', "describe('a', () => {", '});'],
    ],
  ])('OK: %s', (_label, testField, testLines) => {
    expect(checkAdrConsistency(createRepoWithTestRef(testField, testLines))).toEqual([]);
  });

  it.each([
    [
      'ID が無い',
      `${FILE} の \`describe('a')\``,
      ["describe('a', () => {", "  it('x', () => {});", '});'],
      'ADR-0010 がありません',
    ],
    [
      '別の ADR の ID だけがある',
      `${FILE} の \`describe('a')\``,
      ['// ADR-0011', "describe('a', () => {", '});'],
      'ADR-0010 がありません',
    ],
    [
      '外側の describe にだけ ID がある',
      `${FILE} の \`it('x')\``,
      ['// ADR-0010', "describe('a', () => {", "  it('x', () => {});", '});'],
      'ADR-0010 がありません',
    ],
    [
      '名指しした describe の後ろの別の describe / it にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      [
        "describe('a', () => {",
        "  it('x', () => {});",
        '});',
        '// ADR-0010',
        "describe('b', () => {",
        '});',
      ],
      'ADR-0010 がありません',
    ],
    [
      'it の名指しに、同じ名前の describe だけがある',
      `${FILE} の \`it('a')\``,
      ['// ADR-0010', "describe('a', () => {", '});'],
      "に `it('a')` がありません（同じ名前の `describe('a')` ならあります）",
    ],
    [
      '名指しした describe が `}));` で終わる 1 行で、後ろの describe にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      ["describe('a', () => it('x', () => {}));", '// ADR-0010', "describe('b', () => {", '});'],
      'ADR-0010 がありません',
    ],
    [
      '名指しした describe が 1 行で、後ろの describe にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      ["describe('a', () => {});", '// ADR-0010', "describe('b', () => {", '});'],
      'ADR-0010 がありません',
    ],
    [
      '名指しした describe の閉じが `}, 10_000);` の形で、後ろの describe にだけ ID がある',
      `${FILE} の \`describe('a')\``,
      [
        "describe('a', () => {",
        "  it('x', () => {});",
        '}, 10_000);',
        "describe('b', () => {",
        '  // ADR-0010',
        "  it('y', () => {});",
        '});',
      ],
      'ADR-0010 がありません',
    ],
    [
      '名指しの形が違う（空白入り）',
      `${FILE} の \`describe ('a')\``,
      ['// ADR-0010', "describe('a', () => {", '});'],
      'は名指しの形になっていません',
    ],
    [
      '名指しの形が違う（1 つのバッククォートに 2 つ）',
      `${FILE} の \`describe('a') の it('b')\``,
      ['// ADR-0010', "describe('a', () => {", '});'],
      'は名指しの形になっていません',
    ],
    [
      '名指しの形が違う（test）',
      `${FILE} の \`test('a')\``,
      ['// ADR-0010', "test('a', () => {});"],
      'は名指しの形になっていません',
    ],
    [
      'コメントと describe の間に空行がある',
      `${FILE} の \`describe('a')\``,
      ['// ADR-0010', '', "describe('a', () => {", '});'],
      'ADR-0010 がありません',
    ],
    [
      'テストファイルが無い',
      `${FILE} の \`describe('a')\``,
      null,
      'テストファイル src/shared/sample.test.ts がありません',
    ],
    [
      'その名前が無い',
      `${FILE} の \`describe('b')\``,
      ['// ADR-0010', "describe('a', () => {", '});'],
      'テスト欄を「- テスト: 未作成（一部）」か「- テスト: 未作成」に直してください',
    ],
    [
      '名指しの前にパスが無い',
      "`describe('a')`",
      ['// ADR-0010', "describe('a', () => {", '});'],
      'テストファイルのパスがありません',
    ],
    [
      '名前に同じ引用符を含む名指し',
      `${FILE} の \`it('it's')\``,
      ['// ADR-0010', 'it("it\'s", () => {});'],
      '名前に \' を含むときは "<名前>" で囲む',
    ],
  ])('エラー: %s', (_label, testField, testLines, expected) => {
    const errors = checkAdrConsistency(createRepoWithTestRef(testField, testLines));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('docs/adr/active/0010-sample.md:3');
    expect(errors[0]).toContain(expected);
    expect(errors[0]).toContain('ny-adr');
  });

  it('名指しごとに直前のテストファイルのパスで照合する', () => {
    const dir = createRepoWithTestRef(
      `${FILE} の \`describe('a')\`、\`src/shared/other.test.ts\` の \`describe('b')\``,
      ['// ADR-0010', "describe('a', () => {", '});'],
    );
    fs.writeFileSync(
      path.join(dir, 'src', 'shared', 'other.test.ts'),
      "describe('b', () => {\n});\n",
    );

    const errors = checkAdrConsistency(dir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      "src/shared/other.test.ts の `describe('b')` に ADR-0010 がありません",
    );
  });
});
