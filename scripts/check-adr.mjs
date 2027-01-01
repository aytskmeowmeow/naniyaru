import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ADR_FILE_RE = /^(\d{4})-.*\.md$/;
const TEST_FIELD_RE = /^- テスト:(.*)$/;
const TEST_UNCREATED_PREFIX = '- テスト: 未作成';
const ADR_REF_RE = /\bADR-(\d{4})\b/g;

function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

const BACKTICK_TOKEN_RE = /`([^`\n]+)`/g;
const TEST_REF_RE = /^(describe|it)\((['"])((?:(?!\2).)*)\2\)$/;
const TEST_FILE_RE = /\.test\.(ts|tsx|mjs)$/;
const NAME_QUOTES = ["'", '"', '`'];
// 名指しの書き間違い（`describe ('a')`・`test('a')`・`it.each(…)`・`describe('a', …)` など、呼び出しの形のもの）を拾う。
// `it.each` だけの言及や `it renders` のような裸の名前は拾わない
const REF_LIKE_RE = /^(describe|it|test)(\.\w+)*\s*\(/;
// describe の中を走査するときに呼び出しの行とみなす形（`it.each(` `describe.skip(` `test(` を含む）
const CALL_LINE_RE = /^(describe|it|test)(\.\w+)*\(/;

/**
 * 行に含まれる ADR ID の集合を返す。
 * @param {string} text
 * @returns {Set<string>}
 */
function adrIdsIn(text) {
  const ids = new Set();
  const re = new RegExp(ADR_REF_RE.source, 'g');
  let m;
  while ((m = re.exec(text)) !== null) ids.add(`ADR-${m[1]}`);
  return ids;
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

/**
 * describe / it の行（直前に続く `//` コメントの行を含む）に、その ADR の ID があるか。
 * @param {string[]} lines
 * @param {number} index describe / it の行の位置
 * @param {string} adrId
 * @returns {boolean}
 */
function callHasAdrId(lines, index, adrId) {
  if (adrIdsIn(lines[index]).has(adrId)) return true;
  for (let j = index - 1; j >= 0 && lines[j].trimStart().startsWith('//'); j--) {
    if (adrIdsIn(lines[j]).has(adrId)) return true;
  }
  return false;
}

/**
 * 名指しが describe のとき、その中の describe / it のどれかに ID があるか。
 * 中は、describe の行の次の行から、describe の行と同じか浅い字下げで `}`（閉じ）・呼び出し・`//` で
 * 始まる行の手前まで。空行やテンプレートリテラルの中の行では止まらない。1 行の describe の中は空とする。
 * @param {string[]} lines
 * @param {number} index describe の行の位置
 * @param {string} adrId
 * @returns {boolean}
 */
function describeBodyHasAdrId(lines, index, adrId) {
  const indent = indentOf(lines[index]);
  if (lines[index].trimEnd().endsWith('});')) return false;
  for (let k = index + 1; k < lines.length; k++) {
    const trimmed = lines[k].trimStart();
    const isBoundary =
      trimmed.startsWith('}') || CALL_LINE_RE.test(trimmed) || trimmed.startsWith('//');
    if (indentOf(lines[k]) <= indent && trimmed !== '' && isBoundary) return false;
    if (CALL_LINE_RE.test(trimmed) && callHasAdrId(lines, k, adrId)) return true;
  }
  return false;
}

/**
 * ADR のテスト欄が名指ししたテスト（`<file>` の `describe('…')` / `it('…')`）に、テスト側の ADR の ID があるかを調べる。
 * @param {object} args
 * @param {string} args.rootDir
 * @param {string} args.location エラーの場所（`<ADR のパス>:<行>`）
 * @param {string} args.adrId
 * @param {string} args.body テスト欄の本文
 * @param {Map<string, string[] | null>} args.fileCache
 * @param {string[]} args.errors
 * @returns {void}
 */
function checkTestRefs({ rootDir, location, adrId, body, fileCache, errors }) {
  let currentFile = null;
  BACKTICK_TOKEN_RE.lastIndex = 0;
  let tokenMatch;
  while ((tokenMatch = BACKTICK_TOKEN_RE.exec(body)) !== null) {
    const token = tokenMatch[1];
    if (TEST_FILE_RE.test(token)) {
      currentFile = token;
      continue;
    }
    const ref = TEST_REF_RE.exec(token);
    if (!ref) {
      if (REF_LIKE_RE.test(token)) {
        errors.push(
          `${location} テスト欄の \`${token}\` は名指しの形になっていません。` +
            '形が違う名指しは照合されず、テスト側の ADR の ID を確かめられないため、' +
            "1 つのバッククォートに 1 つずつ `describe('<名前>')` か `it('<名前>')` の形で書いてください" +
            `（名前に ' を含むときは "<名前>" で囲む）。(規約: ny-adr)`,
        );
      }
      continue;
    }
    const kind = ref[1];
    const name = ref[3];

    if (currentFile === null) {
      errors.push(
        `${location} テスト欄の \`${token}\` の前にテストファイルのパスがありません。` +
          'どのファイルのテストか分からず照合できないため、名指しの前に「`<テストファイルのパス>` の」を書いてください。(規約: ny-adr)',
      );
      continue;
    }

    if (!fileCache.has(currentFile)) {
      const fullPath = path.join(rootDir, currentFile);
      const exists = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
      fileCache.set(currentFile, exists ? fs.readFileSync(fullPath, 'utf8').split(/\r?\n/) : null);
    }
    const lines = fileCache.get(currentFile);
    if (!lines) {
      errors.push(
        `${location} テスト欄が名指ししたテストファイル ${currentFile} がありません。` +
          'テスト欄が実在しないテストを指していると、ADR を確かめるとき・無効にするときに辿れないため、' +
          'テスト欄のパスを今のテストファイルのパスに直してください。(規約: ny-adr)',
      );
      continue;
    }

    const heads = NAME_QUOTES.map((q) => `${kind}(${q}${name}${q}`);
    const matches = [];
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trimStart();
      if (heads.some((head) => trimmed.startsWith(head))) matches.push(i);
    }
    if (matches.length === 0) {
      const otherKind = kind === 'describe' ? 'it' : 'describe';
      const otherHeads = NAME_QUOTES.map((q) => `${otherKind}(${q}${name}${q}`);
      const hasOtherKind = lines.some((line) =>
        otherHeads.some((head) => line.trimStart().startsWith(head)),
      );
      const hint = hasOtherKind ? `（同じ名前の \`${otherKind}('${name}')\` ならあります）` : '';
      errors.push(
        `${location} ${currentFile} に \`${token}\` がありません${hint}。` +
          'テスト欄が実在しないテストを指していると、ADR を確かめるとき・無効にするときに辿れないため、' +
          `テスト欄の名指しを今の describe / it の名前とパスに直してください。` +
          'テストが無くなったのなら、テスト欄を「- テスト: 未作成（一部）」か「- テスト: 未作成」に直してください。(規約: ny-adr)',
      );
      continue;
    }

    const ok = matches.some(
      (i) =>
        callHasAdrId(lines, i, adrId) ||
        (kind === 'describe' && describeBodyHasAdrId(lines, i, adrId)),
    );
    if (!ok) {
      const where = kind === 'describe' ? 'その describe（または中の describe / it）' : 'その it ';
      errors.push(
        `${location} ${currentFile} の \`${token}\` に ${adrId} がありません。` +
          `ADR を無効にするとき git grep ${adrId} で関係するテストを見つけられるようにするため、` +
          `${where}の直前に「// ${adrId}」を足すか、名前に ${adrId} を入れてください。(規約: ny-adr)`,
      );
    }
  }
}

function walkTsFiles(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
      out.push(full);
    }
  }
}

/**
 * docs/adr/active/ のテスト欄表記、テスト欄が名指ししたテストのテスト側の ADR ID、
 * src/ と tests/ 内の ADR-xxxx 参照の整合を検査する。
 * @param {string} rootDir リポジトリルート
 * @returns {string[]} エラーメッセージ一覧（空なら違反なし）
 */
export function checkAdrConsistency(rootDir) {
  const errors = [];
  const activeDir = path.join(rootDir, 'docs', 'adr', 'active');
  const activeIds = new Set();
  const fileCache = new Map();

  if (fs.existsSync(activeDir)) {
    const entries = fs
      .readdirSync(activeDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const match = ADR_FILE_RE.exec(entry.name);
      if (!match) continue;
      const adrId = `ADR-${match[1]}`;
      activeIds.add(adrId);

      const fullPath = path.join(activeDir, entry.name);
      const relPath = toPosixPath(path.relative(rootDir, fullPath));
      const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        // 最初のレベル 2 見出し（## 決定 など）以降はヘッダ領域ではない
        if (lines[i].startsWith('## ')) break;
        const testMatch = TEST_FIELD_RE.exec(lines[i]);
        if (!testMatch) continue;

        let body = testMatch[1];
        let next = i + 1;
        while (next < lines.length && /^\s+/.test(lines[next]) && lines[next].trim() !== '') {
          body += `\n${lines[next]}`;
          next++;
        }

        if (body.includes('未作成') && !lines[i].startsWith(TEST_UNCREATED_PREFIX)) {
          errors.push(
            `${relPath}:${i + 1} - テスト欄に「未作成」が含まれていますが先頭が「- テスト: 未作成」で始まっていません。` +
              '未作成テストの一覧検索（git grep -l "テスト: 未作成" docs/adr/active）から漏れるのを防ぐため、' +
              '一部でも未作成を含む場合は先頭を「- テスト: 未作成（一部）」または「- テスト: 未作成」に直してください。(規約: ny-adr)',
          );
        }
        checkTestRefs({ rootDir, location: `${relPath}:${i + 1}`, adrId, body, fileCache, errors });
        i = next - 1;
      }
    }
  }

  const tsFiles = [];
  walkTsFiles(path.join(rootDir, 'src'), tsFiles);
  walkTsFiles(path.join(rootDir, 'tests'), tsFiles);
  tsFiles.sort();

  for (const fullPath of tsFiles) {
    const relPath = toPosixPath(path.relative(rootDir, fullPath));
    const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      ADR_REF_RE.lastIndex = 0;
      let m;
      while ((m = ADR_REF_RE.exec(lines[i])) !== null) {
        const refId = `ADR-${m[1]}`;
        if (!activeIds.has(refId)) {
          errors.push(
            `${relPath}:${i + 1} ${refId} は docs/adr/active/ に存在しない（無効または未登録の）ADR を参照しています。` +
              '無効になった ADR や誤記の参照を残さないため、docs/adr/active/README.md を確認して有効な ADR ID に更新するか不要な参照を削除してください。(規約: ny-adr)',
          );
        }
      }
    }
  }

  return errors;
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile)) {
  const rootDir = path.resolve(path.dirname(currentFile), '..');
  const errors = checkAdrConsistency(rootDir);
  if (errors.length > 0) {
    for (const msg of errors) {
      process.stderr.write(`${msg}\n`);
    }
    process.exitCode = 1;
  }
}
