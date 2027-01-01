// 受け入れテスト: AI エージェント向け naniyaru CLI スキル（docs/cli-skill/acceptance.md の AC-1〜AC-6）
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCliArgs } from '../../../src/cli/args';
import { isStage } from '../../../src/shared/task';
import { STAGES } from '../../../src/shared/types';

const ROOT_DIR = path.resolve(__dirname, '../../..');
const SKILL_PATH = path.join(ROOT_DIR, 'resources/skills/naniyaru/SKILL.md');
const BUILDER_CONFIG_PATH = path.join(ROOT_DIR, 'electron-builder.yml');
const README_PATH = path.join(ROOT_DIR, 'README.md');
const DEV_SKILLS_DIR = path.join(ROOT_DIR, '.claude/skills');
const CLI_ARGS_PATH = path.join(ROOT_DIR, 'src/cli/args.ts');
const CLI_RUN_PATH = path.join(ROOT_DIR, 'src/cli/run.ts');

const JAPANESE_CHAR_RE = /[ぁ-んァ-ヶ一-龠]/;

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

interface CliSpec {
  globalOptions: Set<string>;
  valueOptions: Set<string>;
  allOptions: Set<string>;
  topLevelOptions: Map<string, Set<string>>;
  subcommandOptions: Map<string, Map<string, Set<string>>>;
}

function extractOptionStrings(text: string): Set<string> {
  const result = new Set<string>();
  const optRe = /'(--[a-z][a-z-]*|-h|-v)'/g;
  let m: RegExpExecArray | null;
  while ((m = optRe.exec(text)) !== null) {
    const opt = m[1];
    if (opt !== undefined) result.add(opt);
  }
  return result;
}

function extractUnquotedOptionStrings(text: string): Set<string> {
  const result = new Set<string>();
  const optRe = /(?:^|[\s,])(--[a-z][a-z-]*|-h|-v)(?=[\s,]|$)/gm;
  let m: RegExpExecArray | null;
  while ((m = optRe.exec(text)) !== null) {
    const opt = m[1];
    if (opt !== undefined) result.add(opt);
  }
  return result;
}

function extractSubcommandMap(fnBody: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  const caseRe = /case '([a-z][a-z-]*)':/g;
  const matches: Array<{ name: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = caseRe.exec(fnBody)) !== null) {
    const name = m[1];
    if (name !== undefined) {
      matches.push({ name, index: m.index });
    }
  }

  for (let i = 0; i < matches.length; i += 1) {
    const entry = matches[i];
    if (entry === undefined) continue;
    const nextEntry = matches[i + 1];
    const sliceEnd = nextEntry !== undefined ? nextEntry.index : fnBody.length;
    const caseBody = fnBody.slice(entry.index, sliceEnd);
    const allowedMatch = /validateAllowedOptions\(\s*options,\s*new Set\(\[([\s\S]*?)\]\)/.exec(
      caseBody,
    );
    const opts = allowedMatch !== null ? extractOptionStrings(allowedMatch[1] ?? '') : new Set<string>();
    map.set(entry.name, opts);
  }

  return map;
}

function sliceBetween(text: string, startMarker: string, endMarker: string): string {
  const start = text.indexOf(startMarker);
  if (start === -1) return '';
  const end = text.indexOf(endMarker, start + startMarker.length);
  return end === -1 ? text.slice(start) : text.slice(start, end);
}

function extractCliSpec(): CliSpec {
  const src = fs.readFileSync(CLI_ARGS_PATH, 'utf8');
  const globalHelpSection = sliceBetween(src, 'Global Options:', 'Examples:');
  const globalOptions = extractUnquotedOptionStrings(globalHelpSection);
  const valueOptionsBlock = sliceBetween(src, 'const VALUE_OPTIONS = new Set([', ']);');
  const valueOptions = extractOptionStrings(valueOptionsBlock);
  const allOptions = extractOptionStrings(src);

  const topLevelOptions = new Map<string, Set<string>>();
  topLevelOptions.set('status', new Set<string>());
  const reloadBlock = sliceBetween(src, "if (group === 'reload')", "if (group === 'project')");
  const reloadAllowed = /validateAllowedOptions\(\s*scanned\.options,\s*new Set\(\[([\s\S]*?)\]\)/.exec(
    reloadBlock,
  );
  topLevelOptions.set(
    'reload',
    reloadAllowed !== null ? extractOptionStrings(reloadAllowed[1] ?? '') : new Set<string>(),
  );

  const projectBody = sliceBetween(
    src,
    'function parseProjectCommand(',
    'function parseTaskCommand(',
  );
  const taskBody = sliceBetween(src, 'function parseTaskCommand(', 'function parseTaskUrlCommand(');
  const taskUrlBody = sliceBetween(src, 'function parseTaskUrlCommand(', 'export function needsStdin(');

  const subcommandOptions = new Map<string, Map<string, Set<string>>>();
  subcommandOptions.set('project', extractSubcommandMap(projectBody));
  subcommandOptions.set('task', extractSubcommandMap(taskBody));
  subcommandOptions.set('task url', extractSubcommandMap(taskUrlBody));

  return { globalOptions, valueOptions, allOptions, topLevelOptions, subcommandOptions };
}

function extractCliEnvVars(): Set<string> {
  const envVars = new Set<string>();
  for (const filePath of [CLI_ARGS_PATH, CLI_RUN_PATH]) {
    const src = fs.readFileSync(filePath, 'utf8');
    const matches = src.match(/\bNANIYARU_[A-Z0-9_]+\b/g) ?? [];
    for (const name of matches) {
      envVars.add(name);
    }
  }
  return envVars;
}

function hasPathEntry(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

function splitOptionToken(token: string): { name: string; inlineValue?: string } {
  const eqIndex = token.indexOf('=');
  if (eqIndex === -1) return { name: token };
  return { name: token.slice(0, eqIndex), inlineValue: token.slice(eqIndex + 1) };
}

function validateOptionTokens(
  code: string,
  tokens: readonly string[],
  startIndex: number,
  allowedOptions: ReadonlySet<string>,
  valueOptions: ReadonlySet<string>,
): void {
  for (let i = startIndex; i < tokens.length; i += 1) {
    const tok = tokens[i] ?? '';
    if (!tok.startsWith('-')) continue;
    const { name, inlineValue } = splitOptionToken(tok);
    expect(allowedOptions.has(name), `不正なオプション (${code}): ${name}`).toBe(true);
    if (inlineValue !== undefined) {
      expect(valueOptions.has(name), `値を取らないオプションに = が付いています (${code}): ${tok}`).toBe(
        true,
      );
    }
    if (name === '--format') {
      const value = inlineValue ?? tokens[i + 1];
      if (value !== undefined) {
        const isPlaceholder = value.startsWith('<') && value.endsWith('>');
        expect(
          isPlaceholder || value === 'json' || value === 'text',
          `不正な --format 値 (${code}): ${value}`,
        ).toBe(true);
      }
    }
  }
}

function listEntriesRecursively(dir: string, visitedRealDirs: Set<string> = new Set()): string[] {
  if (!fs.existsSync(dir)) return [];
  const realDir = fs.realpathSync(dir);
  if (visitedRealDirs.has(realDir)) return [];
  visitedRealDirs.add(realDir);

  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listEntriesRecursively(fullPath, visitedRealDirs));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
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

// ADR-0063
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

// ADR-0063
describe('AC-2: electron-builder.yml の extraResources 設定', (): void => {
  it('resources/skills → skills が追加され、既存の resources/cli → cli も維持されている', (): void => {
    const yamlText = fs.readFileSync(BUILDER_CONFIG_PATH, 'utf8');
    const entries = parseExtraResources(yamlText);
    expect(entries).toContainEqual({ from: 'resources/skills', to: 'skills' });
    expect(entries).toContainEqual({ from: 'resources/cli', to: 'cli' });
  });
});

// ADR-0063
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
    expect(body).toMatch(/(同じ|同一|属する)プロジェクト/);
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

// ADR-0063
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
    const spec = extractCliSpec();
    expect(spec.globalOptions.has('--data-dir')).toBe(true);
    expect(spec.globalOptions.has('--format')).toBe(true);
    expect(spec.globalOptions.has('--no-notify')).toBe(true);
    const cliEnvVars = extractCliEnvVars();
    const inlineCodes = extractInlineCodes(content);

    for (const code of inlineCodes) {
      if (code.startsWith('naniyaru ')) continue;

      if (/^--[a-z][a-z-]*(\s|=|$)/.test(code)) {
        const tokens = tokenizeCommand(code);
        validateOptionTokens(code, tokens, 0, spec.allOptions, spec.valueOptions);
        continue;
      }

      if (/^(project|task|reload|status)(\s|$)/.test(code)) {
        const tokens = tokenizeCommand(code);
        const cmd = tokens[0] ?? '';
        let allowedOptions: Set<string>;
        let optionStartIndex = 1;

        if (cmd === 'status' || cmd === 'reload') {
          const topOpts = spec.topLevelOptions.get(cmd);
          expect(topOpts, `未知のコマンド: ${cmd}`).toBeDefined();
          allowedOptions = topOpts ?? new Set<string>();
        } else {
          const sub = tokens[1] ?? '';
          if (cmd === 'task' && sub === 'url') {
            const urlSub = tokens[2];
            const urlMap = spec.subcommandOptions.get('task url');
            if (urlSub === undefined || urlSub.startsWith('-')) {
              allowedOptions = new Set<string>();
              optionStartIndex = 2;
            } else {
              const urlOpts = urlMap?.get(urlSub);
              expect(urlOpts, `未知の task url サブコマンド (${code}): ${urlSub}`).toBeDefined();
              allowedOptions = urlOpts ?? new Set<string>();
              optionStartIndex = 3;
            }
          } else {
            const subMap = spec.subcommandOptions.get(cmd);
            const subOpts = subMap?.get(sub);
            expect(subOpts, `未知のサブコマンド (${code}): ${cmd} ${sub}`).toBeDefined();
            allowedOptions = subOpts ?? new Set<string>();
            optionStartIndex = 2;
          }
        }

        const combinedOptions = new Set<string>([...allowedOptions, ...spec.globalOptions]);
        validateOptionTokens(code, tokens, optionStartIndex, combinedOptions, spec.valueOptions);
      }
    }

    for (const stage of STAGES) {
      expect(isStage(stage)).toBe(true);
      expect(content).toContain(stage);
    }

    const envMatches = content.match(/\bNANIYARU_[A-Z0-9_]+\b/g) ?? [];
    expect(envMatches).toContain('NANIYARU_PROJECT');
    for (const envName of envMatches) {
      expect(cliEnvVars.has(envName), `現行 CLI が参照しない環境変数: ${envName}`).toBe(true);
    }
  });
});

// ADR-0063
describe('AC-5: SKILL.md の行数・ハードコード制限と配置分離', (): void => {
  it('総行数が 150 行以内、メモ文字数上限のハードコードなし、.claude/skills/ から分離されている', (): void => {
    const content = readSkillFile();
    const skillRealPath = fs.realpathSync(SKILL_PATH);
    const skillDirRealPath = path.dirname(skillRealPath);
    const lines = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    expect(lines.length).toBeLessThanOrEqual(150);

    expect(content).not.toMatch(/20000|20,000|20_000|2\s*万/);
    expect(hasPathEntry(path.join(DEV_SKILLS_DIR, 'naniyaru'))).toBe(false);

    const visitedDirs = new Set<string>();
    const queue = listEntriesRecursively(DEV_SKILLS_DIR, visitedDirs);
    while (queue.length > 0) {
      const devEntry = queue.pop();
      if (devEntry === undefined) continue;
      let devRealPath: string;
      try {
        devRealPath = fs.realpathSync(devEntry);
      } catch (err: unknown) {
        if (err instanceof Error && 'code' in err && (err.code === 'ENOENT' || err.code === 'ELOOP')) {
          // 壊れた・循環した symlink は SKILL.md と同一実体ではない
          continue;
        }
        throw err;
      }
      expect(devRealPath, `SKILL.md を指すエントリが存在: ${devEntry}`).not.toBe(skillRealPath);
      const devStat = fs.statSync(devRealPath);
      if (devStat.isDirectory()) {
        const dirPrefix = devRealPath.endsWith(path.sep) ? devRealPath : devRealPath + path.sep;
        expect(
          devRealPath === skillDirRealPath || skillRealPath.startsWith(dirPrefix),
          `SKILL.md の親ディレクトリを指す symlink が存在: ${devEntry}`,
        ).toBe(false);
        if (!visitedDirs.has(devRealPath)) {
          queue.push(...listEntriesRecursively(devRealPath, visitedDirs));
        }
      } else if (devStat.isFile()) {
        const devContent = fs.readFileSync(devRealPath, 'utf8');
        expect(devContent, `同一内容のファイルが存在: ${devEntry}`).not.toBe(content);
      }
    }
  });
});

// ADR-0063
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
