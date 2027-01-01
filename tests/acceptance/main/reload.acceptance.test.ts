import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReadyNoticeOp } from '../../../src/shared/taskOps';
import { applyReload, type ReloadHandlerDeps } from '../../../src/main/reloadHandler';
import {
  startReloadServer,
  type ReloadRequest,
  type ReloadServer,
} from '../../../src/main/reloadServer';

let dir: string;
const servers: ReloadServer[] = [];

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-reload-ac-'));
});

afterEach(async (): Promise<void> => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s) await s.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

function sendRawLine(socketPath: string, payload: string): Promise<string> {
  return new Promise<string>((resolve, reject): void => {
    const conn = net.createConnection(socketPath);
    let buf = '';
    conn.setEncoding('utf8');
    conn.on('connect', (): void => {
      conn.write(`${payload}\n`);
    });
    conn.on('data', (chunk: string): void => {
      buf += chunk;
      const idx = buf.indexOf('\n');
      if (idx !== -1) {
        conn.end();
        resolve(buf.slice(0, idx));
      }
    });
    conn.on('error', (err: Error): void => {
      reject(err);
    });
  });
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function createStaleSocket(socketPath: string): Promise<void> {
  return new Promise<void>((resolve, reject): void => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(socketPath, (): void => {
      // unref + fd だけを閉じる代わりに、サーバーの listen 後にソケットファイルを残すため
      // 一時的に別名へ退避してから close し、元の位置へ戻す
      const backup = `${socketPath}.bak`;
      fs.renameSync(socketPath, backup);
      server.close((): void => {
        fs.renameSync(backup, socketPath);
        resolve();
      });
    });
  });
}

// ADR-0057
describe('AC-17: リロード用 Unix ドメインソケットの権限・古いソケット掃除・異常系応答・後始末', (): void => {
  it('古いソケットを掃除して 0600 権限で起動し、正常・異常リクエストに応答して close で削除する', async (): Promise<void> => {
    const socketPath = path.join(dir, 'naniyaru.sock');
    await createStaleSocket(socketPath);
    expect(fs.lstatSync(socketPath).isSocket()).toBe(true);

    const received: ReloadRequest[] = [];
    let shouldThrow = false;

    const server = await startReloadServer(socketPath, async (req: ReloadRequest): Promise<void> => {
      if (shouldThrow) throw new Error('boom');
      received.push(req);
    });
    servers.push(server);

    const stat = fs.lstatSync(socketPath);
    expect(stat.isSocket()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o600);

    // 正常リクエスト
    const okLine = await sendRawLine(
      socketPath,
      JSON.stringify({ kind: 'reload', projectIds: [1] }),
    );
    const okParsed: unknown = JSON.parse(okLine);
    expect(isRecord(okParsed) && okParsed['ok']).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]?.projectIds).toEqual([1]);

    // 不正 JSON
    const badJsonLine = await sendRawLine(socketPath, '{not-json');
    const badJsonParsed: unknown = JSON.parse(badJsonLine);
    expect(isRecord(badJsonParsed) && badJsonParsed['ok']).toBe(false);
    expect(isRecord(badJsonParsed) && typeof badJsonParsed['message']).toBe('string');

    // ハンドラ例外
    shouldThrow = true;
    const errLine = await sendRawLine(socketPath, JSON.stringify({ kind: 'reload' }));
    const errParsed: unknown = JSON.parse(errLine);
    expect(isRecord(errParsed) && errParsed['ok']).toBe(false);
    expect(isRecord(errParsed) && typeof errParsed['message']).toBe('string');

    // 例外後もクラッシュせず次の正常リクエストを処理できる
    shouldThrow = false;
    const okAgainLine = await sendRawLine(socketPath, JSON.stringify({ kind: 'reload' }));
    const okAgainParsed: unknown = JSON.parse(okAgainLine);
    expect(isRecord(okAgainParsed) && okAgainParsed['ok']).toBe(true);
    expect(received).toHaveLength(2);

    await server.close();
    servers.pop();
    expect(fs.existsSync(socketPath)).toBe(false);
  });
});

interface RecordedCall {
  name: string;
  args: unknown[];
}

function createMockDeps(
  projects: readonly { id: number; name: string }[],
  knownIds: readonly number[],
): { deps: ReloadHandlerDeps; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const deps: ReloadHandlerDeps = {
    listProjects(): readonly { id: number; name: string }[] {
      return projects;
    },
    knownProjectIds(): readonly number[] {
      return knownIds;
    },
    ensureRuntime(projectId: number): void {
      calls.push({ name: 'ensureRuntime', args: [projectId] });
    },
    removeProject(projectId: number): void {
      calls.push({ name: 'removeProject', args: [projectId] });
    },
    syncProjectName(projectId: number, name: string): void {
      calls.push({ name: 'syncProjectName', args: [projectId, name] });
    },
    rebuildMenusAndTray(): void {
      calls.push({ name: 'rebuildMenusAndTray', args: [] });
    },
    suppressReadyNotice(projectId: number, op: ReadyNoticeOp): void {
      calls.push({ name: 'suppressReadyNotice', args: [projectId, op] });
    },
    suppressLinkNotice(projectId: number, taskId: number): void {
      calls.push({ name: 'suppressLinkNotice', args: [projectId, taskId] });
    },
    publishProject(projectId: number): void {
      calls.push({ name: 'publishProject', args: [projectId] });
    },
    requestRefresh(projectId: number): void {
      calls.push({ name: 'requestRefresh', args: [projectId] });
    },
  };
  return { deps, calls };
}

// ADR-0057
describe('AC-11: アプリ側リロードハンドラの反映ロジック', (): void => {
  it('追加・改名・削除・通知抑止・publishProject・requestRefresh を正しい順序と対象で実行する', (): void => {
    // 既知: [1, 2]、現在 DB: [1(改名済み), 3(新設)] → 2 は削除済み
    const { deps, calls } = createMockDeps(
      [
        { id: 1, name: 'Renamed' },
        { id: 3, name: 'Created' },
      ],
      [1, 2],
    );

    applyReload(
      {
        kind: 'reload',
        projectIds: [1, 2, 3],
        refreshProjectIds: [2, 3],
        suppressReady: [
          { projectId: 3, op: { kind: 'create', id: 10 } },
          { projectId: 2, op: { kind: 'create', id: 99 } },
        ],
        suppressLinkTaskIds: [
          { projectId: 1, taskId: 5 },
          { projectId: 2, taskId: 99 },
        ],
      },
      deps,
    );

    const byName = (name: string): RecordedCall[] => calls.filter((c) => c.name === name);
    const firstIndex = (name: string): number => calls.findIndex((c) => c.name === name);
    const lastIndex = (name: string): number => {
      for (let i = calls.length - 1; i >= 0; i--) {
        if (calls[i]?.name === name) return i;
      }
      return -1;
    };

    // 新設 3 にのみ ensureRuntime（既知 1 には呼ばない）、削除済み 2 に removeProject
    expect(byName('ensureRuntime')).toEqual([{ name: 'ensureRuntime', args: [3] }]);
    expect(byName('removeProject')).toEqual([{ name: 'removeProject', args: [2] }]);

    // 現存する全プロジェクトに syncProjectName、常に rebuildMenusAndTray
    expect(byName('syncProjectName')).toEqual([
      { name: 'syncProjectName', args: [1, 'Renamed'] },
      { name: 'syncProjectName', args: [3, 'Created'] },
    ]);
    expect(byName('rebuildMenusAndTray')).toHaveLength(1);

    // 削除済み ID (2) の抑止はスキップ、現存 ID のみ登録
    expect(byName('suppressReadyNotice')).toEqual([
      { name: 'suppressReadyNotice', args: [3, { kind: 'create', id: 10 }] },
    ]);
    expect(byName('suppressLinkNotice')).toEqual([
      { name: 'suppressLinkNotice', args: [1, 5] },
    ]);

    // 削除済み ID (2) は publishProject / requestRefresh 対象外
    expect(byName('publishProject')).toEqual([
      { name: 'publishProject', args: [1] },
      { name: 'publishProject', args: [3] },
    ]);
    expect(byName('requestRefresh')).toEqual([{ name: 'requestRefresh', args: [3] }]);

    // 実行順序: ensureRuntime・suppress* は publishProject より前
    const firstPublish = firstIndex('publishProject');
    expect(firstPublish).toBeGreaterThan(-1);
    expect(lastIndex('ensureRuntime')).toBeLessThan(firstPublish);
    expect(lastIndex('suppressReadyNotice')).toBeLessThan(firstPublish);
    expect(lastIndex('suppressLinkNotice')).toBeLessThan(firstPublish);
  });

  it('projectIds 省略時は現存全プロジェクトを publish し、refreshAll: true で現存全プロジェクトを refresh する', (): void => {
    const { deps, calls } = createMockDeps(
      [
        { id: 1, name: 'A' },
        { id: 2, name: 'B' },
      ],
      [1, 2],
    );

    applyReload({ kind: 'reload', refreshAll: true }, deps);

    expect(calls.filter((c) => c.name === 'ensureRuntime')).toHaveLength(0);
    expect(calls.filter((c) => c.name === 'removeProject')).toHaveLength(0);
    expect(calls.filter((c) => c.name === 'rebuildMenusAndTray')).toHaveLength(1);
    expect(calls.filter((c) => c.name === 'publishProject')).toEqual([
      { name: 'publishProject', args: [1] },
      { name: 'publishProject', args: [2] },
    ]);
    expect(calls.filter((c) => c.name === 'requestRefresh')).toEqual([
      { name: 'requestRefresh', args: [1] },
      { name: 'requestRefresh', args: [2] },
    ]);
  });
});
