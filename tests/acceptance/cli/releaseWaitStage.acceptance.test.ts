// 受け入れテスト: リリース待ちの追加と「Ready（担当者あり）」の廃止（docs/release-wait-stage/acceptance.md の AC-9）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliRunResult } from '../../../src/cli/run';

const STAGE_NAMES = ['backlog', 'ready', 'inProgress', 'mergeWait', 'releaseWait'];

let tmpRoot: string;

beforeEach((): void => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-release-wait-cli-ac-'));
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

// ADR-0069
describe('リリース待ちのステージ: CLI（受け入れ）', () => {
  it('AC-9: releaseWait を指定でき、assigned は不正なステージになる', async () => {
    await ok(['project', 'create', 'P1']);
    await ok(['task', 'create', 'one', '--project', 'P1']);
    await ok(['task', 'create', 'two', '--project', 'P1']);

    // (a)(b)
    await ok(['task', 'stage', '1', 'releaseWait']);
    await ok(['task', 'create', 'x', '--project', 'P1', '--stage', 'releaseWait']);
    expect(await ok(['task', 'show', '1'])).toMatchObject({ task: { stage: 'releaseWait' } });
    expect(await ok(['task', 'show', '3'])).toMatchObject({ task: { stage: 'releaseWait' } });

    // (c)
    const listed = await ok(['task', 'list', '--project', 'P1', '--stage', 'releaseWait']);
    expect(listed).toMatchObject({ tasks: [{ title: 'one' }, { title: 'x' }] });

    // (d)(e)(f)
    const before = await ok(['task', 'list', '--project', 'P1']);
    await expectInvalidStage(['task', 'stage', '2', 'assigned']);
    await expectInvalidStage(['task', 'create', 'y', '--project', 'P1', '--stage', 'assigned']);
    await expectInvalidStage(['task', 'list', '--project', 'P1', '--stage', 'assigned']);
    expect(await ok(['task', 'list', '--project', 'P1'])).toEqual(before);
  });

  it('AC-9 (g): ヘルプのステージの一覧が新しい 5 つになっている', async () => {
    const res = await cli(['task', '--help']);
    expect(res.exitCode).toBe(0);
    for (const s of STAGE_NAMES) expect(res.stdout).toContain(s);
    expect(res.stdout).not.toContain('assigned');
  });
});
