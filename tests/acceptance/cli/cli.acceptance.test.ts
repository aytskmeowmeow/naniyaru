import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  startReloadServer,
  type ReloadRequest,
  type ReloadServer,
} from '../../../src/main/reloadServer';
import { runCli, type CliRunOptions, type CliRunResult } from '../../../src/cli/run';

let tmpRoot: string;
let dataDir: string;
let binDir: string;
let ghLogPath: string;
let gitLogPath: string;
let servers: ReloadServer[] = [];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseJson(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`expected JSON object, got: ${text}`);
  return parsed;
}

function getRecord(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const v = obj[key];
  if (!isRecord(v)) throw new Error(`expected object at key "${key}"`);
  return v;
}

function getArray(obj: Record<string, unknown>, key: string): unknown[] {
  const v = obj[key];
  if (!Array.isArray(v)) throw new Error(`expected array at key "${key}"`);
  return v;
}

function getNumber(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  if (typeof v !== 'number') throw new Error(`expected number at key "${key}"`);
  return v;
}

function getString(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (typeof v !== 'string') throw new Error(`expected string at key "${key}"`);
  return v;
}

interface FakeGhConfig {
  repos: Record<string, string>;
}

function writeFakeGh(dir: string, config: FakeGhConfig, logFile: string): void {
  const scriptPath = path.join(dir, 'gh');
  const mapJson = JSON.stringify(config.repos);
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const logFile = ${JSON.stringify(logFile)};
fs.appendFileSync(logFile, JSON.stringify({ ppid: process.ppid, argv: process.argv.slice(2) }) + '\\n');
const map = ${mapJson};
const args = process.argv.slice(2);
if (args[0] === 'repo' && args[1] === 'view') {
  const repo = args[2] || '';
  const found = map[repo.toLowerCase()];
  if (found) {
    process.stdout.write(JSON.stringify({ nameWithOwner: found }));
    process.exit(0);
  }
  process.stderr.write('Could not resolve to a Repository');
  process.exit(1);
}
process.stderr.write('unexpected gh command');
process.exit(1);
`;
  fs.writeFileSync(scriptPath, script, { mode: 0o755 });
}

function writeFakeGit(
  dir: string,
  remotes: Record<string, string>,
  logFile: string,
): void {
  const scriptPath = path.join(dir, 'git');
  const mapJson = JSON.stringify(remotes);
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const logFile = ${JSON.stringify(logFile)};
fs.appendFileSync(logFile, JSON.stringify({ ppid: process.ppid, argv: process.argv.slice(2) }) + '\\n');
const remotes = ${mapJson};
const args = process.argv.slice(2);
if (args[0] === 'remote' && args.length === 1) {
  process.stdout.write(Object.keys(remotes).join('\\n') + (Object.keys(remotes).length ? '\\n' : ''));
  process.exit(0);
}
if (args[0] === 'remote' && args[1] === '-v') {
  const lines = Object.entries(remotes).flatMap(([k, v]) => [k + '\\t' + v + ' (fetch)', k + '\\t' + v + ' (push)']);
  process.stdout.write(lines.join('\\n') + (lines.length ? '\\n' : ''));
  process.exit(0);
}
if (args[0] === 'remote' && args[1] === 'get-url' && typeof args[2] === 'string') {
  const url = remotes[args[2]];
  if (url) {
    process.stdout.write(url + '\\n');
    process.exit(0);
  }
  process.stderr.write('error: No such remote');
  process.exit(2);
}
process.stderr.write('unexpected git command');
process.exit(1);
`;
  fs.writeFileSync(scriptPath, script, { mode: 0o755 });
}

function makeEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const basePath = process.env['PATH'] ?? '/usr/bin:/bin';
  return {
    HOME: path.join(tmpRoot, 'home'),
    PATH: `${binDir}${path.delimiter}${basePath}`,
    ...extra,
  };
}

function cli(
  argv: string[],
  opts: Partial<CliRunOptions> = {},
): Promise<CliRunResult> {
  const hasDataDir = argv.includes('--data-dir');
  const fullArgv = hasDataDir || opts.env?.['NANIYARU_DATA_DIR'] !== undefined
    ? argv
    : ['--data-dir', dataDir, ...argv];
  return runCli({
    argv: fullArgv,
    env: makeEnv(opts.env),
    cwd: opts.cwd ?? tmpRoot,
    stdin: opts.stdin,
  });
}

function expectOk(res: CliRunResult): Record<string, unknown> {
  expect(res.stderr).toBe('');
  expect(res.exitCode).toBe(0);
  const body = parseJson(res.stdout);
  expect(body['ok']).toBe(true);
  return getRecord(body, 'data');
}

function expectErr(
  res: CliRunResult,
  exitCode: number,
  code: string,
): Record<string, unknown> {
  expect(res.stdout).toBe('');
  expect(res.exitCode).toBe(exitCode);
  const body = parseJson(res.stderr);
  expect(body['ok']).toBe(false);
  const err = getRecord(body, 'error');
  expect(err['code']).toBe(code);
  return err;
}

function initGitRepo(repoDir: string, remotes: Record<string, string>): void {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
  for (const [name, url] of Object.entries(remotes)) {
    execFileSync('git', ['remote', 'add', name, url], { cwd: repoDir, stdio: 'ignore' });
  }
}

beforeEach((): void => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-cli-ac-'));
  dataDir = path.join(tmpRoot, 'data');
  binDir = path.join(tmpRoot, 'bin');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, 'home'), { recursive: true });
  ghLogPath = path.join(tmpRoot, 'gh.log');
  gitLogPath = path.join(tmpRoot, 'git.log');
  servers = [];
  writeFakeGh(
    binDir,
    {
      repos: {
        'owner/repoa': 'owner/RepoA',
        'owner/repob': 'owner/RepoB',
        'owner/repoc': 'owner/RepoC',
        'owner/repo': 'owner/repo',
        'owner/repo-one': 'owner/repo-one',
        'owner/repo-two': 'owner/repo-two',
      },
    },
    ghLogPath,
  );
});

afterEach(async (): Promise<void> => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s) await s.close();
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

// ADR-0056
describe('AC-1: プロジェクトの一覧・詳細・作成・改名・リポジトリ追加と削除', (): void => {
  it('作成・複数 repo・trim・add-repo・rename・list・show・remove-repo・不正形式を処理できる', async (): Promise<void> => {
    const emptyData = expectOk(await cli(['project', 'create', '  Empty  ']));
    const emptyProj = getRecord(emptyData, 'project');
    expect(emptyProj['name']).toBe('Empty');
    expect(emptyProj['repos']).toEqual([]);

    const alphaData = expectOk(
      await cli([
        'project',
        'create',
        'Alpha',
        '--repo',
        'https://github.com/owner/repoa',
        '--repo',
        'owner/repob',
      ]),
    );
    const alphaProj = getRecord(alphaData, 'project');
    expect(alphaProj['repos']).toEqual(['owner/RepoA', 'owner/RepoB']);

    const addData = expectOk(await cli(['project', 'add-repo', 'Alpha', 'owner/repoc']));
    expect(addData['repo']).toBe('owner/RepoC');
    expect(getRecord(addData, 'project')['repos']).toEqual([
      'owner/RepoA',
      'owner/RepoB',
      'owner/RepoC',
    ]);

    const renameData = expectOk(await cli(['project', 'rename', 'Alpha', '  Beta  ']));
    expect(getRecord(renameData, 'project')['name']).toBe('Beta');

    const listData = expectOk(await cli(['project', 'list']));
    const projects = getArray(listData, 'projects');
    expect(projects).toHaveLength(2);
    expect(isRecord(projects[0]) && projects[0]['name']).toBe('Empty');
    expect(isRecord(projects[1]) && projects[1]['name']).toBe('Beta');

    const showData = expectOk(await cli(['project', 'show', 'Beta']));
    const beta = getRecord(showData, 'project');
    expect(beta['taskCounts']).toEqual({ open: 0, done: 0 });

    const rmData = expectOk(
      await cli(['project', 'remove-repo', 'Beta', 'https://github.com/OWNER/REPOB']),
    );
    expect(getRecord(rmData, 'project')['repos']).toEqual(['owner/RepoA', 'owner/RepoC']);

    expectErr(await cli(['project', 'remove-repo', 'Beta', 'owner/missing']), 3, 'NOT_FOUND');

    expectErr(
      await cli(['project', 'create', 'BadRepo', '--repo', 'not-a-repo']),
      2,
      'INVALID_ARGUMENT',
    );
    expectErr(await cli(['project', 'add-repo', 'Beta', 'not-a-repo']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['project', 'remove-repo', 'Beta', 'not-a-repo']), 2, 'INVALID_ARGUMENT');
  });
});

// ADR-0059
describe('AC-2: プロジェクト削除（アーカイブ）と確認フラグ・未完了タスク抑止', (): void => {
  it('NOT_FOUND / BLOCKED / CONFIRMATION_REQUIRED の優先順とアーカイブ・再利用を守る', async (): Promise<void> => {
    expectOk(await cli(['project', 'create', 'P1', '--repo', 'owner/repo']));
    const t1 = getRecord(expectOk(await cli(['task', 'create', '未完了', '--project', 'P1'])), 'task');
    const t2 = getRecord(expectOk(await cli(['task', 'create', '完了済み', '--project', 'P1'])), 'task');
    expectOk(await cli(['task', 'complete', String(getNumber(t2, 'id'))]));

    // 1. 存在しないプロジェクトは --yes なしでも NOT_FOUND
    expectErr(await cli(['project', 'delete', 'Missing']), 3, 'NOT_FOUND');

    // 2. 未完了タスクがあると --yes の有無にかかわらず BLOCKED が優先
    expectErr(await cli(['project', 'delete', 'P1']), 1, 'BLOCKED');
    expectErr(await cli(['project', 'delete', 'P1', '--yes']), 1, 'BLOCKED');

    // 3. 全完了後に --yes なし → CONFIRMATION_REQUIRED（名前・完了件数・--yes の案内）
    expectOk(await cli(['task', 'complete', String(getNumber(t1, 'id'))]));
    const confirmErr = expectErr(await cli(['project', 'delete', 'P1']), 2, 'CONFIRMATION_REQUIRED');
    const combined = `${getString(confirmErr, 'message')} ${String(confirmErr['hint'] ?? '')}`;
    expect(combined).toContain('P1');
    expect(combined).toContain('2');
    expect(combined).toContain('--yes');

    // 削除されていないこと
    expect(getArray(expectOk(await cli(['project', 'list'])), 'projects')).toHaveLength(1);

    // 4. --yes でアーカイブ
    const delData = expectOk(await cli(['project', 'delete', 'P1', '--yes']));
    expect(delData['name']).toBe('P1');
    expect(delData['archivedDoneTasks']).toBe(2);
    expect(getArray(expectOk(await cli(['project', 'list'])), 'projects')).toHaveLength(0);

    // 物理削除されずアーカイブとして DB に残っていること
    const rawDb = new Database(path.join(dataDir, 'naniyaru.db'), { readonly: true });
    try {
      const archivedProjects = rawDb
        .prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM archived_projects')
        .get();
      const archivedTasks = rawDb
        .prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM archived_tasks')
        .get();
      expect(archivedProjects?.n).toBe(1);
      expect(archivedTasks?.n).toBe(2);
    } finally {
      rawDb.close();
    }

    // 5. 名前とリポジトリが解放され再作成できる
    expectOk(await cli(['project', 'create', 'P1', '--repo', 'owner/repo']));
  });
});

// ADR-0056
describe('AC-3: タスクの一覧（絞り込み）と詳細取得', (): void => {
  it('各種フィルタ・不正指定・task show（完了済み・別プロジェクト明示）を正しく処理する', async (): Promise<void> => {
    expectOk(await cli(['project', 'create', 'P1', '--repo', 'owner/repo']));
    expectOk(await cli(['project', 'create', 'P2']));

    const t1 = getRecord(
      expectOk(
        await cli([
          'task',
          'create',
          'タスク1',
          '--project',
          'P1',
          '--stage',
          'inProgress',
          '--issue',
          'owner/repo#12',
          '--pr',
          'owner/repo#34',
        ]),
      ),
      'task',
    );
    const t2 = getRecord(
      expectOk(await cli(['task', 'create', 'タスク2', '--project', 'P1'])),
      'task',
    );
    expectOk(await cli(['task', 'complete', String(getNumber(t2, 'id'))]));
    expectOk(await cli(['task', 'create', 'P2タスク', '--project', 'P2']));

    // 既定は未完了のみ
    const listP1 = getArray(expectOk(await cli(['task', 'list', '--project', 'P1'])), 'tasks');
    expect(listP1).toHaveLength(1);

    // --all-projects
    const listAll = getArray(expectOk(await cli(['task', 'list', '--all-projects'])), 'tasks');
    expect(listAll).toHaveLength(2);

    // --stage / --issue / --pr / --include-done
    expect(
      getArray(expectOk(await cli(['task', 'list', '--project', 'P1', '--stage', 'inProgress'])), 'tasks'),
    ).toHaveLength(1);
    expect(
      getArray(expectOk(await cli(['task', 'list', '--project', 'P1', '--stage', 'mergeWait'])), 'tasks'),
    ).toHaveLength(0);
    expect(
      getArray(expectOk(await cli(['task', 'list', '--project', 'P1', '--issue', 'owner/repo#12'])), 'tasks'),
    ).toHaveLength(1);
    expect(
      getArray(
        expectOk(
          await cli([
            'task',
            'list',
            '--project',
            'P1',
            '--pr',
            'https://github.com/OWNER/REPO/pull/34',
          ]),
        ),
        'tasks',
      ),
    ).toHaveLength(1);
    expect(
      getArray(expectOk(await cli(['task', 'list', '--project', 'P1', '--include-done'])), 'tasks'),
    ).toHaveLength(2);

    // 不正オプション
    expectErr(await cli(['task', 'list', '--project', 'P1', '--all-projects']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'list', '--project', 'P1', '--stage', 'invalid']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'list', '--project', 'P1', '--issue', 'invalid-ref']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'list', '--project', 'P1', '--pr', 'invalid-ref']), 2, 'INVALID_ARGUMENT');

    // task show
    const show1 = getRecord(
      expectOk(await cli(['task', 'show', String(getNumber(t1, 'id'))])),
      'task',
    );
    expect(show1['projectName']).toBe('P1');
    expect(show1['issue']).toEqual({ repo: 'owner/repo', number: 12 });
    expect(show1['pr']).toEqual({ repo: 'owner/repo', number: 34 });
    expect(Array.isArray(show1['urls'])).toBe(true);
    expect(typeof show1['createdAt']).toBe('string');
    expect(show1['doneAt']).toBeNull();

    const showDone = getRecord(
      expectOk(await cli(['task', 'show', String(getNumber(t2, 'id'))])),
      'task',
    );
    expect(typeof showDone['doneAt']).toBe('string');

    expectErr(await cli(['task', 'show', '99999']), 3, 'NOT_FOUND');
    expectErr(
      await cli(['task', 'show', String(getNumber(t1, 'id')), '--project', 'P2']),
      3,
      'NOT_FOUND',
    );
  });
});

// ADR-0056
describe('AC-4: タスクの作成（一括属性指定・バリデーション・トランザクション性）', (): void => {
  it('基本作成・一括指定・stdin メモ・ロールバック・各種バリデーションを守る', async (): Promise<void> => {
    expectOk(await cli(['project', 'create', 'P1', '--repo', 'owner/RepoA']));

    const basic = getRecord(
      expectOk(await cli(['task', 'create', '  基本タスク  ', '--project', 'P1'])),
      'task',
    );
    expect(basic['title']).toBe('基本タスク');
    expect(basic['stage']).toBe('backlog');

    const full = getRecord(
      expectOk(
        await cli([
          'task',
          'create',
          '詳細タスク',
          '--project',
          'P1',
          '--stage',
          'inProgress',
          '--issue',
          'OWNER/REPOA#10',
          '--pr',
          'https://github.com/OWNER/REPOA/pull/20',
          '--memo',
          '初期メモ',
        ]),
      ),
      'task',
    );
    expect(full['stage']).toBe('inProgress');
    expect(full['issue']).toEqual({ repo: 'owner/RepoA', number: 10 });
    expect(full['pr']).toEqual({ repo: 'owner/RepoA', number: 20 });
    expect(full['memo']).toBe('初期メモ');

    const stdinTask = getRecord(
      expectOk(
        await cli(['task', 'create', '標準入力メモ', '--project', 'P1', '--memo-stdin'], {
          stdin: '行1\n行2',
        }),
      ),
      'task',
    );
    expect(stdinTask['memo']).toBe('行1\n行2');

    // プロジェクト外リポジトリ・重複 Issue でロールバック（タスクが増えない）
    expectErr(
      await cli(['task', 'create', '外部リポ', '--project', 'P1', '--issue', 'other/repo#1']),
      1,
      'CONFLICT',
    );
    expectErr(
      await cli(['task', 'create', '重複Issue', '--project', 'P1', '--issue', 'owner/RepoA#10']),
      1,
      'CONFLICT',
    );

    // 不正入力各種
    expectErr(await cli(['task', 'create', '   ', '--project', 'P1']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'create', 'a'.repeat(201), '--project', 'P1']), 2, 'INVALID_ARGUMENT');
    expectErr(
      await cli(['task', 'create', '不正ステージ', '--project', 'P1', '--stage', 'invalid']),
      2,
      'INVALID_ARGUMENT',
    );
    expectErr(
      await cli(['task', 'create', '長メモ', '--project', 'P1', '--memo', 'x'.repeat(20_001)]),
      2,
      'INVALID_ARGUMENT',
    );
    expectErr(
      await cli(['task', 'create', '併用不可', '--project', 'P1', '--memo', 'a', '--memo-stdin']),
      2,
      'INVALID_ARGUMENT',
    );
    expectErr(
      await cli(['task', 'create', '不正ref', '--project', 'P1', '--issue', 'invalid-ref']),
      2,
      'INVALID_ARGUMENT',
    );

    // 失敗ケースで部分作成されていないこと（成功 3 件のみ）
    expect(getArray(expectOk(await cli(['task', 'list', '--project', 'P1'])), 'tasks')).toHaveLength(
      3,
    );
  });
});

// ADR-0056
// ADR-0059
describe('AC-5: タスクのタイトル変更・ステージ変更・メモ更新・完了と完了済み保護', (): void => {
  it('rename / stage / memo / complete と完了済み保護を守る', async (): Promise<void> => {
    expectOk(await cli(['project', 'create', 'P1']));
    expectOk(await cli(['project', 'create', 'P2']));
    const created = getRecord(
      expectOk(await cli(['task', 'create', '初期', '--project', 'P1'])),
      'task',
    );
    const id = String(getNumber(created, 'id'));

    // rename
    const renamed = getRecord(expectOk(await cli(['task', 'rename', id, '  新しいタイトル  '])), 'task');
    expect(renamed['title']).toBe('新しいタイトル');
    expectErr(await cli(['task', 'rename', id, '   ']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'rename', id, 'x'.repeat(201)]), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'rename', id, '別', '--project', 'P2']), 3, 'NOT_FOUND');

    // stage 5 値すべて + 不正値
    for (const s of ['backlog', 'ready', 'inProgress', 'mergeWait', 'releaseWait']) {
      const st = getRecord(expectOk(await cli(['task', 'stage', id, s])), 'task');
      expect(st['stage']).toBe(s);
    }
    expectErr(await cli(['task', 'stage', id, 'invalid']), 2, 'INVALID_ARGUMENT');

    // memo: 空への --append → 2回目 --append → --stdin --append → 上書き → --stdin → --clear
    expect(getRecord(expectOk(await cli(['task', 'memo', id, '1行目', '--append'])), 'task')['memo']).toBe(
      '1行目',
    );
    expect(getRecord(expectOk(await cli(['task', 'memo', id, '2行目', '--append'])), 'task')['memo']).toBe(
      '1行目\n2行目',
    );
    expect(
      getRecord(
        expectOk(await cli(['task', 'memo', id, '--stdin', '--append'], { stdin: '3行目' })),
        'task',
      )['memo'],
    ).toBe('1行目\n2行目\n3行目');
    expect(getRecord(expectOk(await cli(['task', 'memo', id, '上書き'])), 'task')['memo']).toBe('上書き');
    expect(
      getRecord(expectOk(await cli(['task', 'memo', id, '--stdin'], { stdin: 'stdin値' })), 'task')['memo'],
    ).toBe('stdin値');
    expect(getRecord(expectOk(await cli(['task', 'memo', id, '--clear'])), 'task')['memo']).toBe('');

    // memo 不正指定
    expectErr(await cli(['task', 'memo', id]), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'memo', id, 'a', '--stdin']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'memo', id, '--clear', '--append']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'memo', id, 'x'.repeat(20_001)]), 2, 'INVALID_ARGUMENT');

    // --append で 20,000 文字超過
    expectOk(await cli(['task', 'memo', id, 'a'.repeat(19_995)]));
    expectErr(await cli(['task', 'memo', id, 'b'.repeat(10), '--append']), 2, 'INVALID_ARGUMENT');

    // complete + 完了済み保護
    const done = getRecord(expectOk(await cli(['task', 'complete', id])), 'task');
    expect(typeof done['doneAt']).toBe('string');

    expectErr(await cli(['task', 'rename', id, '変更']), 1, 'ALREADY_COMPLETED');
    expectErr(await cli(['task', 'stage', id, 'ready']), 1, 'ALREADY_COMPLETED');
    expectErr(await cli(['task', 'memo', id, '変更']), 1, 'ALREADY_COMPLETED');
    expectErr(await cli(['task', 'complete', id]), 1, 'ALREADY_COMPLETED');
  });
});

// ADR-0056
describe('AC-6: Issue / PR の紐づけ・付け替え・解除', (): void => {
  it('別リポジトリ紐づけ・表記正規化・--replace トランザクション・重複制約・完了済み境界・解除冪等性を守る', async (): Promise<void> => {
    expectOk(
      await cli(['project', 'create', 'P1', '--repo', 'owner/repoa', '--repo', 'owner/repob']),
    );
    const t1Id = String(
      getNumber(getRecord(expectOk(await cli(['task', 'create', 'T1', '--project', 'P1'])), 'task'), 'id'),
    );
    const t2Id = String(
      getNumber(getRecord(expectOk(await cli(['task', 'create', 'T2', '--project', 'P1'])), 'task'), 'id'),
    );
    const t3Id = String(
      getNumber(
        getRecord(
          expectOk(
            await cli([
              'task',
              'create',
              'T3',
              '--project',
              'P1',
              '--issue',
              'owner/RepoA#99',
              '--pr',
              'owner/RepoB#99',
            ]),
          ),
          'task',
        ),
        'id',
      ),
    );
    expectOk(await cli(['task', 'complete', t3Id]));

    // 1. 紐づけ + 表記正規化
    const li = getRecord(expectOk(await cli(['task', 'link-issue', t1Id, 'owner/repoa#1'])), 'task');
    expect(li['issue']).toEqual({ repo: 'owner/RepoA', number: 1 });
    const lp = getRecord(
      expectOk(await cli(['task', 'link-pr', t1Id, 'https://github.com/owner/repob/pull/2'])),
      'task',
    );
    expect(lp['pr']).toEqual({ repo: 'owner/RepoB', number: 2 });

    // 2. 不正形式 & プロジェクト外リポジトリ
    expectErr(await cli(['task', 'link-issue', t1Id, 'invalid-ref']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'link-pr', t1Id, 'invalid-ref']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'link-issue', t1Id, 'other/repo#9']), 1, 'CONFLICT');
    expectErr(await cli(['task', 'link-pr', t1Id, 'other/repo#9']), 1, 'CONFLICT');

    // 3. --replace なし/あり（同一・別番号）、および失敗時に元の紐づけ維持
    expectErr(await cli(['task', 'link-issue', t1Id, 'owner/RepoA#1']), 1, 'CONFLICT');
    expectOk(await cli(['task', 'link-issue', t1Id, 'owner/RepoA#1', '--replace']));
    expectErr(await cli(['task', 'link-issue', t1Id, 'owner/RepoA#3']), 1, 'CONFLICT');
    const replaced = getRecord(
      expectOk(await cli(['task', 'link-issue', t1Id, 'owner/RepoA#3', '--replace'])),
      'task',
    );
    expect(replaced['issue']).toEqual({ repo: 'owner/RepoA', number: 3 });

    // 外部リポへの --replace 失敗で元紐づけが消えないこと
    expectErr(await cli(['task', 'link-issue', t1Id, 'other/repo#9', '--replace']), 1, 'CONFLICT');
    expect(getRecord(expectOk(await cli(['task', 'show', t1Id])), 'task')['issue']).toEqual({
      repo: 'owner/RepoA',
      number: 3,
    });

    // PR の --replace も同様
    expectErr(await cli(['task', 'link-pr', t1Id, 'owner/RepoB#2']), 1, 'CONFLICT');
    expectOk(await cli(['task', 'link-pr', t1Id, 'owner/RepoB#2', '--replace']));

    // 4. 他未完了タスクとの重複（大文字小文字違い含む）
    expectErr(await cli(['task', 'link-issue', t2Id, 'OWNER/REPOA#3']), 1, 'CONFLICT');
    expectErr(await cli(['task', 'link-pr', t2Id, 'OWNER/REPOB#2']), 1, 'CONFLICT');

    // 5. 完了済みタスク T3 に紐づく Issue / PR は T2 に紐づけられる（ADR-0003）
    expectOk(await cli(['task', 'link-issue', t2Id, 'owner/RepoA#99']));
    expectOk(await cli(['task', 'link-pr', t2Id, 'owner/RepoB#99']));

    // T1 から T2 の Issue へ --replace しても CONFLICT かつ T1 の元紐づけ維持
    expectErr(await cli(['task', 'link-issue', t1Id, 'owner/RepoA#99', '--replace']), 1, 'CONFLICT');
    expect(getRecord(expectOk(await cli(['task', 'show', t1Id])), 'task')['issue']).toEqual({
      repo: 'owner/RepoA',
      number: 3,
    });

    // 6. unlink 冪等性
    expectOk(await cli(['task', 'unlink-issue', t1Id]));
    expectOk(await cli(['task', 'unlink-issue', t1Id]));
    expectOk(await cli(['task', 'unlink-pr', t1Id]));
    expectOk(await cli(['task', 'unlink-pr', t1Id]));

    // 7. 完了済みタスクへの操作拒否
    expectErr(await cli(['task', 'link-issue', t3Id, 'owner/RepoA#1']), 1, 'ALREADY_COMPLETED');
    expectErr(await cli(['task', 'unlink-issue', t3Id]), 1, 'ALREADY_COMPLETED');
    expectErr(await cli(['task', 'link-pr', t3Id, 'owner/RepoB#1']), 1, 'ALREADY_COMPLETED');
    expectErr(await cli(['task', 'unlink-pr', t3Id]), 1, 'ALREADY_COMPLETED');
  });
});

// ADR-0049
// ADR-0050
// ADR-0051
// ADR-0052
// ADR-0056
describe('AC-7: タスクの関連リンク（task_urls）の参照・追加・更新・削除と制約', (): void => {
  it('5件上限・https制約・ラベル制約・更新・冪等削除・完了済み保護を守る', async (): Promise<void> => {
    expectOk(await cli(['project', 'create', 'P1']));
    const t1Id = String(
      getNumber(getRecord(expectOk(await cli(['task', 'create', 'T1', '--project', 'P1'])), 'task'), 'id'),
    );
    const t2Id = String(
      getNumber(getRecord(expectOk(await cli(['task', 'create', 'T2', '--project', 'P1'])), 'task'), 'id'),
    );

    // 1. 5 件追加（trim・ラベルなし ""・GitHub URL・重複 URL）
    const add1 = expectOk(
      await cli(['task', 'url', 'add', t1Id, ' https://example.com/doc ', '--label', ' 設計書 ']),
    );
    const url1 = getRecord(add1, 'url');
    expect(url1['url']).toBe('https://example.com/doc');
    expect(url1['label']).toBe('設計書');
    const url1Id = String(getNumber(url1, 'id'));

    const add2 = expectOk(await cli(['task', 'url', 'add', t1Id, 'https://example.com/nolabel']));
    expect(getRecord(add2, 'url')['label']).toBe('');
    expectOk(await cli(['task', 'url', 'add', t1Id, 'https://github.com/owner/repo/issues/1']));
    expectOk(await cli(['task', 'url', 'add', t1Id, 'https://example.com/doc']));
    expectOk(await cli(['task', 'url', 'add', t1Id, 'https://example.com/5']));

    // 6 件目拒否
    expectErr(await cli(['task', 'url', 'add', t1Id, 'https://example.com/6']), 1, 'CONFLICT');

    // 2. 不正 URL / 不正ラベル
    expectErr(await cli(['task', 'url', 'add', t2Id, 'http://example.com']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['task', 'url', 'add', t2Id, 'not-a-url']), 2, 'INVALID_ARGUMENT');
    expectErr(
      await cli(['task', 'url', 'add', t2Id, `https://example.com/${'a'.repeat(1981)}`]),
      2,
      'INVALID_ARGUMENT',
    );
    expectErr(
      await cli(['task', 'url', 'add', t2Id, 'https://example.com/ok', '--label', 'x'.repeat(101)]),
      2,
      'INVALID_ARGUMENT',
    );

    const t2UrlId = String(
      getNumber(
        getRecord(expectOk(await cli(['task', 'url', 'add', t2Id, 'https://example.com/t2'])), 'url'),
        'id',
      ),
    );

    // 3. list 追加順と task show の一致
    const listed = getArray(expectOk(await cli(['task', 'url', 'list', t1Id])), 'urls');
    expect(listed).toHaveLength(5);
    const shownUrls = getArray(getRecord(expectOk(await cli(['task', 'show', t1Id])), 'task'), 'urls');
    expect(shownUrls).toEqual(listed);

    // 4. update
    const updLabel = expectOk(
      await cli(['task', 'url', 'update', t1Id, url1Id, '--label', '更新ラベル']),
    );
    expect(getRecord(updLabel, 'url')['label']).toBe('更新ラベル');
    expect(getRecord(updLabel, 'url')['url']).toBe('https://example.com/doc');

    const updUrl = expectOk(
      await cli(['task', 'url', 'update', t1Id, url1Id, '--url', 'https://example.com/updated']),
    );
    expect(getRecord(updUrl, 'url')['url']).toBe('https://example.com/updated');
    expect(getRecord(updUrl, 'url')['label']).toBe('更新ラベル');

    expectErr(await cli(['task', 'url', 'update', t1Id, url1Id]), 2, 'INVALID_ARGUMENT');
    expectErr(
      await cli(['task', 'url', 'update', t1Id, url1Id, '--url', 'http://example.com']),
      2,
      'INVALID_ARGUMENT',
    );
    expectErr(
      await cli(['task', 'url', 'update', t1Id, url1Id, '--label', 'x'.repeat(101)]),
      2,
      'INVALID_ARGUMENT',
    );
    expectErr(await cli(['task', 'url', 'update', t1Id, '99999', '--label', 'a']), 3, 'NOT_FOUND');
    expectErr(await cli(['task', 'url', 'update', t1Id, t2UrlId, '--label', 'a']), 3, 'NOT_FOUND');

    // 5. remove（存在しない・別タスク URL は成功扱い、存在しない task-id は NOT_FOUND）
    const rm1 = expectOk(await cli(['task', 'url', 'remove', t1Id, url1Id]));
    expect(getArray(rm1, 'urls')).toHaveLength(4);
    expectOk(await cli(['task', 'url', 'remove', t1Id, '99999']));
    expectOk(await cli(['task', 'url', 'remove', t1Id, t2UrlId]));
    // T2 のリンクは消えていないこと
    expect(getArray(expectOk(await cli(['task', 'url', 'list', t2Id])), 'urls')).toHaveLength(1);
    expectErr(await cli(['task', 'url', 'remove', '99999', url1Id]), 3, 'NOT_FOUND');

    // 6. 完了済みタスクの保護と list 参照可
    expectOk(await cli(['task', 'complete', t1Id]));
    expectErr(await cli(['task', 'url', 'add', t1Id, 'https://example.com/x']), 1, 'ALREADY_COMPLETED');
    expectErr(
      await cli(['task', 'url', 'update', t1Id, url1Id, '--label', 'x']),
      1,
      'ALREADY_COMPLETED',
    );
    expectErr(await cli(['task', 'url', 'remove', t1Id, url1Id]), 1, 'ALREADY_COMPLETED');
    expect(getArray(expectOk(await cli(['task', 'url', 'list', t1Id])), 'urls')).toHaveLength(4);
  });
});

// ADR-0056
describe('AC-8: 既存 ADR 制約・バリデーション・config.json・ステージ突き合わせの遵守', (): void => {
  it('config.repos 非取り込み・名前規約・repo 重複・gh 失敗・remove-repo 抑止・config エラー・stage 不一致を守る', async (): Promise<void> => {
    // 1. 正常な config.json に repos があっても CLI から自動取り込みしない
    fs.writeFileSync(
      path.join(dataDir, 'config.json'),
      JSON.stringify({ repos: ['owner/repo'], labels: { inProgress: 'in progress' } }),
    );
    expect(getArray(expectOk(await cli(['project', 'list'])), 'projects')).toEqual([]);

    // 2. プロジェクト名規約
    expectErr(await cli(['project', 'create', '   ']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['project', 'create', 'a'.repeat(51)]), 2, 'INVALID_ARGUMENT');
    expectOk(await cli(['project', 'create', 'Alpha', '--repo', 'owner/repoa']));
    expectErr(await cli(['project', 'create', 'Alpha']), 1, 'CONFLICT');
    expectOk(await cli(['project', 'create', 'alpha']));

    // 3. 複数 --repo で 1 件失敗したら作られない / 同一・他プロジェクト重複 / gh 失敗
    expectErr(
      await cli(['project', 'create', 'PartialFail', '--repo', 'owner/repob', '--repo', 'owner/nope']),
      1,
      'GH_ERROR',
    );
    expect(getArray(expectOk(await cli(['project', 'list'])), 'projects')).toHaveLength(2);

    expectErr(await cli(['project', 'add-repo', 'Alpha', 'OWNER/REPOA']), 1, 'CONFLICT');
    expectErr(await cli(['project', 'add-repo', 'alpha', 'owner/repoa']), 1, 'CONFLICT');
    expectErr(await cli(['project', 'create', 'DupRepo', '--repo', 'owner/repoa']), 1, 'CONFLICT');
    expectErr(await cli(['project', 'add-repo', 'alpha', 'owner/nope']), 1, 'GH_ERROR');

    // 4. 未完了タスクが紐づくリポジトリは外せず、完了後は外せる（ADR-0019）
    const linked = getRecord(
      expectOk(
        await cli(['task', 'create', '紐づけ', '--project', 'Alpha', '--issue', 'owner/RepoA#1']),
      ),
      'task',
    );
    const blockedErr = expectErr(
      await cli(['project', 'remove-repo', 'Alpha', 'owner/RepoA']),
      1,
      'BLOCKED',
    );
    expect(getString(blockedErr, 'message')).toContain('1');
    expectOk(await cli(['task', 'complete', String(getNumber(linked, 'id'))]));
    expectOk(await cli(['project', 'remove-repo', 'Alpha', 'owner/RepoA']));

    // 5. config.json エラー時: プロジェクト変更全拒否 / list & task create は成功
    fs.writeFileSync(path.join(dataDir, 'config.json'), '{broken-json');
    expectErr(await cli(['project', 'create', 'NewP']), 1, 'CONFIG_ERROR');
    expectErr(await cli(['project', 'rename', 'Alpha', 'Alpha2']), 1, 'CONFIG_ERROR');
    expectErr(await cli(['project', 'add-repo', 'Alpha', 'owner/repob']), 1, 'CONFIG_ERROR');
    expectErr(await cli(['project', 'remove-repo', 'Alpha', 'owner/repoa']), 1, 'CONFIG_ERROR');
    expectErr(await cli(['project', 'delete', 'Alpha', '--yes']), 1, 'CONFIG_ERROR');
    expectOk(await cli(['project', 'list']));
    expectOk(await cli(['task', 'create', '設定エラー中でも作成可', '--project', 'Alpha']));

    // 6. stages テーブル不一致で DB_ERROR
    fs.unlinkSync(path.join(dataDir, 'config.json'));
    const rawDb = new Database(path.join(dataDir, 'naniyaru.db'));
    try {
      rawDb.exec("INSERT INTO stages (name) VALUES ('extraStage')");
    } finally {
      rawDb.close();
    }
    expectErr(await cli(['project', 'list']), 1, 'DB_ERROR');
  });
});

// ADR-0056
describe('AC-9: アプリ未起動時のローカル DB 動作と永続化', (): void => {
  it('ソケット不在時に全書き込みが notified: false で成功し永続化される', async (): Promise<void> => {
    const p = expectOk(await cli(['project', 'create', 'Offline']));
    expect(p['notified']).toBe(false);
    const c = expectOk(await cli(['task', 'create', '永続タスク', '--project', 'Offline']));
    expect(c['notified']).toBe(false);
    const id = String(getNumber(getRecord(c, 'task'), 'id'));
    const m = expectOk(await cli(['task', 'memo', id, '保存メモ']));
    expect(m['notified']).toBe(false);
    const u = expectOk(await cli(['task', 'url', 'add', id, 'https://example.com/a', '--label', 'A']));
    expect(u['notified']).toBe(false);

    const listed = getArray(expectOk(await cli(['task', 'list', '--project', 'Offline'])), 'tasks');
    expect(listed).toHaveLength(1);
    const shown = getRecord(expectOk(await cli(['task', 'show', id])), 'task');
    expect(shown['memo']).toBe('保存メモ');
    expect(getArray(shown, 'urls')).toHaveLength(1);
  });
});

// ADR-0057
describe('AC-10: リロード通知の自動送信・--no-notify・明示的 reload コマンド', (): void => {
  it('コマンド別の通知ペイロード・--no-notify・reload 各種分岐を正しく処理する', async (): Promise<void> => {
    const received: ReloadRequest[] = [];
    const sock = path.join(dataDir, 'naniyaru.sock');
    const server = await startReloadServer(sock, (req: ReloadRequest): void => {
      received.push(req);
    });
    servers.push(server);

    // DB 未作成時の引数なし reload / reload --refresh
    const r0 = expectOk(await cli(['reload']));
    expect(r0).toEqual({ reloaded: true, refreshed: false, projectIds: null });
    expect(fs.existsSync(path.join(dataDir, 'naniyaru.db'))).toBe(false);

    const rAll = expectOk(await cli(['reload', '--refresh']));
    expect(rAll).toEqual({ reloaded: true, refreshed: true, projectIds: null });
    expect(fs.existsSync(path.join(dataDir, 'naniyaru.db'))).toBe(false);
    expect(received.at(-1)?.refreshAll).toBe(true);

    // project create（repo なし / repo あり）
    const pNoRepo = expectOk(await cli(['project', 'create', 'NoRepo']));
    expect(pNoRepo['notified']).toBe(true);
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();

    const pWithRepo = expectOk(await cli(['project', 'create', 'WithRepo', '--repo', 'owner/repoa']));
    expect(pWithRepo['notified']).toBe(true);
    const pid = getNumber(getRecord(pWithRepo, 'project'), 'id');
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);

    // project rename
    expect(expectOk(await cli(['project', 'rename', 'WithRepo', 'Main']))['notified']).toBe(true);
    expect(received.at(-1)?.projectIds).toEqual([pid]);
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();
    expect(received.at(-1)?.suppressReady).toBeUndefined();

    // task create（--stage ready）
    const tReady = getRecord(
      expectOk(await cli(['task', 'create', 'ReadyTask', '--project', 'Main', '--stage', 'ready'])),
      'task',
    );
    const tReadyId = getNumber(tReady, 'id');
    expect(received.at(-1)?.suppressReady).toEqual([
      { projectId: pid, op: { kind: 'create', id: tReadyId } },
    ]);

    // task create（--stage inProgress のみ → suppressReady なし）
    const tInProg = getRecord(
      expectOk(await cli(['task', 'create', 'InProg', '--project', 'Main', '--stage', 'inProgress'])),
      'task',
    );
    const tInProgId = getNumber(tInProg, 'id');
    expect(received.at(-1)?.suppressReady).toBeUndefined();

    // task create（--issue 付き）
    const tIssue = getRecord(
      expectOk(
        await cli([
          'task',
          'create',
          'IssueTask',
          '--project',
          'Main',
          '--stage',
          'inProgress',
          '--issue',
          'owner/RepoA#1',
        ]),
      ),
      'task',
    );
    expect(received.at(-1)?.suppressLinkTaskIds).toEqual([
      { projectId: pid, taskId: getNumber(tIssue, 'id') },
    ]);
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);

    // task create（--pr 付き）
    expectOk(
      await cli([
        'task',
        'create',
        'PrTask',
        '--project',
        'Main',
        '--stage',
        'inProgress',
        '--pr',
        'owner/RepoA#2',
      ]),
    );
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);
    expect(received.at(-1)?.suppressLinkTaskIds).toBeUndefined();

    // task stage ready vs inProgress
    expectOk(await cli(['task', 'stage', String(tInProgId), 'ready']));
    expect(received.at(-1)?.suppressReady).toEqual([
      { projectId: pid, op: { kind: 'setStage', id: tInProgId, stage: 'ready' } },
    ]);

    expectOk(await cli(['task', 'stage', String(tInProgId), 'inProgress']));
    expect(received.at(-1)?.suppressReady).toBeUndefined();
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();

    // task memo / task url add / task complete
    expect(expectOk(await cli(['task', 'memo', String(tReadyId), 'メモ']))['notified']).toBe(true);
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();
    expect(received.at(-1)?.suppressReady).toBeUndefined();

    expect(
      expectOk(await cli(['task', 'url', 'add', String(tReadyId), 'https://example.com/1']))[
        'notified'
      ],
    ).toBe(true);
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();

    // task link-issue / unlink-issue / link-pr / unlink-pr
    expectOk(await cli(['task', 'link-issue', String(tReadyId), 'owner/RepoA#10']));
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);
    expect(received.at(-1)?.suppressLinkTaskIds).toEqual([{ projectId: pid, taskId: tReadyId }]);

    expectOk(await cli(['task', 'unlink-issue', String(tReadyId)]));
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);

    expectOk(await cli(['task', 'link-pr', String(tReadyId), 'owner/RepoA#11']));
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);

    expectOk(await cli(['task', 'unlink-pr', String(tReadyId)]));
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);

    // project add-repo / remove-repo
    expectOk(await cli(['project', 'add-repo', 'Main', 'owner/repob']));
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);
    expectOk(await cli(['project', 'remove-repo', 'Main', 'owner/repob']));
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);

    // task complete
    expect(expectOk(await cli(['task', 'complete', String(tReadyId)]))['notified']).toBe(true);
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();

    // project delete --yes（projectIds 省略、refreshProjectIds・抑止なし）
    expectOk(await cli(['project', 'delete', 'NoRepo', '--yes']));
    expect(received.at(-1)?.projectIds).toBeUndefined();
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();
    expect(received.at(-1)?.suppressReady).toBeUndefined();

    // --no-notify
    const countBefore = received.length;
    const noNotify = expectOk(
      await cli(['task', 'rename', String(tInProgId), '通知なし', '--no-notify']),
    );
    expect(noNotify['notified']).toBe(false);
    expect(received).toHaveLength(countBefore);

    // reload --project <name>（--refresh なし / あり）と存在しない --project
    const rProj = expectOk(await cli(['reload', '--project', 'Main']));
    expect(rProj).toEqual({ reloaded: true, refreshed: false, projectIds: [pid] });
    expect(received.at(-1)?.projectIds).toEqual([pid]);
    expect(received.at(-1)?.refreshProjectIds).toBeUndefined();
    expect(received.at(-1)?.refreshAll).toBeFalsy();

    const rProjRef = expectOk(await cli(['reload', '--refresh', '--project', 'Main']));
    expect(rProjRef).toEqual({ reloaded: true, refreshed: true, projectIds: [pid] });
    expect(received.at(-1)?.refreshProjectIds).toEqual([pid]);

    expectErr(await cli(['reload', '--project', 'missing']), 3, 'NOT_FOUND');

    // サーバー停止中の reload
    await server.close();
    servers.pop();
    expectErr(await cli(['reload']), 1, 'APP_NOT_RUNNING');
  });
});

// ADR-0056
describe('AC-13: プロジェクトの指定と自動解決', (): void => {
  it('名前優先・ID・先頭ゼロ・NANIYARU_PROJECT・git remote 各種・1件/0件/複数件を正しく解決する', async (): Promise<void> => {
    expectOk(await cli(['project', 'create', 'P1', '--repo', 'owner/repo-one']));
    expectOk(await cli(['project', 'create', 'P2', '--repo', 'owner/repo-two']));
    expectOk(await cli(['project', 'create', '1']));

    // 1. 名前 "1" が ID 1 より優先される、ID 2 は解決、01 / missing は NOT_FOUND
    expect(getRecord(expectOk(await cli(['project', 'show', '1'])), 'project')['id']).toBe(3);
    expectOk(await cli(['task', 'create', 'InNamed1', '--project', '1']));
    expect(getArray(expectOk(await cli(['task', 'list', '--project', '1'])), 'tasks')).toHaveLength(1);
    expect(getRecord(expectOk(await cli(['project', 'show', '2'])), 'project')['name']).toBe('P2');
    expectErr(await cli(['project', 'show', '01']), 3, 'NOT_FOUND');
    expectErr(await cli(['project', 'show', 'missing']), 3, 'NOT_FOUND');

    // 2. NANIYARU_PROJECT が cwd より優先、不存在なら NOT_FOUND
    const repoSsh = path.join(tmpRoot, 'git-ssh');
    initGitRepo(repoSsh, { origin: 'git@github.com:OWNER/repo-one.git' });

    const envShow = expectOk(
      await cli(['project', 'show'], { env: { NANIYARU_PROJECT: 'P2' }, cwd: repoSsh }),
    );
    expect(getRecord(envShow, 'project')['name']).toBe('P2');
    const envCreate = expectOk(
      await cli(['task', 'create', 'EnvTask'], { env: { NANIYARU_PROJECT: 'P2' }, cwd: repoSsh }),
    );
    expect(getRecord(envCreate, 'task')['projectName']).toBe('P2');
    expect(
      getArray(
        expectOk(await cli(['task', 'list'], { env: { NANIYARU_PROJECT: 'P2' }, cwd: repoSsh })),
        'tasks',
      ),
    ).toHaveLength(1);

    expectErr(
      await cli(['task', 'list'], { env: { NANIYARU_PROJECT: 'missing' }, cwd: repoSsh }),
      3,
      'NOT_FOUND',
    );

    // 3. git remote 各種（SSH / HTTPS / .git なし / ssh:// / origin 優先 / origin 不在時他 remote 名前順）
    const repoHttps = path.join(tmpRoot, 'git-https');
    initGitRepo(repoHttps, { origin: 'https://github.com/owner/repo-one.git' });
    const repoHttpsNoGit = path.join(tmpRoot, 'git-https-nogit');
    initGitRepo(repoHttpsNoGit, { origin: 'https://github.com/owner/repo-one' });
    const repoSshUrl = path.join(tmpRoot, 'git-ssh-url');
    initGitRepo(repoSshUrl, { origin: 'ssh://git@github.com/owner/repo-one.git' });
    const repoOriginPriority = path.join(tmpRoot, 'git-origin-priority');
    initGitRepo(repoOriginPriority, {
      aaa: 'https://github.com/owner/repo-two.git',
      origin: 'https://github.com/owner/repo-one.git',
    });
    const repoOtherRemote = path.join(tmpRoot, 'git-other-remote');
    initGitRepo(repoOtherRemote, {
      zzz: 'https://github.com/owner/repo-one.git',
      bbb: 'https://github.com/owner/repo-two.git',
    });

    for (const repoDir of [repoSsh, repoHttps, repoHttpsNoGit, repoSshUrl, repoOriginPriority]) {
      const s = expectOk(await cli(['project', 'show'], { cwd: repoDir }));
      expect(getRecord(s, 'project')['name']).toBe('P1');
    }
    const createdByGit = expectOk(await cli(['task', 'create', 'GitTask'], { cwd: repoHttpsNoGit }));
    expect(getRecord(createdByGit, 'task')['projectName']).toBe('P1');
    expect(getArray(expectOk(await cli(['task', 'list'], { cwd: repoSshUrl })), 'tasks')).toHaveLength(
      1,
    );

    const otherShow = expectOk(await cli(['project', 'show'], { cwd: repoOtherRemote }));
    expect(getRecord(otherShow, 'project')['name']).toBe('P2');

    // 5. 複数件 DB で git 外 → PROJECT_REQUIRED + hint に候補
    const nonGitDir = path.join(tmpRoot, 'non-git');
    fs.mkdirSync(nonGitDir, { recursive: true });
    const reqErr = expectErr(await cli(['task', 'list'], { cwd: nonGitDir }), 2, 'PROJECT_REQUIRED');
    const hint = getString(reqErr, 'hint');
    expect(hint).toContain('P1');
    expect(hint).toContain('P2');

    // 4. 0 件 DB → PROJECT_REQUIRED、1 件 DB → 自動選択（git 外 & remote 未一致）
    const emptyDataDir = path.join(tmpRoot, 'empty-data');
    fs.mkdirSync(emptyDataDir, { recursive: true });
    expectErr(
      await cli(['--data-dir', emptyDataDir, 'task', 'list'], { cwd: nonGitDir }),
      2,
      'PROJECT_REQUIRED',
    );

    expectOk(await cli(['--data-dir', emptyDataDir, 'project', 'create', 'OnlyOne']));
    expectOk(await cli(['--data-dir', emptyDataDir, 'task', 'list'], { cwd: nonGitDir }));
    const unmatchedGit = path.join(tmpRoot, 'git-unmatched');
    initGitRepo(unmatchedGit, { origin: 'https://github.com/other/unknown.git' });
    expectOk(await cli(['--data-dir', emptyDataDir, 'task', 'list'], { cwd: unmatchedGit }));
  });
});

// ADR-0056
describe('AC-14: 出力形式・終了コード・グローバルオプション配置・status・--help・--version', (): void => {
  it('JSON / text / オプション優先・前後配置・未知入力・status 5分岐・help / version を満たす', async (): Promise<void> => {
    const pkgRaw = fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8');
    const pkgVersion = getString(parseJson(pkgRaw), 'version');

    // 5. DB 未作成時の --help / -h / task --help / --version / -v（DB を作らない）
    for (const args of [['--help'], ['-h'], ['task', '--help']]) {
      const h = await cli(args);
      expect(h.exitCode).toBe(0);
      expect(h.stdout.length).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(dataDir, 'naniyaru.db'))).toBe(false);
    }
    for (const args of [['--version'], ['-v']]) {
      const v = await cli(args);
      expect(v.exitCode).toBe(0);
      expect(v.stdout.trim()).toBe(pkgVersion);
      expect(fs.existsSync(path.join(dataDir, 'naniyaru.db'))).toBe(false);
    }

    // 4(a). DB 未作成時の status（DB を作らない）
    const stEmpty = expectOk(await cli(['status']));
    expect(stEmpty['dataDir']).toBe(dataDir);
    expect(stEmpty['dbPath']).toBe(path.join(dataDir, 'naniyaru.db'));
    expect(stEmpty['dbExists']).toBe(false);
    expect(stEmpty['configOk']).toBe(true);
    expect(stEmpty['configError']).toBeNull();
    expect(stEmpty['appRunning']).toBe(false);
    expect(stEmpty['detectedProject']).toBeNull();
    expect(fs.existsSync(path.join(dataDir, 'naniyaru.db'))).toBe(false);

    // 1 & 2. グローバルオプション前後配置・--format text / NANIYARU_FORMAT / 優先順 / 不正値
    expectOk(await cli(['project', 'create', 'Solo', '--data-dir', dataDir, '--no-notify']));

    const textRes = await cli(['project', 'list', '--format', 'text']);
    expect(textRes.exitCode).toBe(0);
    expect(textRes.stderr).toBe('');
    expect(textRes.stdout).toContain('Solo');
    expect((): unknown => JSON.parse(textRes.stdout)).toThrow();

    const envTextRes = await cli(['project', 'list'], { env: { NANIYARU_FORMAT: 'text' } });
    expect(envTextRes.exitCode).toBe(0);
    expect(envTextRes.stdout).toContain('Solo');

    // --format json が NANIYARU_FORMAT=text より優先
    expectOk(
      await cli(['--format', 'json', 'project', 'list'], { env: { NANIYARU_FORMAT: 'text' } }),
    );

    const textErr = await cli(['project', 'show', 'missing', '--format', 'text']);
    expect(textErr.exitCode).toBe(3);
    expect(textErr.stdout).toBe('');
    expect(textErr.stderr.length).toBeGreaterThan(0);

    expectErr(await cli(['--format', 'yaml', 'project', 'list']), 2, 'INVALID_ARGUMENT');

    // 3. 未知のコマンド・未知のオプション
    expectErr(await cli(['unknown-cmd']), 2, 'INVALID_ARGUMENT');
    expectErr(await cli(['project', 'list', '--unknown-flag']), 2, 'INVALID_ARGUMENT');

    // 4(b). DB あり・自動解決成功時の status
    const stDetected = expectOk(await cli(['status']));
    expect(stDetected['dbExists']).toBe(true);
    expect(stDetected['detectedProject']).toEqual({ id: 1, name: 'Solo' });

    // 4(c). プロジェクト未解決時の status（エラーにせず null）
    expectOk(await cli(['project', 'create', 'Second']));
    const stUnresolved = expectOk(await cli(['status']));
    expect(stUnresolved['detectedProject']).toBeNull();

    // 4(d). 不正な config.json 配置時の status
    fs.writeFileSync(path.join(dataDir, 'config.json'), '{bad');
    const stBadCfg = expectOk(await cli(['status']));
    expect(stBadCfg['configOk']).toBe(false);
    expect(typeof stBadCfg['configError']).toBe('string');

    // 4(e). リロードサーバー起動中の status
    const srv = await startReloadServer(path.join(dataDir, 'naniyaru.sock'), (): void => undefined);
    servers.push(srv);
    const stRunning = expectOk(await cli(['status']));
    expect(stRunning['appRunning']).toBe(true);
  });
});

// ADR-0056
describe('AC-16: データディレクトリの分離と既定パス', (): void => {
  it('NANIYARU_DATA_DIR と --data-dir 優先（DB / config / sock）および既定 HOME パスを守る', async (): Promise<void> => {
    const dirA = path.join(tmpRoot, 'dirA');
    const dirB = path.join(tmpRoot, 'dirB');
    const dirC = path.join(tmpRoot, 'dirC');
    const fakeHome = path.join(tmpRoot, 'fake-home');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.mkdirSync(dirC, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'config.json'), '{broken');

    const srv = await startReloadServer(path.join(dirB, 'naniyaru.sock'), (): void => undefined);
    servers.push(srv);

    // NANIYARU_DATA_DIR=dirA のみ → dirA の config.json エラーで拒否
    expectErr(
      await runCli({
        argv: ['project', 'create', 'A'],
        env: makeEnv({ HOME: fakeHome, NANIYARU_DATA_DIR: dirA }),
        cwd: tmpRoot,
      }),
      1,
      'CONFIG_ERROR',
    );

    // --data-dir dirB が優先 → dirB に DB 作成かつ dirB のソケットへ通知、NANIYARU_DATA_DIR (dirC) と既定 HOME 側には作られない
    const created = expectOk(
      await runCli({
        argv: ['--data-dir', dirB, 'project', 'create', 'B'],
        env: makeEnv({ HOME: fakeHome, NANIYARU_DATA_DIR: dirC }),
        cwd: tmpRoot,
      }),
    );
    expect(created['notified']).toBe(true);
    expect(fs.existsSync(path.join(dirB, 'naniyaru.db'))).toBe(true);
    expect(fs.existsSync(path.join(dirC, 'naniyaru.db'))).toBe(false);
    expect(
      fs.existsSync(path.join(fakeHome, 'Library', 'Application Support', 'naniyaru', 'naniyaru.db')),
    ).toBe(false);

    // 未指定時の既定パス
    const stDefault = expectOk(
      await runCli({
        argv: ['status'],
        env: makeEnv({ HOME: fakeHome }),
        cwd: tmpRoot,
      }),
    );
    expect(stDefault['dataDir']).toBe(
      path.join(fakeHome, 'Library', 'Application Support', 'naniyaru'),
    );
  });
});

// ADR-0056
describe('AC-18: メモ本文の不要な非露出', (): void => {
  it('成功・超過エラー時の通知ペイロード・stderr・データディレクトリにメモ本文が漏れない', async (): Promise<void> => {
    const received: ReloadRequest[] = [];
    const srv = await startReloadServer(path.join(dataDir, 'naniyaru.sock'), (req: ReloadRequest): void => {
      received.push(req);
    });
    servers.push(srv);

    expectOk(await cli(['project', 'create', 'Sec']));
    const secret = 'TOP_SECRET_MEMO_TOKEN_98765';
    const longSecret = `${secret}${'z'.repeat(20_000)}`;

    // task create --memo 成功・失敗
    const created = getRecord(
      expectOk(await cli(['task', 'create', 'T1', '--project', 'Sec', '--memo', secret])),
      'task',
    );
    const id = String(getNumber(created, 'id'));
    const createFail = await cli([
      'task',
      'create',
      'T2',
      '--project',
      'Sec',
      '--memo',
      longSecret,
    ]);
    expectErr(createFail, 2, 'INVALID_ARGUMENT');
    expect(createFail.stderr).not.toContain(secret);

    // task memo 成功・失敗
    expectOk(await cli(['task', 'memo', id, secret]));
    const memoFail = await cli(['task', 'memo', id, longSecret]);
    expectErr(memoFail, 2, 'INVALID_ARGUMENT');
    expect(memoFail.stderr).not.toContain(secret);

    // ソケット通知ペイロードにメモ本文が含まれない
    expect(JSON.stringify(received)).not.toContain(secret);

    // データディレクトリ内に DB 以外のログファイルが作られていないこと
    const entries = fs.readdirSync(dataDir);
    const nonDbFiles = entries.filter(
      (f) => !f.startsWith('naniyaru.db') && f !== 'naniyaru.sock' && f !== 'config.json',
    );
    expect(nonDbFiles).toEqual([]);
  });
});

// ADR-0056
describe('AC-19: 外部コマンド実行時のシェル非経由', (): void => {
  it('git・gh ともに親プロセスがテストプロセス自身で、メタ文字展開・任意コマンド実行が起きない', async (): Promise<void> => {
    const pwnedFile = path.join(tmpRoot, 'pwned');
    const evilRemoteName = `r;$(touch ${pwnedFile})`;

    const customBin = path.join(tmpRoot, 'evil-bin');
    fs.mkdirSync(customBin, { recursive: true });
    writeFakeGh(customBin, { repos: { 'owner/repo': 'owner/repo' } }, ghLogPath);
    writeFakeGit(
      customBin,
      { [evilRemoteName]: 'https://github.com/owner/repo.git' },
      gitLogPath,
    );

    const customEnv = { PATH: `${customBin}${path.delimiter}${process.env['PATH'] ?? '/usr/bin:/bin'}` };

    // 1. gh 経路: 正常系 + メタ文字入り --repo 拒否
    expectOk(
      await cli(['project', 'create', 'Safe', '--repo', 'owner/repo'], { env: customEnv }),
    );
    const ghEntries = fs
      .readFileSync(ghLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => parseJson(line));
    expect(ghEntries).toHaveLength(1);
    expect(ghEntries[0]?.['ppid']).toBe(process.pid);
    expect(getArray(ghEntries[0] ?? {}, 'argv')).toContain('owner/repo');

    // メタ文字入り --repo はバリデーションで拒否され gh が追加実行されない
    expectErr(
      await cli(['project', 'add-repo', 'Safe', `owner/repo;$(touch ${pwnedFile})`], {
        env: customEnv,
      }),
      2,
      'INVALID_ARGUMENT',
    );
    const ghEntriesAfter = fs.readFileSync(ghLogPath, 'utf8').trim().split('\n');
    expect(ghEntriesAfter).toHaveLength(1);

    // 2. git 経路: メタ文字を含む remote 名で task list 自動解決
    expectOk(await cli(['project', 'create', 'Other']));
    expectOk(await cli(['task', 'list'], { env: customEnv }));
    expect(fs.existsSync(pwnedFile)).toBe(false);

    const gitEntries = fs
      .readFileSync(gitLogPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => parseJson(line));
    expect(gitEntries.length).toBeGreaterThan(0);
    for (const entry of gitEntries) {
      expect(entry['ppid']).toBe(process.pid);
      const argv = getArray(entry, 'argv');
      if (argv[0] === 'remote' && argv[1] === 'get-url') {
        expect(argv[2]).toBe(evilRemoteName);
      }
    }
  });
});
