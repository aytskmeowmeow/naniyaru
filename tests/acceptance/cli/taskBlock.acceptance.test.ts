// 受け入れテスト: CLI での依存関係の付け外し（docs/task-block/acceptance.md の AC-12〜AC-15）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliRunResult } from '../../../src/cli/run';
import { openDatabase, openProjectStore, openTaskStore } from '../../../src/main/db';
import { startReloadServer, type ReloadRequest } from '../../../src/main/reloadServer';
import type { Stage } from '../../../src/shared/types';

let root: string;
let dataDir: string;
let p1: number;
let p2: number;

beforeEach((): void => {
  // ソケットのパスの長さに上限があるので、短い名前にする
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'nny-blk-'));
  dataDir = path.join(root, 'd');
  fs.mkdirSync(dataDir);
  const db = openDatabase(dataDir);
  const projects = openProjectStore(db);
  const first = projects.create('P1', ['acme/app']);
  const second = projects.create('P2', []);
  db.close();
  if (!first.ok || !second.ok) throw new Error('project not created');
  p1 = first.id;
  p2 = second.id;
});

afterEach((): void => {
  fs.rmSync(root, { recursive: true, force: true });
});

function addTask(title: string, stage: Stage = 'ready', projectId: number = p1): number {
  const db = openDatabase(dataDir);
  try {
    const tasks = openTaskStore(db);
    const id = tasks.create(projectId, title);
    tasks.setStage(projectId, id, stage);
    return id;
  } finally {
    db.close();
  }
}

function cli(args: (string | number)[]): Promise<CliRunResult> {
  return runCli({
    argv: ['--data-dir', dataDir, ...args.map(String)],
    env: { HOME: path.join(root, 'home'), PATH: process.env['PATH'] },
    cwd: root,
  });
}

/** 成功した JSON の出力の data */
async function ok(args: (string | number)[]): Promise<unknown> {
  const res = await cli(args);
  expect(res.stderr).toBe('');
  expect(res.exitCode).toBe(0);
  const body: unknown = JSON.parse(res.stdout);
  return typeof body === 'object' && body !== null && 'data' in body ? body.data : null;
}

async function text(args: (string | number)[]): Promise<string[]> {
  const res = await cli([...args, '--format', 'text']);
  expect(res.stderr).toBe('');
  expect(res.exitCode).toBe(0);
  return res.stdout.trimEnd().split('\n');
}

async function expectError(args: (string | number)[], code: string): Promise<void> {
  const res = await cli(args);
  const label = args.join(' ');
  expect(res.stdout, label).toBe('');
  expect(res.exitCode, label).not.toBe(0);
  const body: unknown = JSON.parse(res.stderr);
  expect(body, label).toMatchObject({ ok: false, error: { code } });
}

function rows(): number[][] {
  const db = openDatabase(dataDir);
  try {
    return db
      .prepare<[], { a: number; b: number }>(
        'SELECT task_id AS a, depends_on_task_id AS b FROM task_dependencies ORDER BY a, b',
      )
      .all()
      .map((r) => [r.a, r.b]);
  } finally {
    db.close();
  }
}

// ADR-0078
describe('依存関係の付け外し: CLI（受け入れ）', () => {
  it('AC-12 (JSON): 付け外しと、一覧・詳細の出力', async () => {
    const a = addTask('A');
    const b = addTask('B');
    const e = addTask('E');
    const x = addTask('X', 'ready', p2);
    await ok(['task', 'complete', e]);

    const depB = { id: b, title: 'B', stage: 'ready', doneAt: null };
    const depE = { id: e, title: 'E', stage: 'ready', doneAt: expect.stringMatching(/^\d{4}-/) };
    expect(await ok(['task', 'add-dependency', a, b])).toMatchObject({
      task: { id: a, blocked: true, dependencies: [depB] },
      notified: false,
    });
    expect(await ok(['task', 'add-dependency', a, e])).toMatchObject({
      task: { id: a, blocked: true, dependencies: [depB, depE] },
    });
    expect(await ok(['task', 'show', a])).toMatchObject({
      task: { blocked: true, dependencies: [depB, depE] },
    });
    expect(await ok(['task', 'list', '--project', 'P1'])).toMatchObject({
      tasks: [
        { id: a, blocked: true, dependencies: [depB, depE] },
        { id: b, blocked: false, dependencies: [] },
      ],
    });
    for (const other of [b, b, 9999, a, x]) {
      expect(await ok(['task', 'remove-dependency', a, other])).toMatchObject({
        task: { id: a, blocked: false, dependencies: [depE] },
        notified: false,
      });
    }
    expect(rows()).toEqual([[a, e]]);

    const c = addTask('C');
    expect(await ok(['task', 'add-dependency', c, b, '--project', 'P1'])).toMatchObject({
      task: { id: c, blocked: true },
    });
    expect(await ok(['task', 'remove-dependency', c, b, '--project', 'P1'])).toMatchObject({
      task: { id: c, blocked: false, dependencies: [] },
    });
  });

  it('AC-12 (text): 一覧はブロック中の行だけ、詳細は有無と相手を出す', async () => {
    const a = addTask('待つ側');
    const b = addTask('相手その1');
    const e = addTask('相手その2');
    await text(['task', 'complete', e]);
    await text(['task', 'add-dependency', a, b]);
    const added = await text(['task', 'add-dependency', a, e]);
    const shown = await text(['task', 'show', a]);
    for (const lines of [added, shown]) {
      expect(lines).toContain('blocked: yes');
      const depLines = lines.filter((l) => l.includes('相手その'));
      expect(depLines).toHaveLength(2);
      expect(depLines[0]).toMatch(new RegExp(`\\b${b}\\b.*\\bready\\b.*相手その1`));
      expect(depLines[1]).toMatch(new RegExp(`\\b${e}\\b.*\\bdone\\b.*相手その2`));
    }

    const listed = await text(['task', 'list', '--project', 'P1']);
    expect(listed.filter((l) => l.includes('blocked'))).toEqual([
      expect.stringContaining('待つ側'),
    ]);

    expect(await text(['task', 'remove-dependency', a, b])).toContain('blocked: no');
    const after = await text(['task', 'list', '--project', 'P1']);
    expect(after.filter((l) => l.includes('blocked'))).toEqual([]);
  });

  it('AC-13: タスクを出すほかのコマンドにも 2 項目があり、ブロック中でも操作できる', async () => {
    const a = addTask('A');
    const b = addTask('B');
    const c = addTask('C', 'releaseWait');
    const x = addTask('X', 'ready', p2);
    const y = addTask('Y', 'ready', p2);
    await ok(['task', 'add-dependency', a, c]);
    await ok(['task', 'add-dependency', a, b]);
    await ok(['task', 'add-dependency', x, y]);
    const dependencies = [{ id: b }, { id: c }];

    expect(await ok(['task', 'create', 'N', '--project', 'P1'])).toMatchObject({
      task: { blocked: false, dependencies: [] },
    });
    const all = await ok(['task', 'list', '--all-projects']);
    expect(all).toMatchObject({
      tasks: expect.arrayContaining([
        expect.objectContaining({ id: a, blocked: true }),
        expect.objectContaining({ id: b, blocked: false }),
        expect.objectContaining({ id: x, blocked: true }),
        expect.objectContaining({ id: y, blocked: false }),
      ]),
    });
    for (const args of [
      ['task', 'rename', a, 'A2'],
      ['task', 'memo', a, 'メモ'],
      ['task', 'link-issue', a, 'acme/app#1'],
      ['task', 'stage', a, 'inProgress'],
    ]) {
      expect(await ok(args), args.join(' ')).toMatchObject({
        task: { id: a, blocked: true, dependencies },
      });
    }
    for (const args of [
      ['task', 'complete', a],
      ['task', 'show', a],
    ]) {
      expect(await ok(args), args.join(' ')).toMatchObject({
        task: { id: a, doneAt: expect.any(String), blocked: false, dependencies },
      });
    }
    expect(await ok(['task', 'list', '--project', 'P1', '--include-done'])).toMatchObject({
      tasks: expect.arrayContaining([
        expect.objectContaining({
          id: a,
          blocked: false,
          dependencies: [expect.objectContaining({ id: b }), expect.objectContaining({ id: c })],
        }),
      ]),
    });
  });

  it('AC-14: エラーコードと優先順。依存関係は変わらない', async () => {
    const a = addTask('A');
    const b = addTask('B');
    const e = addTask('E');
    const x = addTask('X', 'ready', p2);
    await ok(['task', 'add-dependency', a, b]);
    await ok(['task', 'add-dependency', e, b]);
    await ok(['task', 'complete', e]);
    const before = rows();
    expect(before).toEqual([
      [a, b],
      [e, b],
    ]);

    // (a)
    for (const sub of ['add-dependency', 'remove-dependency']) {
      await expectError(['task', sub, 9999, b], 'NOT_FOUND');
      await expectError(['task', sub, a, b, '--project', 'P2'], 'NOT_FOUND');
    }
    // (b)
    await expectError(['task', 'add-dependency', a, 9999], 'NOT_FOUND');
    // (c)
    await expectError(['task', 'add-dependency', e, a], 'ALREADY_COMPLETED');
    await expectError(['task', 'remove-dependency', e, b], 'ALREADY_COMPLETED');
    await expectError(['task', 'add-dependency', e, e], 'ALREADY_COMPLETED');
    await expectError(['task', 'add-dependency', e, 9999], 'ALREADY_COMPLETED');
    // (d)
    await expectError(['task', 'add-dependency', a, a], 'INVALID_ARGUMENT');
    // (e)(f)(g)
    await expectError(['task', 'add-dependency', a, x], 'CONFLICT');
    await expectError(['task', 'add-dependency', a, b], 'CONFLICT');
    await expectError(['task', 'add-dependency', b, a], 'CONFLICT');
    // (h)
    for (const sub of ['add-dependency', 'remove-dependency']) {
      for (const args of [[], [a], [a, 'abc'], ['abc', b], [a, 0], [0, b], [a, '1.5']]) {
        await expectError(['task', sub, ...args], 'INVALID_ARGUMENT');
      }
    }
    expect(rows()).toEqual(before);
  });

  it('AC-15: 起動中のアプリへ伝え、--no-notify では伝えない。ヘルプに載っている', async () => {
    const a = addTask('A');
    const b = addTask('B');
    const received: ReloadRequest[] = [];
    const server = await startReloadServer(path.join(dataDir, 'naniyaru.sock'), (req): void => {
      received.push(req);
    });
    try {
      for (const sub of ['add-dependency', 'remove-dependency']) {
        received.length = 0;
        expect(await ok(['task', sub, a, b, '--no-notify'])).toMatchObject({ notified: false });
        expect(received).toEqual([]);
        // 同じ操作をもう一度できるように、逆の操作で戻す
        const undo = sub === 'add-dependency' ? 'remove-dependency' : 'add-dependency';
        await ok(['task', undo, a, b, '--no-notify']);
        expect(await ok(['task', sub, a, b])).toMatchObject({ notified: true });
        expect(received).toHaveLength(1);
        expect(received[0]?.projectIds).toEqual([p1]);
      }
    } finally {
      await server.close();
    }

    const help = await cli(['task', '--help']);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('add-dependency');
    expect(help.stdout).toContain('remove-dependency');
  });
});
