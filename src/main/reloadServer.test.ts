import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isReloadServerRunning,
  reloadSocketPath,
  sendReloadRequest,
  startReloadServer,
  type ReloadRequest,
  type ReloadServer,
} from './reloadServer';

let dir: string;
const servers: ReloadServer[] = [];

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-sock-test-'));
});

afterEach(async (): Promise<void> => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s) await s.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

function sendRaw(socketPath: string, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    let data = '';
    sock.setEncoding('utf8');
    sock.once('connect', (): void => {
      sock.write(payload);
    });
    sock.on('data', (chunk: string): void => {
      data += chunk;
    });
    sock.once('end', (): void => resolve(data));
    sock.once('error', (err: Error): void => reject(err));
  });
}

describe('reloadServer', () => {
  it('権限 0600 でソケットを作成し、リロード要求を受けて応答し、close でソケットを削除する', async () => {
    const sockPath = reloadSocketPath(dir);
    const received: ReloadRequest[] = [];
    const server = await startReloadServer(sockPath, (req: ReloadRequest): void => {
      received.push(req);
    });
    servers.push(server);

    const mode = fs.statSync(sockPath).mode & 0o777;
    expect(mode).toBe(0o600);

    const res = await sendReloadRequest(sockPath, {
      kind: 'reload',
      projectIds: [1],
      refreshProjectIds: [1],
      suppressReady: [{ projectId: 1, op: { kind: 'create', id: 10 } }],
      suppressLinkTaskIds: [{ projectId: 1, taskId: 10 }],
    });
    expect(res).toEqual({ ok: true });
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({
      kind: 'reload',
      projectIds: [1],
      refreshProjectIds: [1],
      suppressReady: [{ projectId: 1, op: { kind: 'create', id: 10 } }],
      suppressLinkTaskIds: [{ projectId: 1, taskId: 10 }],
    });

    await server.close();
    expect(fs.existsSync(sockPath)).toBe(false);
  });

  it('isReloadServerRunning は稼働確認だけ行い、onReload を発火させない', async () => {
    const sockPath = reloadSocketPath(dir);
    expect(await isReloadServerRunning(sockPath)).toBe(false);

    let count = 0;
    const server = await startReloadServer(sockPath, (): void => {
      count += 1;
    });
    servers.push(server);

    expect(await isReloadServerRunning(sockPath)).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(count).toBe(0);
  });

  it('不正 JSON やハンドラ例外時も { ok: false, message } を返す', async () => {
    const sockPath = reloadSocketPath(dir);
    const server = await startReloadServer(sockPath, (): void => {
      throw new Error('boom');
    });
    servers.push(server);

    const badJson = await sendRaw(sockPath, '{not json\n');
    expect(JSON.parse(badJson)).toMatchObject({ ok: false });

    const badKind = await sendRaw(sockPath, '{"kind":"other"}\n');
    expect(JSON.parse(badKind)).toMatchObject({ ok: false });

    const handlerErr = await sendReloadRequest(sockPath, { kind: 'reload' });
    expect(handlerErr).toEqual({ ok: false, kind: 'error', message: 'boom' });
  });

  it('誰も待ち受けていない古いソケットファイルは掃除して起動でき、通常ファイルや稼働中ソケットは保護する', async () => {
    const sockPath = reloadSocketPath(dir);

    // 1. 通常ファイルは削除せず失敗する
    fs.writeFileSync(sockPath, 'keep');
    await expect(startReloadServer(sockPath, (): void => undefined)).rejects.toThrow();
    expect(fs.readFileSync(sockPath, 'utf8')).toBe('keep');
    fs.unlinkSync(sockPath);

    // 2. 古いソケット（listen 後に unlink せず放置されたソケット）を再現
    const rawServer = net.createServer();
    await new Promise<void>((resolve) => rawServer.listen(sockPath, resolve));
    // rawServer を close すると Node がソケットファイルを消すことがあるため、存在しなければスキップ
    await new Promise<void>((resolve) => rawServer.close(() => resolve()));

    // 3. 稼働中のソケットには重複起動できない
    const alive = await startReloadServer(sockPath, (): void => undefined);
    servers.push(alive);
    await expect(startReloadServer(sockPath, (): void => undefined)).rejects.toThrow();
  });

  it('未起動のソケットへの sendReloadRequest は kind: not-running を返す', async () => {
    const res = await sendReloadRequest(reloadSocketPath(dir), { kind: 'reload' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.kind).toBe('not-running');
  });

  it('末尾改行なしで送信し half-close したクライアントにも非同期処理完了後の応答を返す', async () => {
    const sockPath = reloadSocketPath(dir);
    const received: ReloadRequest[] = [];
    const server = await startReloadServer(sockPath, async (req: ReloadRequest): Promise<void> => {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      received.push(req);
    });
    servers.push(server);

    const response = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection(sockPath);
      let data = '';
      sock.setEncoding('utf8');
      sock.once('connect', (): void => {
        // 末尾 \n なしで送信して書き込み側だけ閉じる（half-close）
        sock.end('{"kind":"reload","projectIds":[1]}');
      });
      sock.on('data', (chunk: string): void => {
        data += chunk;
      });
      sock.once('end', (): void => resolve(data));
      sock.once('error', (err: Error): void => reject(err));
    });

    expect(received).toEqual([{ kind: 'reload', projectIds: [1] }]);
    expect(JSON.parse(response)).toEqual({ ok: true });
  });
});
