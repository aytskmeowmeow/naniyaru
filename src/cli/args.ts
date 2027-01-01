import { STAGES } from '../shared/types';
import { CliError, type OutputFormat } from './types';

export interface GlobalOptions {
  dataDir?: string;
  format: OutputFormat;
  noNotify: boolean;
}

export type ParsedCommand =
  | { kind: 'help'; topic?: string }
  | { kind: 'version' }
  | { kind: 'status' }
  | { kind: 'reload'; refresh: boolean; project?: string }
  | { kind: 'project-list' }
  | { kind: 'project-show'; project?: string }
  | { kind: 'project-create'; name: string; repos: string[] }
  | { kind: 'project-rename'; project: string; newName: string }
  | { kind: 'project-add-repo'; project: string; repo: string }
  | { kind: 'project-remove-repo'; project: string; repo: string }
  | { kind: 'project-delete'; project: string; yes: boolean }
  | {
      kind: 'task-list';
      project?: string;
      allProjects: boolean;
      stage?: string;
      issue?: string;
      pr?: string;
      includeDone: boolean;
    }
  | { kind: 'task-show'; id: number; project?: string }
  | {
      kind: 'task-create';
      title: string;
      project?: string;
      stage?: string;
      issue?: string;
      pr?: string;
      memo?: string;
      memoStdin: boolean;
    }
  | { kind: 'task-rename'; id: number; title: string; project?: string }
  | { kind: 'task-stage'; id: number; stage: string; project?: string }
  | {
      kind: 'task-memo';
      id: number;
      text?: string;
      append: boolean;
      clear: boolean;
      stdin: boolean;
      project?: string;
    }
  | { kind: 'task-link-issue'; id: number; ref: string; replace: boolean; project?: string }
  | { kind: 'task-unlink-issue'; id: number; project?: string }
  | { kind: 'task-link-pr'; id: number; ref: string; replace: boolean; project?: string }
  | { kind: 'task-unlink-pr'; id: number; project?: string }
  | { kind: 'task-add-dependency'; id: number; dependsOnId: number; project?: string }
  | { kind: 'task-remove-dependency'; id: number; dependsOnId: number; project?: string }
  | { kind: 'task-complete'; id: number; project?: string }
  | { kind: 'task-url-list'; taskId: number; project?: string }
  | { kind: 'task-url-add'; taskId: number; url: string; label?: string; project?: string }
  | {
      kind: 'task-url-update';
      taskId: number;
      urlId: number;
      url?: string;
      label?: string;
      project?: string;
    }
  | { kind: 'task-url-remove'; taskId: number; urlId: number; project?: string };

export interface ParseResult {
  global: GlobalOptions;
  command: ParsedCommand;
}

const VALUE_OPTIONS = new Set([
  '--data-dir',
  '--format',
  '--project',
  '--repo',
  '--stage',
  '--issue',
  '--pr',
  '--memo',
  '--label',
  '--url',
]);

const FLAG_OPTIONS = new Set([
  '--no-notify',
  '-h',
  '--help',
  '-v',
  '--version',
  '--yes',
  '--all-projects',
  '--include-done',
  '--memo-stdin',
  '--append',
  '--clear',
  '--stdin',
  '--replace',
  '--refresh',
]);

interface OptionEntry {
  name: string;
  value?: string;
}

interface ScannedTokens {
  positionals: string[];
  options: OptionEntry[];
  help: boolean;
  version: boolean;
  dataDir?: string;
  formatRaw?: string;
  noNotify: boolean;
  scanError?: string;
}

function scanArgv(argv: readonly string[]): ScannedTokens {
  const positionals: string[] = [];
  const options: OptionEntry[] = [];
  let help = false;
  let version = false;
  let dataDir: string | undefined;
  let formatRaw: string | undefined;
  let noNotify = false;
  let scanError: string | undefined;
  let afterDoubleDash = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;

    if (afterDoubleDash) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!token.startsWith('-') || token === '-') {
      positionals.push(token);
      continue;
    }

    let name = token;
    let inlineValue: string | undefined;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        name = token.slice(0, eq);
        inlineValue = token.slice(eq + 1);
      }
    }

    if (name === '-h' || name === '--help') {
      if (inlineValue !== undefined) {
        if (scanError === undefined) scanError = `オプション ${name} は値を取りません`;
      } else {
        help = true;
      }
      continue;
    }
    if (name === '-v' || name === '--version') {
      if (inlineValue !== undefined) {
        if (scanError === undefined) scanError = `オプション ${name} は値を取りません`;
      } else {
        version = true;
      }
      continue;
    }
    if (name === '--no-notify') {
      if (inlineValue !== undefined && scanError === undefined) {
        scanError = `オプション ${name} は値を取りません`;
      }
      noNotify = true;
      continue;
    }
    if (VALUE_OPTIONS.has(name)) {
      let value: string;
      if (inlineValue !== undefined) {
        value = inlineValue;
      } else if (i + 1 < argv.length) {
        i += 1;
        value = argv[i] ?? '';
      } else {
        if (scanError === undefined) scanError = `オプション ${name} には値が必要です`;
        continue;
      }
      if (name === '--data-dir') {
        dataDir = value;
      } else if (name === '--format') {
        formatRaw = value;
      } else {
        options.push({ name, value });
      }
      continue;
    }
    if (FLAG_OPTIONS.has(name)) {
      if (inlineValue !== undefined && scanError === undefined) {
        scanError = `オプション ${name} は値を取りません`;
      }
      options.push({ name });
      continue;
    }
    if (scanError === undefined) {
      scanError = `未知のオプションです: ${token}`;
    }
  }

  return {
    positionals,
    options,
    help,
    version,
    dataDir,
    formatRaw,
    noNotify,
    scanError,
  };
}

function resolveFormat(
  formatRaw: string | undefined,
  envFormat: string | undefined,
): { ok: true; format: OutputFormat } | { ok: false; message: string } {
  const raw = formatRaw !== undefined ? formatRaw : envFormat !== '' ? envFormat : undefined;
  if (raw === undefined) return { ok: true, format: 'json' };
  if (raw === 'json' || raw === 'text') return { ok: true, format: raw };
  return {
    ok: false,
    message: `--format には json または text を指定してください（指定値: ${raw}）`,
  };
}

/** エラー整形用に、可能な範囲で出力形式を先取り解決する（不正なら json） */
export function detectOutputFormat(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): OutputFormat {
  const scanned = scanArgv(argv);
  const resolved = resolveFormat(scanned.formatRaw, env['NANIYARU_FORMAT']);
  return resolved.ok ? resolved.format : 'json';
}

function parsePositiveId(raw: string, label: string): number {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new CliError(
      'INVALID_ARGUMENT',
      `${label} は正の整数で指定してください（指定値: ${raw}）`,
    );
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new CliError('INVALID_ARGUMENT', `${label} が大きすぎます（指定値: ${raw}）`);
  }
  return n;
}

function validateAllowedOptions(
  options: readonly OptionEntry[],
  allowed: ReadonlySet<string>,
  multiAllowed: ReadonlySet<string> = new Set(),
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const opt of options) {
    if (!allowed.has(opt.name)) {
      throw new CliError('INVALID_ARGUMENT', `このコマンドではオプション ${opt.name} は使えません`);
    }
    const existing = map.get(opt.name);
    if (existing !== undefined && !multiAllowed.has(opt.name)) {
      throw new CliError('INVALID_ARGUMENT', `オプション ${opt.name} は複数回指定できません`);
    }
    const next = existing ?? [];
    next.push(opt.value ?? '1');
    map.set(opt.name, next);
  }
  return map;
}

function firstVal(map: ReadonlyMap<string, string[]>, name: string): string | undefined {
  return map.get(name)?.[0];
}

function hasFlag(map: ReadonlyMap<string, string[]>, name: string): boolean {
  return map.has(name);
}

function expectPositionalCount(
  args: readonly string[],
  min: number,
  max: number,
  usage: string,
): void {
  if (args.length < min || args.length > max) {
    throw new CliError('INVALID_ARGUMENT', `引数の数が正しくありません`, `使い方: ${usage}`);
  }
}

export function parseCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): ParseResult {
  const scanned = scanArgv(argv);

  // --help / -h は優先して終了コード 0 でヘルプを出す
  if (scanned.help) {
    const resolvedFormat = resolveFormat(scanned.formatRaw, env['NANIYARU_FORMAT']);
    const topic = scanned.positionals.slice(0, 2).join(' ') || undefined;
    return {
      global: {
        dataDir: scanned.dataDir,
        format: resolvedFormat.ok ? resolvedFormat.format : 'json',
        noNotify: scanned.noNotify,
      },
      command: { kind: 'help', topic },
    };
  }

  // -v / --version
  if (scanned.version) {
    const resolvedFormat = resolveFormat(scanned.formatRaw, env['NANIYARU_FORMAT']);
    return {
      global: {
        dataDir: scanned.dataDir,
        format: resolvedFormat.ok ? resolvedFormat.format : 'json',
        noNotify: scanned.noNotify,
      },
      command: { kind: 'version' },
    };
  }

  if (scanned.scanError !== undefined) {
    throw new CliError(
      'INVALID_ARGUMENT',
      scanned.scanError,
      '使い方は `naniyaru --help` を確認してください',
    );
  }

  if (scanned.dataDir !== undefined && scanned.dataDir.trim() === '') {
    throw new CliError('INVALID_ARGUMENT', '--data-dir には空でないパスを指定してください');
  }

  const formatResult = resolveFormat(scanned.formatRaw, env['NANIYARU_FORMAT']);
  if (!formatResult.ok) {
    throw new CliError('INVALID_ARGUMENT', formatResult.message);
  }

  const global: GlobalOptions = {
    dataDir: scanned.dataDir,
    format: formatResult.format,
    noNotify: scanned.noNotify,
  };

  const [group, sub, ...rest] = scanned.positionals;
  if (group === undefined) {
    throw new CliError(
      'INVALID_ARGUMENT',
      'コマンドを指定してください',
      '使い方は `naniyaru --help` を確認してください',
    );
  }

  if (group === 'status') {
    expectPositionalCount(scanned.positionals, 1, 1, 'naniyaru status');
    validateAllowedOptions(scanned.options, new Set());
    return { global, command: { kind: 'status' } };
  }

  if (group === 'reload') {
    expectPositionalCount(
      scanned.positionals,
      1,
      1,
      'naniyaru reload [--refresh] [--project <id|name>]',
    );
    const opts = validateAllowedOptions(scanned.options, new Set(['--refresh', '--project']));
    return {
      global,
      command: {
        kind: 'reload',
        refresh: hasFlag(opts, '--refresh'),
        project: firstVal(opts, '--project'),
      },
    };
  }

  if (group === 'project') {
    return { global, command: parseProjectCommand(sub, rest, scanned.options) };
  }

  if (group === 'task') {
    return { global, command: parseTaskCommand(sub, rest, scanned.options) };
  }

  throw new CliError(
    'INVALID_ARGUMENT',
    `未知のコマンドです: ${group}`,
    '利用可能なコマンド: project, task, reload, status（詳細は `naniyaru --help`）',
  );
}

function parseProjectCommand(
  sub: string | undefined,
  rest: readonly string[],
  options: readonly OptionEntry[],
): ParsedCommand {
  if (sub === undefined) {
    throw new CliError(
      'INVALID_ARGUMENT',
      'project のサブコマンドを指定してください',
      '利用可能: list, show, create, rename, add-repo, remove-repo, delete',
    );
  }
  switch (sub) {
    case 'list': {
      expectPositionalCount(rest, 0, 0, 'naniyaru project list');
      validateAllowedOptions(options, new Set());
      return { kind: 'project-list' };
    }
    case 'show': {
      expectPositionalCount(rest, 0, 1, 'naniyaru project show [<project>]');
      validateAllowedOptions(options, new Set());
      return { kind: 'project-show', project: rest[0] };
    }
    case 'create': {
      expectPositionalCount(rest, 1, 1, 'naniyaru project create <name> [--repo <repo>...]');
      const opts = validateAllowedOptions(options, new Set(['--repo']), new Set(['--repo']));
      return {
        kind: 'project-create',
        name: rest[0] ?? '',
        repos: opts.get('--repo') ?? [],
      };
    }
    case 'rename': {
      expectPositionalCount(rest, 2, 2, 'naniyaru project rename <project> <new-name>');
      validateAllowedOptions(options, new Set());
      return { kind: 'project-rename', project: rest[0] ?? '', newName: rest[1] ?? '' };
    }
    case 'add-repo': {
      expectPositionalCount(rest, 2, 2, 'naniyaru project add-repo <project> <repo>');
      validateAllowedOptions(options, new Set());
      return { kind: 'project-add-repo', project: rest[0] ?? '', repo: rest[1] ?? '' };
    }
    case 'remove-repo': {
      expectPositionalCount(rest, 2, 2, 'naniyaru project remove-repo <project> <repo>');
      validateAllowedOptions(options, new Set());
      return { kind: 'project-remove-repo', project: rest[0] ?? '', repo: rest[1] ?? '' };
    }
    case 'delete': {
      expectPositionalCount(rest, 1, 1, 'naniyaru project delete <project> [--yes]');
      const opts = validateAllowedOptions(options, new Set(['--yes']));
      return {
        kind: 'project-delete',
        project: rest[0] ?? '',
        yes: hasFlag(opts, '--yes'),
      };
    }
    default:
      throw new CliError(
        'INVALID_ARGUMENT',
        `未知の project サブコマンドです: ${sub}`,
        '利用可能: list, show, create, rename, add-repo, remove-repo, delete',
      );
  }
}

function parseTaskCommand(
  sub: string | undefined,
  rest: readonly string[],
  options: readonly OptionEntry[],
): ParsedCommand {
  if (sub === undefined) {
    throw new CliError(
      'INVALID_ARGUMENT',
      'task のサブコマンドを指定してください',
      '利用可能: list, show, create, rename, stage, memo, link-issue, unlink-issue, link-pr, unlink-pr, add-dependency, remove-dependency, complete, url',
    );
  }
  switch (sub) {
    case 'list': {
      expectPositionalCount(
        rest,
        0,
        0,
        'naniyaru task list [--project <id|name>] [--all-projects] [--stage <stage>] [--issue <ref>] [--pr <ref>] [--include-done]',
      );
      const opts = validateAllowedOptions(
        options,
        new Set(['--project', '--all-projects', '--stage', '--issue', '--pr', '--include-done']),
      );
      return {
        kind: 'task-list',
        project: firstVal(opts, '--project'),
        allProjects: hasFlag(opts, '--all-projects'),
        stage: firstVal(opts, '--stage'),
        issue: firstVal(opts, '--issue'),
        pr: firstVal(opts, '--pr'),
        includeDone: hasFlag(opts, '--include-done'),
      };
    }
    case 'show': {
      expectPositionalCount(rest, 1, 1, 'naniyaru task show <id> [--project <id|name>]');
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-show',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'create': {
      expectPositionalCount(
        rest,
        1,
        1,
        'naniyaru task create <title> [--project <id|name>] [--stage <stage>] [--issue <ref>] [--pr <ref>] [--memo <text>] [--memo-stdin]',
      );
      const opts = validateAllowedOptions(
        options,
        new Set(['--project', '--stage', '--issue', '--pr', '--memo', '--memo-stdin']),
      );
      return {
        kind: 'task-create',
        title: rest[0] ?? '',
        project: firstVal(opts, '--project'),
        stage: firstVal(opts, '--stage'),
        issue: firstVal(opts, '--issue'),
        pr: firstVal(opts, '--pr'),
        memo: firstVal(opts, '--memo'),
        memoStdin: hasFlag(opts, '--memo-stdin'),
      };
    }
    case 'rename': {
      expectPositionalCount(rest, 2, 2, 'naniyaru task rename <id> <title> [--project <id|name>]');
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-rename',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        title: rest[1] ?? '',
        project: firstVal(opts, '--project'),
      };
    }
    case 'stage': {
      expectPositionalCount(rest, 2, 2, 'naniyaru task stage <id> <stage> [--project <id|name>]');
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-stage',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        stage: rest[1] ?? '',
        project: firstVal(opts, '--project'),
      };
    }
    case 'memo': {
      expectPositionalCount(
        rest,
        1,
        2,
        'naniyaru task memo <id> [<text>] [--append] [--clear] [--stdin] [--project <id|name>]',
      );
      const opts = validateAllowedOptions(
        options,
        new Set(['--append', '--clear', '--stdin', '--project']),
      );
      return {
        kind: 'task-memo',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        text: rest[1],
        append: hasFlag(opts, '--append'),
        clear: hasFlag(opts, '--clear'),
        stdin: hasFlag(opts, '--stdin'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'link-issue': {
      expectPositionalCount(
        rest,
        2,
        2,
        'naniyaru task link-issue <id> <ref> [--replace] [--project <id|name>]',
      );
      const opts = validateAllowedOptions(options, new Set(['--replace', '--project']));
      return {
        kind: 'task-link-issue',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        ref: rest[1] ?? '',
        replace: hasFlag(opts, '--replace'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'unlink-issue': {
      expectPositionalCount(rest, 1, 1, 'naniyaru task unlink-issue <id> [--project <id|name>]');
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-unlink-issue',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'link-pr': {
      expectPositionalCount(
        rest,
        2,
        2,
        'naniyaru task link-pr <id> <ref> [--replace] [--project <id|name>]',
      );
      const opts = validateAllowedOptions(options, new Set(['--replace', '--project']));
      return {
        kind: 'task-link-pr',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        ref: rest[1] ?? '',
        replace: hasFlag(opts, '--replace'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'unlink-pr': {
      expectPositionalCount(rest, 1, 1, 'naniyaru task unlink-pr <id> [--project <id|name>]');
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-unlink-pr',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'add-dependency':
    case 'remove-dependency': {
      expectPositionalCount(
        rest,
        2,
        2,
        `naniyaru task ${sub} <id> <depends-on-id> [--project <id|name>]`,
      );
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: sub === 'add-dependency' ? 'task-add-dependency' : 'task-remove-dependency',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        dependsOnId: parsePositiveId(rest[1] ?? '', '相手のタスク ID'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'complete': {
      expectPositionalCount(rest, 1, 1, 'naniyaru task complete <id> [--project <id|name>]');
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-complete',
        id: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'url': {
      const [urlSub, ...urlRest] = rest;
      return parseTaskUrlCommand(urlSub, urlRest, options);
    }
    default:
      throw new CliError(
        'INVALID_ARGUMENT',
        `未知の task サブコマンドです: ${sub}`,
        '利用可能: list, show, create, rename, stage, memo, link-issue, unlink-issue, link-pr, unlink-pr, add-dependency, remove-dependency, complete, url',
      );
  }
}

function parseTaskUrlCommand(
  sub: string | undefined,
  rest: readonly string[],
  options: readonly OptionEntry[],
): ParsedCommand {
  if (sub === undefined) {
    throw new CliError(
      'INVALID_ARGUMENT',
      'task url のサブコマンドを指定してください',
      '利用可能: list, add, update, remove',
    );
  }
  switch (sub) {
    case 'list': {
      expectPositionalCount(rest, 1, 1, 'naniyaru task url list <task-id> [--project <id|name>]');
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-url-list',
        taskId: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'add': {
      expectPositionalCount(
        rest,
        2,
        2,
        'naniyaru task url add <task-id> <url> [--label <label>] [--project <id|name>]',
      );
      const opts = validateAllowedOptions(options, new Set(['--label', '--project']));
      return {
        kind: 'task-url-add',
        taskId: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        url: rest[1] ?? '',
        label: firstVal(opts, '--label'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'update': {
      expectPositionalCount(
        rest,
        2,
        2,
        'naniyaru task url update <task-id> <url-id> [--url <url>] [--label <label>] [--project <id|name>]',
      );
      const opts = validateAllowedOptions(options, new Set(['--url', '--label', '--project']));
      return {
        kind: 'task-url-update',
        taskId: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        urlId: parsePositiveId(rest[1] ?? '', 'リンク ID'),
        url: firstVal(opts, '--url'),
        label: firstVal(opts, '--label'),
        project: firstVal(opts, '--project'),
      };
    }
    case 'remove': {
      expectPositionalCount(
        rest,
        2,
        2,
        'naniyaru task url remove <task-id> <url-id> [--project <id|name>]',
      );
      const opts = validateAllowedOptions(options, new Set(['--project']));
      return {
        kind: 'task-url-remove',
        taskId: parsePositiveId(rest[0] ?? '', 'タスク ID'),
        urlId: parsePositiveId(rest[1] ?? '', 'リンク ID'),
        project: firstVal(opts, '--project'),
      };
    }
    default:
      throw new CliError(
        'INVALID_ARGUMENT',
        `未知の task url サブコマンドです: ${sub}`,
        '利用可能: list, add, update, remove',
      );
  }
}

/**
 * 標準入力の読み取りが必要なコマンド（task create --memo-stdin / task memo --stdin）かを判定する。
 * ヘルプ・バージョン・パース失敗・位置引数に文字列として含まれるだけの場合は false。
 */
export function needsStdin(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): boolean {
  try {
    const parsed = parseCliArgs(argv, env);
    if (parsed.command.kind === 'task-create') {
      return parsed.command.memoStdin && parsed.command.memo === undefined;
    }
    if (parsed.command.kind === 'task-memo') {
      return parsed.command.stdin && parsed.command.text === undefined && !parsed.command.clear;
    }
    return false;
  } catch {
    return false;
  }
}

export function formatHelp(topic?: string): string {
  if (topic === 'project' || topic?.startsWith('project ')) {
    return [
      'Usage: naniyaru project <subcommand> [options]',
      '',
      'Subcommands:',
      '  list                                    プロジェクト一覧を取得',
      '  show [<project>]                        プロジェクト詳細を取得',
      '  create <name> [--repo <repo>...]        プロジェクトを作成',
      '  rename <project> <new-name>             プロジェクト名を変更',
      '  add-repo <project> <repo>               リポジトリを追加',
      '  remove-repo <project> <repo>            リポジトリを削除',
      '  delete <project> [--yes]                プロジェクトを削除（アーカイブ）',
      '',
      'Examples:',
      '  naniyaru project list',
      '  naniyaru project create myapp --repo owner/repo',
      '  naniyaru project delete myapp --yes',
      '',
    ].join('\n');
  }

  if (topic === 'task url' || topic?.startsWith('task url ')) {
    return [
      'Usage: naniyaru task url <subcommand> [options]',
      '',
      'Subcommands:',
      '  list <task-id> [--project <id|name>]',
      '  add <task-id> <url> [--label <label>] [--project <id|name>]',
      '  update <task-id> <url-id> [--url <url>] [--label <label>] [--project <id|name>]',
      '  remove <task-id> <url-id> [--project <id|name>]',
      '',
      'Examples:',
      '  naniyaru task url add 1 https://example.com/spec --label 設計',
      '  naniyaru task url update 1 2 --label 仕様書',
      '  naniyaru task url remove 1 2',
      '',
    ].join('\n');
  }

  if (topic === 'task' || topic?.startsWith('task ')) {
    return [
      'Usage: naniyaru task <subcommand> [options]',
      '',
      'Subcommands:',
      '  list [--project <id|name>] [--all-projects] [--stage <stage>]',
      '       [--issue <ref>] [--pr <ref>] [--include-done]',
      '  show <id> [--project <id|name>]',
      '  create <title> [--project <id|name>] [--stage <stage>]',
      '         [--issue <ref>] [--pr <ref>] [--memo <text>] [--memo-stdin]',
      '  rename <id> <title> [--project <id|name>]',
      '  stage <id> <stage> [--project <id|name>]',
      '  memo <id> [<text>] [--append] [--clear] [--stdin] [--project <id|name>]',
      '  link-issue <id> <ref> [--replace] [--project <id|name>]',
      '  unlink-issue <id> [--project <id|name>]',
      '  link-pr <id> <ref> [--replace] [--project <id|name>]',
      '  unlink-pr <id> [--project <id|name>]',
      '  add-dependency <id> <depends-on-id> [--project <id|name>]',
      '        <id> のタスクが <depends-on-id> のタスクを待つ依存関係を登録',
      '  remove-dependency <id> <depends-on-id> [--project <id|name>]',
      '        依存関係を解除',
      '  complete <id> [--project <id|name>]',
      '  url <list|add|update|remove> ...',
      '',
      `Stages: ${STAGES.join(' | ')}`,
      '',
      'Blocked: 相手に releaseWait でも完了でもないタスクがあると、ブロック中（blocked）になります',
      '',
      'Examples:',
      '  naniyaru task list --stage ready',
      '  naniyaru task create "CLI を実装する" --issue owner/repo#9 --stage inProgress',
      '  naniyaru task memo 1 "進捗メモ" --append',
      '  naniyaru task add-dependency 2 1',
      '  naniyaru task complete 1',
      '',
    ].join('\n');
  }

  return [
    'Usage: naniyaru <command> [options]',
    '',
    'Commands:',
    '  project <list|show|create|rename|add-repo|remove-repo|delete>',
    '  task <list|show|create|rename|stage|memo|link-issue|unlink-issue|link-pr|unlink-pr|add-dependency|remove-dependency|complete|url>',
    '  reload [--refresh] [--project <id|name>]',
    '  status',
    '',
    'Global Options:',
    '  --data-dir <path>      データディレクトリ（環境変数: NANIYARU_DATA_DIR）',
    '  --format <json|text>   出力形式（既定: json、環境変数: NANIYARU_FORMAT）',
    '  --no-notify            書き込み成功時のアプリ自動リロード通知を抑止',
    '  -h, --help             ヘルプを表示',
    '  -v, --version          バージョンを表示',
    '',
    'Examples:',
    '  naniyaru status',
    '  naniyaru project list',
    '  naniyaru task list --all-projects --format text',
    '  naniyaru task create "作業タイトル" --issue owner/repo#1',
    '  naniyaru reload --refresh',
    '',
  ].join('\n');
}
