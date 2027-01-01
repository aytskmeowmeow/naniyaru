import { describe, expect, it } from 'vitest';
import { formatHelp, needsStdin, parseCliArgs } from './args';

describe('parseCliArgs', () => {
  it('グローバルオプションをコマンドの前後どちらでも受け付ける', () => {
    const before = parseCliArgs(
      ['--data-dir', '/tmp/d', '--format', 'text', '--no-notify', 'project', 'list'],
      {},
    );
    expect(before).toEqual({
      global: { dataDir: '/tmp/d', format: 'text', noNotify: true },
      command: { kind: 'project-list' },
    });

    const after = parseCliArgs(
      ['project', 'list', '--data-dir=/tmp/d', '--format=text', '--no-notify'],
      {},
    );
    expect(after).toEqual(before);
  });

  it('環境変数 NANIYARU_FORMAT を既定に使い、--format が優先される', () => {
    const fromEnv = parseCliArgs(['status'], { NANIYARU_FORMAT: 'text' });
    expect(fromEnv.global.format).toBe('text');

    const overridden = parseCliArgs(['status', '--format', 'json'], { NANIYARU_FORMAT: 'text' });
    expect(overridden.global.format).toBe('json');
  });

  it('-- 以降はオプションとして解釈せず位置引数として扱う', () => {
    const parsed = parseCliArgs(['task', 'create', '--', '--stdin'], {});
    expect(parsed.command).toMatchObject({
      kind: 'task-create',
      title: '--stdin',
      memoStdin: false,
    });
  });

  it('needsStdin は実際に標準入力オプションが単独で有効なコマンドのみ true を返す', () => {
    expect(needsStdin(['task', 'create', 'title', '--memo-stdin'], {})).toBe(true);
    expect(needsStdin(['task', 'memo', '1', '--stdin'], {})).toBe(true);
    expect(needsStdin(['task', 'create', 'title', '--memo', 'x', '--memo-stdin'], {})).toBe(false);
    expect(needsStdin(['task', 'memo', '1', 'text', '--stdin'], {})).toBe(false);
    expect(needsStdin(['task', 'memo', '1', '--clear', '--stdin'], {})).toBe(false);
    expect(needsStdin(['task', 'create', '--', '--memo-stdin'], {})).toBe(false);
    expect(needsStdin(['task', 'memo', '1', '--stdin', '--help'], {})).toBe(false);
    expect(needsStdin(['project', 'list'], {})).toBe(false);
  });

  it('値付きオプションの値に --help やハイフン始まりの文字列が入っても誤認しない', () => {
    const parsed = parseCliArgs(['task', 'create', 'title', '--memo', '--help'], {});
    expect(parsed.command).toMatchObject({
      kind: 'task-create',
      title: 'title',
      memo: '--help',
    });
  });

  it('--help=foo や --version=1 のように値付きで指定した場合は INVALID_ARGUMENT を投げる', () => {
    expect(() => parseCliArgs(['--help=foo'], {})).toThrow();
    expect(() => parseCliArgs(['--version=1'], {})).toThrow();
    expect(() => parseCliArgs(['project', 'list', '--help=1'], {})).toThrow();
  });

  it('サブコマンド付き --help で該当グループのヘルプを返す', () => {
    const taskCreate = parseCliArgs(['task', 'create', '--help'], {});
    expect(taskCreate.command.kind).toBe('help');
    if (taskCreate.command.kind === 'help') {
      expect(formatHelp(taskCreate.command.topic)).toContain('Usage: naniyaru task <subcommand>');
    }

    const projectCreate = parseCliArgs(['project', 'create', '--help'], {});
    expect(projectCreate.command.kind).toBe('help');
    if (projectCreate.command.kind === 'help') {
      expect(formatHelp(projectCreate.command.topic)).toContain(
        'Usage: naniyaru project <subcommand>',
      );
    }

    const taskUrlAdd = parseCliArgs(['task', 'url', 'add', '--help'], {});
    expect(taskUrlAdd.command.kind).toBe('help');
    if (taskUrlAdd.command.kind === 'help') {
      expect(formatHelp(taskUrlAdd.command.topic)).toContain(
        'Usage: naniyaru task url <subcommand>',
      );
    }
  });

  it('task のヘルプに指定できるステージの一覧が出る', () => {
    expect(formatHelp('task')).toContain(
      'Stages: backlog | ready | inProgress | mergeWait | releaseWait\n',
    );
  });

  it('未知のオプションや不正な ID は INVALID_ARGUMENT を投げる', () => {
    expect(() => parseCliArgs(['project', 'list', '--unknown'], {})).toThrow();
    expect(() => parseCliArgs(['task', 'show', '0'], {})).toThrow();
    expect(() => parseCliArgs(['task', 'show', 'abc'], {})).toThrow();
  });
});

// ADR-0078
describe('task の依存関係のコマンド', () => {
  it('待つ側と相手の id を読む', () => {
    expect(parseCliArgs(['task', 'add-dependency', '2', '1'], {}).command).toEqual({
      kind: 'task-add-dependency',
      id: 2,
      dependsOnId: 1,
      project: undefined,
    });
    expect(
      parseCliArgs(['task', 'remove-dependency', '2', '1', '--project', 'a'], {}).command,
    ).toEqual({ kind: 'task-remove-dependency', id: 2, dependsOnId: 1, project: 'a' });
  });

  it('id が足りない、正の整数でないときはエラー', () => {
    expect(() => parseCliArgs(['task', 'add-dependency', '1'], {})).toThrow();
    expect(() => parseCliArgs(['task', 'remove-dependency', '1', '0'], {})).toThrow();
  });

  it('ヘルプに 2 つのコマンドが出る', () => {
    expect(formatHelp('task')).toContain('add-dependency <id> <depends-on-id>');
    expect(formatHelp('task')).toContain('remove-dependency <id> <depends-on-id>');
  });
});
