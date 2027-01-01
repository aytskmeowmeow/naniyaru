import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, openProjectStore, openTaskStore } from '../main/db';
import {
  reloadSocketPath,
  startReloadServer,
  type ReloadRequest,
  type ReloadServer,
} from '../main/reloadServer';
import { runCli, type CliRunResult } from './run';

let dir: string;
const servers: ReloadServer[] = [];

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-cli-unit-'));
});

afterEach(async (): Promise<void> => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s) await s.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseJson(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error(`expected JSON object, got: ${text}`);
  }
  return parsed;
}

function makeFakeGh(binDir: string, mapping: Record<string, string>): void {
  fs.mkdirSync(binDir, { recursive: true });
  const cases = Object.entries(mapping)
    .map(
      ([repo, nameWithOwner]) =>
        `  "${repo}") printf '{"nameWithOwner":"${nameWithOwner}"}\\n'; exit 0 ;;`,
    )
    .join('\n');
  fs.writeFileSync(
    path.join(binDir, 'gh'),
    `#!/bin/sh
if [ "$1" = "repo" ] && [ "$2" = "view" ]; then
  case "$3" in
${cases}
    *) echo "Could not resolve to a Repository" >&2; exit 1 ;;
  esac
fi
exit 1
`,
    { mode: 0o755 },
  );
}

function run(
  argv: string[],
  extra: { env?: Record<string, string | undefined>; cwd?: string; stdin?: string } = {},
): Promise<CliRunResult> {
  return runCli({
    argv: ['--data-dir', dir, ...argv],
    env: extra.env ?? { PATH: '' },
    cwd: extra.cwd ?? dir,
    stdin: extra.stdin,
  });
}

describe('CLI unit tests', () => {
  it('status は DB 未存在時に新規作成せず dbExists: false を返す', async () => {
    const res = await run(['status']);
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toBe('');
    const body = parseJson(res.stdout);
    expect(body).toEqual({
      ok: true,
      data: {
        dataDir: dir,
        dbPath: path.join(dir, 'naniyaru.db'),
        dbExists: false,
        configOk: true,
        configError: null,
        appRunning: false,
        detectedProject: null,
      },
    });
    expect(fs.existsSync(path.join(dir, 'naniyaru.db'))).toBe(false);
  });

  it('プロジェクトの CRUD・config.json 破損時の拒否・--yes 確認を正しく処理する', async () => {
    const binDir = path.join(dir, 'bin');
    makeFakeGh(binDir, { 'me/api': 'Me/API', 'me/web': 'me/web' });
    const env = { PATH: binDir };

    // 作成（gh が返した nameWithOwner に揃う）
    const created = await run(
      ['project', 'create', 'alpha', '--repo', 'https://github.com/me/api'],
      {
        env,
      },
    );
    expect(created.exitCode).toBe(0);
    expect(parseJson(created.stdout)).toMatchObject({
      ok: true,
      data: {
        project: { id: 1, name: 'alpha', repos: ['Me/API'], taskCounts: { open: 0, done: 0 } },
        notified: false,
      },
    });

    // 同プロジェクト内重複追加は CONFLICT (1)
    const dup = await run(['project', 'add-repo', 'alpha', 'me/api'], { env });
    expect(dup.exitCode).toBe(1);
    expect(parseJson(dup.stderr)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });

    // 存在しないリポジトリの削除は NOT_FOUND (3)
    const missingRepo = await run(['project', 'remove-repo', 'alpha', 'me/other'], { env });
    expect(missingRepo.exitCode).toBe(3);
    expect(parseJson(missingRepo.stderr)).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });

    // config.json が壊れている間はプロジェクト変更を CONFIG_ERROR (1) で拒否（参照・タスク作成は可）
    fs.writeFileSync(path.join(dir, 'config.json'), '{broken');
    const renameBlocked = await run(['project', 'rename', '1', 'beta'], { env });
    expect(renameBlocked.exitCode).toBe(1);
    expect(parseJson(renameBlocked.stderr)).toMatchObject({
      ok: false,
      error: { code: 'CONFIG_ERROR' },
    });
    const listOk = await run(['project', 'list'], { env });
    expect(listOk.exitCode).toBe(0);
    const taskOk = await run(['task', 'create', 't1', '--project', 'alpha'], { env });
    expect(taskOk.exitCode).toBe(0);

    // config.json を修復
    fs.unlinkSync(path.join(dir, 'config.json'));

    // 未完了タスクがあると delete は BLOCKED (1)
    const deleteBlocked = await run(['project', 'delete', 'alpha', '--yes'], { env });
    expect(deleteBlocked.exitCode).toBe(1);
    expect(parseJson(deleteBlocked.stderr)).toMatchObject({
      ok: false,
      error: { code: 'BLOCKED' },
    });

    // タスク完了後、--yes 無しなら CONFIRMATION_REQUIRED (2)
    expect((await run(['task', 'complete', '1'])).exitCode).toBe(0);
    const needYes = await run(['project', 'delete', 'alpha'], { env });
    expect(needYes.exitCode).toBe(2);
    expect(parseJson(needYes.stderr)).toMatchObject({
      ok: false,
      error: { code: 'CONFIRMATION_REQUIRED' },
    });

    // --yes 付きで削除成功
    const deleted = await run(['project', 'delete', 'alpha', '--yes'], { env });
    expect(deleted.exitCode).toBe(0);
    expect(parseJson(deleted.stdout)).toMatchObject({
      ok: true,
      data: { archivedProjectId: 1, name: 'alpha', archivedDoneTasks: 1, notified: false },
    });
  });

  it('タスクの作成・更新・リンク付け替え・関連リンク・完了済み保護が仕様どおり動く', async () => {
    const db = openDatabase(dir);
    const projects = openProjectStore(db);
    const p1 = projects.create('proj1', ['Me/Repo']);
    if (!p1.ok) throw new Error(p1.reason);
    db.close();

    // プロジェクト外リポジトリ紐づけは CONFLICT (1) かつタスクを作成しない
    const badCreate = await run(['task', 'create', 'nope', '--issue', 'other/repo#1']);
    expect(badCreate.exitCode).toBe(1);
    expect(parseJson(badCreate.stderr)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(parseJson((await run(['task', 'list'])).stdout)).toMatchObject({
      ok: true,
      data: { tasks: [] },
    });

    // 作成（--memo-stdin・大文字小文字揃え）
    const created = await run(
      ['task', 'create', '作業1', '--stage', 'inProgress', '--issue', 'me/repo#9', '--memo-stdin'],
      { stdin: 'line1' },
    );
    expect(created.exitCode).toBe(0);
    expect(parseJson(created.stdout)).toMatchObject({
      ok: true,
      data: {
        task: {
          id: 1,
          title: '作業1',
          stage: 'inProgress',
          memo: 'line1',
          issue: { repo: 'Me/Repo', number: 9 },
          pr: null,
          urls: [],
        },
      },
    });

    // メモ追記・クリア
    expect((await run(['task', 'memo', '1', 'line2', '--append'])).exitCode).toBe(0);
    expect(parseJson((await run(['task', 'show', '1'])).stdout)).toMatchObject({
      data: { task: { memo: 'line1\nline2' } },
    });
    expect((await run(['task', 'memo', '1', '--clear'])).exitCode).toBe(0);
    expect(parseJson((await run(['task', 'show', '1'])).stdout)).toMatchObject({
      data: { task: { memo: '' } },
    });

    // 同じ Issue の再指定は --replace なしで CONFLICT、--replace ありで成功
    expect((await run(['task', 'link-issue', '1', 'me/repo#9'])).exitCode).toBe(1);
    expect((await run(['task', 'link-issue', '1', 'me/repo#9', '--replace'])).exitCode).toBe(0);

    // 関連リンク: 5 件まで追加可、6 件目は CONFLICT、存在しない ID の update は NOT_FOUND、remove は成功
    for (let i = 1; i <= 5; i += 1) {
      const r = await run([
        'task',
        'url',
        'add',
        '1',
        `https://example.com/${i}`,
        '--label',
        `L${i}`,
      ]);
      expect(r.exitCode).toBe(0);
    }
    const sixth = await run(['task', 'url', 'add', '1', 'https://example.com/6']);
    expect(sixth.exitCode).toBe(1);
    expect(parseJson(sixth.stderr)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });

    // 部分更新（ラベル空文字クリア）
    const upd = await run(['task', 'url', 'update', '1', '1', '--label', '']);
    expect(upd.exitCode).toBe(0);
    expect(parseJson(upd.stdout)).toMatchObject({
      data: { url: { id: 1, url: 'https://example.com/1', label: '' } },
    });

    expect((await run(['task', 'url', 'update', '1', '999', '--label', 'x'])).exitCode).toBe(3);
    expect((await run(['task', 'url', 'remove', '1', '999'])).exitCode).toBe(0);

    // 完了後は編集系が ALREADY_COMPLETED (1)
    expect((await run(['task', 'complete', '1'])).exitCode).toBe(0);
    const afterDone = await run(['task', 'rename', '1', 'new']);
    expect(afterDone.exitCode).toBe(1);
    expect(parseJson(afterDone.stderr)).toMatchObject({
      ok: false,
      error: { code: 'ALREADY_COMPLETED' },
    });
    // 完了済みでも show / url list は参照できる
    expect((await run(['task', 'show', '1'])).exitCode).toBe(0);
    expect((await run(['task', 'url', 'list', '1'])).exitCode).toBe(0);
  });

  it('自動リロード通知と --no-notify と明示 reload コマンドが動作する', async () => {
    const db = openDatabase(dir);
    const projects = openProjectStore(db);
    const p = projects.create('p', ['me/r']);
    if (!p.ok) throw new Error(p.reason);
    db.close();

    const received: ReloadRequest[] = [];
    const server = await startReloadServer(reloadSocketPath(dir), (req: ReloadRequest): void => {
      received.push(req);
    });
    servers.push(server);

    // task create（既定 backlog + --issue）。着手前に入らないので suppressReady は送らない
    const r1 = await run(['task', 'create', 't1', '--issue', 'me/r#1']);
    expect(r1.exitCode).toBe(0);
    expect(parseJson(r1.stdout)).toMatchObject({
      data: { notified: true, task: { stage: 'backlog' } },
    });
    expect(received[0]).toEqual({
      kind: 'reload',
      projectIds: [p.id],
      refreshProjectIds: [p.id],
      suppressLinkTaskIds: [{ projectId: p.id, taskId: 1 }],
    });

    // --no-notify で通知しない
    const r2 = await run(['task', 'rename', '1', 't1b', '--no-notify']);
    expect(r2.exitCode).toBe(0);
    expect(parseJson(r2.stdout)).toMatchObject({ data: { notified: false } });
    expect(received).toHaveLength(1);

    // task stage: ready 以外では suppressReady なし、ready 遷移では suppressReady あり
    await run(['task', 'stage', '1', 'inProgress']);
    expect(received[1]).toEqual({ kind: 'reload', projectIds: [p.id] });
    await run(['task', 'stage', '1', 'ready']);
    expect(received[2]).toEqual({
      kind: 'reload',
      projectIds: [p.id],
      suppressReady: [{ projectId: p.id, op: { kind: 'setStage', id: 1, stage: 'ready' } }],
    });

    // reload --refresh（--project なしは refreshAll: true）
    const rel = await run(['reload', '--refresh']);
    expect(rel.exitCode).toBe(0);
    expect(parseJson(rel.stdout)).toEqual({
      ok: true,
      data: { reloaded: true, refreshed: true, projectIds: null },
    });
    expect(received[3]).toEqual({ kind: 'reload', refreshAll: true });

    await server.close();
    const notRunning = await run(['reload']);
    expect(notRunning.exitCode).toBe(1);
    const notRunningErr = parseJson(notRunning.stderr);
    expect(notRunningErr).toMatchObject({
      ok: false,
      error: { code: 'APP_NOT_RUNNING' },
    });
    expect(String(notRunning.stderr)).toContain('起動');

    // 起動中アプリへ接続できたがリロード処理に失敗した場合は未起動向けヒントを出さない
    const errServer = await startReloadServer(reloadSocketPath(dir), (): void => {
      throw new Error('reload handler failed');
    });
    servers.push(errServer);
    const handlerFailed = await run(['reload']);
    expect(handlerFailed.exitCode).toBe(1);
    expect(parseJson(handlerFailed.stderr)).toEqual({
      ok: false,
      error: { code: 'APP_NOT_RUNNING', message: 'reload handler failed' },
    });
  });

  it('gh 探索では同名ディレクトリや実行権限のないファイルをスキップして次の候補を使う', async () => {
    const dirWithSubdir = path.join(dir, 'gh-dir');
    const dirNoExec = path.join(dir, 'gh-noexec');
    const dirGood = path.join(dir, 'gh-good');
    fs.mkdirSync(path.join(dirWithSubdir, 'gh'), { recursive: true });
    fs.mkdirSync(dirNoExec);
    fs.writeFileSync(path.join(dirNoExec, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o644 });
    makeFakeGh(dirGood, { 'me/repo': 'me/repo' });

    const res = await run(['project', 'create', 'p', '--repo', 'me/repo'], {
      env: { PATH: [dirWithSubdir, dirNoExec, dirGood].join(path.delimiter) },
    });
    expect(res.exitCode).toBe(0);
    expect(parseJson(res.stdout)).toMatchObject({
      ok: true,
      data: { project: { name: 'p', repos: ['me/repo'] } },
    });
  });

  it('stages テーブル不一致の DB は DB_ERROR (1) を返す', async () => {
    const db = openDatabase(dir);
    db.exec("INSERT INTO stages (name) VALUES ('bogus')");
    db.close();

    const res = await run(['project', 'list']);
    expect(res.exitCode).toBe(1);
    expect(parseJson(res.stderr)).toMatchObject({ ok: false, error: { code: 'DB_ERROR' } });
  });

  it('stages テーブルが欠損した DB でも接続を閉じて DB_ERROR (1) を返す', async () => {
    const db = openDatabase(dir);
    db.pragma('foreign_keys = OFF');
    db.exec('DROP TABLE stages');
    db.close();

    const closeSpy = vi.spyOn(Database.prototype, 'close');
    try {
      const res = await run(['project', 'list']);
      expect(res.exitCode).toBe(1);
      expect(parseJson(res.stderr)).toMatchObject({ ok: false, error: { code: 'DB_ERROR' } });
      expect(closeSpy).toHaveBeenCalledTimes(1);
    } finally {
      closeSpy.mockRestore();
    }
  });

  it('TaskStore の addUrl / updateUrl / removeUrl が DB レベルで動作する', () => {
    const db = openDatabase(dir);
    const projects = openProjectStore(db);
    const tasks = openTaskStore(db);
    const p = projects.create('p', []);
    if (!p.ok) throw new Error(p.reason);
    const id = tasks.create(p.id, 'task');

    expect(tasks.addUrl(p.id, id, 'https://example.com/a', 'A')).toEqual({ ok: true });
    expect(tasks.addUrl(p.id, id, 'http://example.com/bad', 'B').ok).toBe(false);
    const list1 = tasks.list(p.id);
    expect(list1[0]?.urls).toHaveLength(1);
    const urlId = list1[0]?.urls[0]?.id ?? 0;

    expect(tasks.updateUrl(p.id, id, urlId, 'https://example.com/a2', 'A2')).toEqual({ ok: true });
    expect(tasks.updateUrl(p.id, id, 9999, 'https://example.com/x', '').ok).toBe(false);
    expect(tasks.list(p.id)[0]?.urls).toEqual([
      { id: urlId, url: 'https://example.com/a2', label: 'A2' },
    ]);

    expect(tasks.removeUrl(p.id, id, 9999)).toEqual({ ok: true });
    expect(tasks.removeUrl(p.id, id, urlId)).toEqual({ ok: true });
    expect(tasks.list(p.id)[0]?.urls).toEqual([]);
    db.close();
  });
});

// ADR-0078
describe('task add-dependency / remove-dependency', () => {
  async function setup(): Promise<void> {
    const db = openDatabase(dir);
    const projects = openProjectStore(db);
    const created = projects.create('alpha', []);
    if (!created.ok) throw new Error(created.reason);
    const tasks = openTaskStore(db);
    tasks.create(created.id, '先');
    tasks.create(created.id, '後');
    db.close();
  }

  it('登録すると blocked と dependencies が出て、解除すると消える', async () => {
    await setup();
    const added = await run(['task', 'add-dependency', '2', '1', '--no-notify']);
    expect(parseJson(added.stdout)).toMatchObject({
      data: {
        task: {
          id: 2,
          blocked: true,
          dependencies: [{ id: 1, title: '先', stage: 'backlog', doneAt: null }],
        },
        notified: false,
      },
    });

    const list = await run(['task', 'list', '--format', 'text']);
    expect(list.stdout).toContain('後\tblocked');
    const shown = await run(['task', 'show', '2', '--format', 'text']);
    expect(shown.stdout).toContain('blocked: yes\ndependencies: 1\n  #1\tbacklog\t先\n');

    const removed = await run(['task', 'remove-dependency', '2', '1', '--no-notify']);
    expect(parseJson(removed.stdout)).toMatchObject({
      data: { task: { blocked: false, dependencies: [] } },
    });
  });

  it('エラーの条件ごとにコードを返す', async () => {
    await setup();
    const code = async (...args: string[]): Promise<unknown> => {
      const res = await run(['task', 'add-dependency', ...args, '--no-notify']);
      const error = parseJson(res.stderr)['error'];
      return isRecord(error) ? error['code'] : null;
    };
    expect(await code('1')).toBe('INVALID_ARGUMENT');
    expect(await code('9', '1')).toBe('NOT_FOUND');
    expect(await code('1', '1')).toBe('INVALID_ARGUMENT');
    expect(await code('1', '9')).toBe('NOT_FOUND');
    await run(['task', 'add-dependency', '2', '1', '--no-notify']);
    expect(await code('1', '2')).toBe('CONFLICT');
    await run(['task', 'complete', '1', '--no-notify']);
    expect(await code('1', '2')).toBe('ALREADY_COMPLETED');
  });
});
