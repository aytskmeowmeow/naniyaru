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
 * docs/adr/active/ のテスト欄表記と、src/ 内の ADR-xxxx 参照の整合を検査する。
 * @param {string} rootDir リポジトリルート
 * @returns {string[]} エラーメッセージ一覧（空なら違反なし）
 */
export function checkAdrConsistency(rootDir) {
  const errors = [];
  const activeDir = path.join(rootDir, 'docs', 'adr', 'active');
  const activeIds = new Set();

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
        i = next - 1;
      }
    }
  }

  const srcDir = path.join(rootDir, 'src');
  const tsFiles = [];
  walkTsFiles(srcDir, tsFiles);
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
