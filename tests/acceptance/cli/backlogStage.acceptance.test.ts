// 受け入れテスト: 「待機」の廃止とバックログの追加（docs/backlog-and-block/acceptance.md の AC-8 の (b)(c)・AC-11）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliRunResult } from '../../../src/cli/run';

const STAGE_NAMES = ['backlog', 'ready', 'inProgress', 'mergeWait', 'releaseWait'];

let tmpRoot: string;

beforeEach((): void => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-backlog-cli-ac-'));
});

afterEach((): void => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function cli(argv: string[]): Promise<CliRunResult> {
  return runCli({
    argv: ['--data-dir', path.join(tmpRoot, 'data'), ...argv],
    env: { HOME: path.join(tmpRoot, 'home'), PATH: process.env['PATH'] },
    cwd: tmpRoot,
  });
}

/** 成功した出力の data */
async function ok(argv: string[]): Promise<unknown> {
  const res = await cli(argv);
  expect(res.stderr).toBe('');
  expect(res.exitCode).toBe(0);
  const body: unknown = JSON.parse(res.stdout);
  return typeof body === 'object' && body !== null && 'data' in body ? body.data : null;
}

async function expectInvalidStage(argv: string[]): Promise<void> {
  const res = await cli(argv);
  expect(res.stdout).toBe('');
  expect(res.exitCode).toBe(2);
  const body: unknown = JSON.parse(res.stderr);
  expect(body).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
  for (const s of STAGE_NAMES) expect(res.stderr).toContain(s);
}

describe('バックログのステージ: CLI（受け入れ）', () => {
  // ADR-0073
  it('AC-8 (b)(c): --stage なしは「バックログ」、--stage ready は「着手前」で作る', async () => {
    await ok(['project', 'create', 'P1']);
    expect(await ok(['task', 'create', 'x', '--project', 'P1'])).toMatchObject({
      task: { stage: 'backlog' },
    });
    expect(await ok(['task', 'create', 'y', '--project', 'P1', '--stage', 'ready'])).toMatchObject({
      task: { stage: 'ready' },
    });
  });

  // ADR-0069
  it('AC-11: backlog を指定でき、waiting は不正なステージになる', async () => {
    await ok(['project', 'create', 'P1']);
    await ok(['task', 'create', 'one', '--project', 'P1', '--stage', 'ready']);
    await ok(['task', 'create', 'two', '--project', 'P1', '--stage', 'ready']);

    // (a)(b)
    expect(await ok(['task', 'stage', '1', 'backlog'])).toMatchObject({
      task: { stage: 'backlog' },
    });
    const listed = await ok(['task', 'list', '--project', 'P1', '--stage', 'backlog']);
    expect(listed).toMatchObject({ tasks: [{ title: 'one' }] });

    // (c)
    const before = await ok(['task', 'list', '--project', 'P1']);
    await expectInvalidStage(['task', 'stage', '2', 'waiting']);
    await expectInvalidStage(['task', 'create', 'z', '--project', 'P1', '--stage', 'waiting']);
    await expectInvalidStage(['task', 'list', '--project', 'P1', '--stage', 'waiting']);
    expect(await ok(['task', 'list', '--project', 'P1'])).toEqual(before);
  });

  it('AC-11 (d): ヘルプのステージの一覧が新しい 5 つになっている', async () => {
    const res = await cli(['task', '--help']);
    expect(res.exitCode).toBe(0);
    for (const s of STAGE_NAMES) expect(res.stdout).toContain(s);
    expect(res.stdout).not.toContain('waiting');
  });
});
