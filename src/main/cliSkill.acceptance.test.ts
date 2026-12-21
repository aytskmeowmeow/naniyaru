// 受け入れテスト: AI エージェント向け naniyaru CLI スキル（docs/cli-skill/acceptance.md の AC-1〜AC-6）
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCliArgs } from '../cli/args';
import { isStage } from '../shared/task';
import { STAGES } from '../shared/types';

const ROOT_DIR = path.resolve(__dirname, '../..');
const SKILL_PATH = path.join(ROOT_DIR, 'resources/skills/naniyaru/SKILL.md');
const BUILDER_CONFIG_PATH = path.join(ROOT_DIR, 'electron-builder.yml');
const README_PATH = path.join(ROOT_DIR, 'README.md');
const DEV_SKILLS_DIR = path.join(ROOT_DIR, '.claude/skills');
const CLI_ARGS_PATH = path.join(ROOT_DIR, 'src/cli/args.ts');

const JAPANESE_CHAR_RE = /[ぁ-んァ-ヶ一-龠]/;
const ALLOWED_ENV_VARS = new Set<string>([
  'NANIYARU_DATA_DIR',
  'NANIYARU_FORMAT',
  'NANIYARU_PROJECT',
]);

interface ParsedFrontmatter {
  name: string;
  description: string;
  body: string;
}

interface ExtraResourceEntry {
  from: string;
  to: string;
}

function readSkillFile(): string {
  return fs.readFileSync(SKILL_PATH, 'utf8');
}

function parseFrontmatter(content: string): ParsedFrontmatter | null {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const endIndex = normalized.indexOf('\n---\n', 4);
  if (endIndex === -1) return null;

  const rawHeader = normalized.slice(4, endIndex);
  const body = normalized.slice(endIndex + 5);
  const lines = rawHeader.split('\n');

  let name = '';
  let description = '';
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.startsWith('name:')) {
      name = stripYamlQuotes(line.slice('name:'.length).trim());
      i += 1;
      continue;
    }
    if (line.startsWith('description:')) {
      const rest = line.slice('description:'.length).trim();
      if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
        const blockLines: string[] = [];
        i += 1;
        while (i < lines.length) {
          const next = lines[i] ?? '';
          if (next.startsWith(' ') || next.startsWith('\t') || next.trim() === '') {
            blockLines.push(next.replace(/^[ \t]{1,2}/, ''));
            i += 1;
          } else {
            break;
          }
        }
        description = blockLines.join('\n').trim();
        continue;
      }
      description = stripYamlQuotes(rest);
      i += 1;
      continue;
    }
    i += 1;
  }

  return { name, description, body };
}

function stripYamlQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseExtraResources(yamlText: string): ExtraResourceEntry[] {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const entries: ExtraResourceEntry[] = [];
  let inBlock = false;
  let current: Partial<ExtraResourceEntry> | null = null;

  const flushCurrent = (): void => {
    if (current && current.from !== undefined && current.to !== undefined) {
      entries.push({ from: current.from, to: current.to });
    }
    current = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    if (!inBlock) {
      if (trimmed === 'extraResources:') {
        inBlock = true;
      }
      continue;
    }

    const isIndented = rawLine.startsWith(' ') || rawLine.startsWith('\t');
    if (!isIndented) {
      flushCurrent();
      inBlock = false;
      continue;
    }

    if (trimmed.startsWith('- ')) {
      flushCurrent();
      current = {};
      const afterDash = trimmed.slice(2).trim();
      assignKeyValue(current, afterDash);
      continue;
    }

    if (current !== null) {
      assignKeyValue(current, trimmed);
    }
  }

  flushCurrent();
  return entries;
}

function assignKeyValue(target: Partial<ExtraResourceEntry>, text: string): void {
  if (text.startsWith('from:')) {
    target.from = stripYamlQuotes(text.slice('from:'.length).trim());
  } else if (text.startsWith('to:')) {
    target.to = stripYamlQuotes(text.slice('to:'.length).trim());
  }
}

function extractFencedCodeBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    blocks.push(match[1] ?? '');
  }
  return blocks;
}

function extractInlineCodes(markdown: string): string[] {
  const withoutFences = markdown.replace(/```[^\n]*\n[\s\S]*?```/g, '');
  const codes: string[] = [];
  const re = /`([^`\n]+)`/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(withoutFences)) !== null) {
    const value = (match[1] ?? '').trim();
    if (value !== '') codes.push(value);
  }
  return codes;
}

function tokenizeCommand(line: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? '';
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

function replacePlaceholders(tokens: readonly string[]): string[] {
  return tokens.map((token, index): string => {
    const prev = index > 0 ? tokens[index - 1] : undefined;
    if (token.startsWith('<') && token.endsWith('>')) {
      const inner = token.slice(1, -1).toLowerCase();
      if (prev === '--format') return 'json';
      if (inner === 'id' || inner.endsWith('-id')) return '1';
      if (inner === 'stage') return 'ready';
      return 'example';
    }
    return token;
  });
}

function extractCliAllowlist(): {
  commands: Set<string>;
  subcommands: Set<string>;
  options: Set<string>;
} {
  const src = fs.readFileSync(CLI_ARGS_PATH, 'utf8');
  const options = new Set<string>();
  const optRe = /'(--[a-z][a-z-]*|-h|-v)'/g;
  let m: RegExpExecArray | null;
  while ((m = optRe.exec(src)) !== null) {
    const opt = m[1];
    if (opt !== undefined) options.add(opt);
  }

  const commands = new Set<string>(['project', 'task', 'reload', 'status']);
  const subcommands = new Set<string>();
  const caseRe = /case '([a-z][a-z-]*)':/g;
  while ((m = caseRe.exec(src)) !== null) {
    const sub = m[1];
    if (sub !== undefined) subcommands.add(sub);
  }

  return { commands, subcommands, options };
}

function listFilesRecursively(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursively(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractCliSection(readme: string): string {
  const heading = '## CLI（naniyaru コマンド）';
  const start = readme.indexOf(heading);
  if (start === -1) return '';
  const nextSection = readme.indexOf('\n## ', start + heading.length);
  return nextSection === -1 ? readme.slice(start) : readme.slice(start, nextSection);
}

function extractSkillSubsection(cliSection: string): string {
  const marker = '/Applications/naniyaru.app/Contents/Resources/skills/naniyaru';
  const headingPositions: number[] = [];
  const re = /^### .*$/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cliSection)) !== null) {
    headingPositions.push(match.index);
  }

  for (let i = 0; i < headingPositions.length; i += 1) {
    const start = headingPositions[i] ?? 0;
    const end = headingPositions[i + 1] ?? cliSection.length;
    const block = cliSection.slice(start, end);
    if (block.includes(marker)) {
      return block;
    }
  }

  return '';
}

describe('AC-1: スキルファイルの配置と frontmatter・本文言語', (): void => {
  it('resources/skills/naniyaru/SKILL.md が存在し、frontmatter と日本語本文を持つ', (): void => {
    expect(fs.existsSync(SKILL_PATH)).toBe(true);
    const parsed = parseFrontmatter(readSkillFile());
    expect(parsed).not.toBeNull();
    expect(parsed?.name).toBe('naniyaru');
    expect(parsed?.description).toContain('TRIGGER');
    expect(parsed?.description).toContain('SKIP');
    expect(JAPANESE_CHAR_RE.test(parsed?.description ?? '')).toBe(true);
    expect((parsed?.body ?? '').trim().length).toBeGreaterThan(0);
    expect(JAPANESE_CHAR_RE.test(parsed?.body ?? '')).toBe(true);
  });
});

describe('AC-2: electron-builder.yml の extraResources 設定', (): void => {
  it('resources/skills → skills が追加され、既存の resources/cli → cli も維持されている', (): void => {
    const yamlText = fs.readFileSync(BUILDER_CONFIG_PATH, 'utf8');
    const entries = parseExtraResources(yamlText);
    expect(entries).toContainEqual({ from: 'resources/skills', to: 'skills' });
    expect(entries).toContainEqual({ from: 'resources/cli', to: 'cli' });
  });
});

describe('AC-3: SKILL.md 本文の必須要素・頻出コマンド例・ヘルプ委譲', (): void => {
  it('(a)〜(e) の必須キーワード・頻出コマンド例・--help 委譲をすべて含む', (): void => {
    const parsed = parseFrontmatter(readSkillFile());
    const body = parsed?.body ?? '';
    const codeBlocksText = extractFencedCodeBlocks(body).join('\n');

    // (a) 役割分担
    for (const term of ['naniyaru', 'gh', 'ローカル', 'Issue', 'PR', 'CI', 'レビュー']) {
      expect(body, `(a) 役割分担キーワード: ${term}`).toContain(term);
    }

    // (b) ドメイン制約
    for (const term of [
      ...STAGES,
      '上書き',
      '矛盾',
      'task complete',
      'プロジェクト',
      'https://',
      'NANIYARU_PROJECT',
      'git remote',
      '単一プロジェクト',
      'JSON',
      '自動',
      '通知',
      'reload --refresh',
    ]) {
      expect(body, `(b) ドメイン制約キーワード: ${term}`).toContain(term);
    }
    expect(body).toMatch(/0[〜～-]1/);
    expect(body).toMatch(/1\s*件まで/);
    expect(body).toMatch(/5\s*件/);

    // (c) 安全ルール
    for (const term of [
      '--append',
      'task show',
      'project delete --yes',
      'task memo --clear',
      'project remove-repo',
      'task complete',
    ]) {
      expect(body, `(c) 安全ルールキーワード: ${term}`).toContain(term);
    }

    // (d) 頻出コマンド例
    for (const snippet of [
      'naniyaru status',
      'naniyaru task list',
      'naniyaru task show',
      'naniyaru task create',
      'naniyaru task link-issue',
      'naniyaru task link-pr',
      'naniyaru task url add',
      'naniyaru task complete',
      'naniyaru reload --refresh',
    ]) {
      expect(codeBlocksText, `(d) 頻出コマンド例: ${snippet}`).toContain(snippet);
    }
    expect(codeBlocksText).toMatch(/naniyaru task memo[^\n]*--append/);

    // (e) --help への委譲
    for (const helpCmd of [
      'naniyaru --help',
      'naniyaru task --help',
      'naniyaru project --help',
      'naniyaru task url --help',
    ]) {
      expect(body, `(e) ヘルプ委譲: ${helpCmd}`).toContain(helpCmd);
    }
  });
});

describe('AC-4: SKILL.md 内のコマンド・オプション・ステージ値・環境変数名の現行 CLI 整合', (): void => {
  it('コードブロックとインラインの naniyaru コマンドがすべて parseCliArgs で解釈できる', (): void => {
    const content = readSkillFile();
    const fencedLines = extractFencedCodeBlocks(content)
      .flatMap((block): string[] => block.split('\n'))
      .map((line): string => line.trim())
      .filter((line): boolean => line.startsWith('naniyaru '));
    const inlineFullCmds = extractInlineCodes(content).filter((code): boolean =>
      code.startsWith('naniyaru '),
    );

    const allCmds = [...fencedLines, ...inlineFullCmds];
    expect(allCmds.length).toBeGreaterThanOrEqual(10);

    for (const cmdLine of allCmds) {
      const tokens = replacePlaceholders(tokenizeCommand(cmdLine));
      expect((): void => {
        const parsed = parseCliArgs(tokens.slice(1), {});
        if (parsed.command.kind === 'task-stage') {
          expect(isStage(parsed.command.stage), `不正なステージ値: ${parsed.command.stage}`).toBe(
            true,
          );
        }
        if (
          (parsed.command.kind === 'task-list' || parsed.command.kind === 'task-create') &&
          parsed.command.stage !== undefined
        ) {
          expect(isStage(parsed.command.stage), `不正なステージ値: ${parsed.command.stage}`).toBe(
            true,
          );
        }
      }, `コマンド解析失敗: ${cmdLine}`).not.toThrow();
    }
  });

  it('省略形インライン記述・ステージ値・NANIYARU_* 環境変数名が現行 CLI と一致する', (): void => {
    const content = readSkillFile();
    const allowlist = extractCliAllowlist();
    const inlineCodes = extractInlineCodes(content);

    for (const code of inlineCodes) {
      if (code.startsWith('naniyaru ')) continue;

      if (/^--[a-z][a-z-]*$/.test(code)) {
        expect(allowlist.options.has(code), `未知のオプション: ${code}`).toBe(true);
        continue;
      }

      if (/^(project|task|reload|status)(\s|$)/.test(code)) {
        const tokens = tokenizeCommand(code);
        const cmd = tokens[0] ?? '';
        expect(allowlist.commands.has(cmd), `未知のコマンド: ${cmd}`).toBe(true);
        for (let i = 1; i < tokens.length; i += 1) {
          const tok = tokens[i] ?? '';
          if (tok.startsWith('<') && tok.endsWith('>')) continue;
          if (tok.startsWith('--')) {
            expect(allowlist.options.has(tok), `未知のオプション (${code}): ${tok}`).toBe(true);
            continue;
          }
          if (tok.startsWith('-')) {
            expect(allowlist.options.has(tok), `未知のオプション (${code}): ${tok}`).toBe(true);
            continue;
          }
          expect(
            allowlist.subcommands.has(tok) || isStage(tok),
            `未知のサブコマンド/値 (${code}): ${tok}`,
          ).toBe(true);
        }
      }
    }

    for (const stage of STAGES) {
      expect(isStage(stage)).toBe(true);
      expect(content).toContain(stage);
    }

    const envMatches = content.match(/\bNANIYARU_[A-Z0-9_]+\b/g) ?? [];
    expect(envMatches).toContain('NANIYARU_PROJECT');
    for (const envName of envMatches) {
      expect(ALLOWED_ENV_VARS.has(envName), `未定義の環境変数: ${envName}`).toBe(true);
    }
  });
});

describe('AC-5: SKILL.md の行数・ハードコード制限と配置分離', (): void => {
  it('総行数が 150 行以内、メモ文字数上限のハードコードなし、.claude/skills/ から分離されている', (): void => {
    const content = readSkillFile();
    const lines = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    expect(lines.length).toBeLessThanOrEqual(150);

    expect(content).not.toMatch(/20000|20,000|20_000|2\s*万/);
    expect(fs.existsSync(path.join(DEV_SKILLS_DIR, 'naniyaru'))).toBe(false);

    for (const devFile of listFilesRecursively(DEV_SKILLS_DIR)) {
      const devContent = fs.readFileSync(devFile, 'utf8');
      expect(devContent, `同一内容のファイルが存在: ${devFile}`).not.toBe(content);
    }
  });
});

describe('AC-6: README.md のスキルセットアップ手順と自動アップデート追従', (): void => {
  it('CLI セクション内のスキル向け案内に symlink 手順と自動アップデート追従の説明がある', (): void => {
    const readme = fs.readFileSync(README_PATH, 'utf8');
    const cliSection = extractCliSection(readme);
    expect(cliSection.length).toBeGreaterThan(0);

    const skillBlock = extractSkillSubsection(cliSection);
    expect(skillBlock.length).toBeGreaterThan(0);
    expect(skillBlock).toContain('/Applications/naniyaru.app/Contents/Resources/skills/naniyaru');
    expect(skillBlock).toMatch(/ln\s+-s\w*\s+.*\/Applications\/naniyaru\.app\/Contents\/Resources\/skills\/naniyaru/);
    expect(skillBlock).toMatch(/~\/\.claude\/skills\/naniyaru|~\/\.agents\/skills\/naniyaru/);
    expect(skillBlock).toMatch(/Claude Code|Antigravity/);
    expect(skillBlock).toContain('自動アップデート');
    expect(skillBlock).toContain('追従');
  });
});
