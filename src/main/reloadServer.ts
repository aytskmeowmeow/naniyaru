import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { isStage } from '../shared/task';
import type { ReadyNoticeOp } from '../shared/taskOps';

export const RELOAD_SOCKET_FILENAME = 'naniyaru.sock';
const DEFAULT_CONNECT_TIMEOUT_MS = 1_000;
const PROBE_TIMEOUT_MS = 500;
const SERVER_IDLE_TIMEOUT_MS = 5_000;
const MAX_MESSAGE_BYTES = 1024 * 1024;

export interface ReloadSuppressReady {
  projectId: number;
  op: ReadyNoticeOp;
}

export interface ReloadSuppressLink {
  projectId: number;
  taskId: number;
}

export interface ReloadRequest {
  kind: 'reload';
  projectIds?: number[];
  refreshProjectIds?: number[];
  refreshAll?: boolean;
  suppressReady?: ReloadSuppressReady[];
  suppressLinkTaskIds?: ReloadSuppressLink[];
}

export interface ReloadServer {
  socketPath: string;
  close(): Promise<void>;
}

export type SendReloadResult =
  { ok: true } | { ok: false; kind: 'not-running' | 'error'; message: string };

export function reloadSocketPath(dataDir: string): string {
  return path.join(dataDir, RELOAD_SOCKET_FILENAME);
}

function errorCode(err: unknown): string | undefined {
  if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function parsePositiveIntArray(v: unknown): number[] | null {
  if (!Array.isArray(v)) return null;
  const out: number[] = [];
  for (const item of v) {
    if (!isPositiveInt(item)) return null;
    out.push(item);
  }
  return out;
}

function parseReadyNoticeOp(v: unknown): ReadyNoticeOp | null {
  if (!isRecord(v)) return null;
  const kind = v['kind'];
  const id = v['id'];
  if (!isPositiveInt(id)) return null;
  if (kind === 'create') return { kind: 'create', id };
  if (kind === 'setStage') {
    const stage = v['stage'];
    if (!isStage(stage)) return null;
    return { kind: 'setStage', id, stage };
  }
  return null;
}

function parseSuppressReadyArray(v: unknown): ReloadSuppressReady[] | null {
  if (!Array.isArray(v)) return null;
  const out: ReloadSuppressReady[] = [];
  for (const item of v) {
    if (!isRecord(item)) return null;
    const projectId = item['projectId'];
    const op = parseReadyNoticeOp(item['op']);
    if (!isPositiveInt(projectId) || op === null) return null;
    out.push({ projectId, op });
  }
  return out;
}

function parseSuppressLinkArray(v: unknown): ReloadSuppressLink[] | null {
  if (!Array.isArray(v)) return null;
  const out: ReloadSuppressLink[] = [];
  for (const item of v) {
    if (!isRecord(item)) return null;
    const projectId = item['projectId'];
    const taskId = item['taskId'];
    if (!isPositiveInt(projectId) || !isPositiveInt(taskId)) return null;
    out.push({ projectId, taskId });
  }
  return out;
}

export function parseReloadRequest(
  raw: unknown,
): { ok: true; request: ReloadRequest } | { ok: false; message: string } {
  if (!isRecord(raw) || raw['kind'] !== 'reload') {
    return { ok: false, message: 'invalid reload request: kind must be "reload"' };
  }
  const req: ReloadRequest = { kind: 'reload' };

  if (raw['projectIds'] !== undefined) {
    const parsed = parsePositiveIntArray(raw['projectIds']);
    if (parsed === null) {
      return { ok: false, message: 'invalid reload request: projectIds must be positive integers' };
    }
    req.projectIds = parsed;
  }

  if (raw['refreshProjectIds'] !== undefined) {
    const parsed = parsePositiveIntArray(raw['refreshProjectIds']);
    if (parsed === null) {
      return {
        ok: false,
        message: 'invalid reload request: refreshProjectIds must be positive integers',
      };
    }
    req.refreshProjectIds = parsed;
  }

  if (raw['refreshAll'] !== undefined) {
    if (typeof raw['refreshAll'] !== 'boolean') {
      return { ok: false, message: 'invalid reload request: refreshAll must be boolean' };
    }
    req.refreshAll = raw['refreshAll'];
  }

  if (raw['suppressReady'] !== undefined) {
    const parsed = parseSuppressReadyArray(raw['suppressReady']);
    if (parsed === null) {
      return { ok: false, message: 'invalid reload request: invalid suppressReady' };
    }
    req.suppressReady = parsed;
  }

  if (raw['suppressLinkTaskIds'] !== undefined) {
    const parsed = parseSuppressLinkArray(raw['suppressLinkTaskIds']);
    if (parsed === null) {
      return { ok: false, message: 'invalid reload request: invalid suppressLinkTaskIds' };
    }
    req.suppressLinkTaskIds = parsed;
  }

  return { ok: true, request: req };
}

type ProbeResult = 'alive' | 'stale' | 'error';

function probeExistingSocket(socketPath: string): Promise<ProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ProbeResult): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    const socket = net.createConnection(socketPath);
    socket.setTimeout(PROBE_TIMEOUT_MS);
    socket.once('connect', () => finish('alive'));
    socket.once('timeout', () => finish('alive'));
    socket.once('error', (err: Error) => {
      const code = errorCode(err);
      if (code === 'ECONNREFUSED' || code === 'ENOENT') finish('stale');
      else finish('error');
    });
  });
}

async function cleanupStaleSocket(socketPath: string): Promise<void> {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(socketPath);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return;
    throw err;
  }
  if (!stat.isSocket()) {
    throw new Error(`Refusing to remove non-socket file at ${socketPath}`);
  }
  const probe = await probeExistingSocket(socketPath);
  if (probe === 'stale') {
    try {
      fs.unlinkSync(socketPath);
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') throw err;
    }
    return;
  }
  throw new Error(`Reload socket is already in use: ${socketPath}`);
}

function unlinkSocketQuietly(socketPath: string): void {
  try {
    fs.unlinkSync(socketPath);
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') throw err;
  }
}

function writeJsonLine(socket: net.Socket, payload: Record<string, unknown>): void {
  if (socket.destroyed || socket.writableEnded) return;
  socket.end(`${JSON.stringify(payload)}\n`);
}

/**
 * Unix ドメインソケットでリロード要求を待ち受けるサーバーを起動する。
 * 権限は 0600 に設定し、同一ユーザーのみ接続可能にする。
 */
export async function startReloadServer(
  socketPath: string,
  onReload: (req: ReloadRequest) => Promise<void> | void,
): Promise<ReloadServer> {
  await cleanupStaleSocket(socketPath);
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });

  const sockets = new Set<net.Socket>();
  // 末尾改行なしで送信して half-close するクライアントにも非同期処理後の応答を返せるよう allowHalfOpen を有効にする
  const server = net.createServer({ allowHalfOpen: true }, (socket: net.Socket): void => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    socket.setTimeout(SERVER_IDLE_TIMEOUT_MS);

    let buffer = '';
    let handled = false;

    const handleLine = async (line: string): Promise<void> => {
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch {
        writeJsonLine(socket, { ok: false, message: 'invalid JSON' });
        return;
      }
      const parsed = parseReloadRequest(json);
      if (!parsed.ok) {
        writeJsonLine(socket, { ok: false, message: parsed.message });
        return;
      }
      try {
        await onReload(parsed.request);
        writeJsonLine(socket, { ok: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeJsonLine(socket, { ok: false, message });
      }
    };

    socket.on('data', (chunk: string): void => {
      if (handled) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_MESSAGE_BYTES) {
        handled = true;
        writeJsonLine(socket, { ok: false, message: 'request too large' });
        return;
      }
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx !== -1) {
        handled = true;
        const line = buffer.slice(0, newlineIdx).trim();
        void handleLine(line);
      }
    });

    socket.on('end', (): void => {
      if (handled) return;
      const trimmed = buffer.trim();
      if (trimmed === '') {
        // 稼働確認プローブなど、データなしで切断された場合は静かに終了する
        socket.end();
        return;
      }
      handled = true;
      void handleLine(trimmed);
    });

    socket.on('timeout', (): void => {
      socket.destroy();
    });

    socket.on('error', (): void => {
      // クライアント側の強制切断などはサーバー全体に影響させない
    });

    socket.on('close', (): void => {
      sockets.delete(socket);
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      try {
        fs.chmodSync(socketPath, 0o600);
        resolve();
      } catch (err) {
        server.close(() => reject(err));
      }
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(socketPath);
  });

  let closePromise: Promise<void> | null = null;

  return {
    socketPath,
    close(): Promise<void> {
      if (closePromise !== null) return closePromise;
      // Electron の同期的な will-quit から呼ばれても残留しないよう、最初に同期削除する
      unlinkSocketQuietly(socketPath);
      for (const s of sockets) s.destroy();
      sockets.clear();
      closePromise = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      return closePromise;
    },
  };
}

function parseReloadResponse(line: string): SendReloadResult {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return { ok: false, kind: 'error', message: 'アプリからの応答を解釈できませんでした' };
  }
  if (!isRecord(json)) {
    return { ok: false, kind: 'error', message: 'アプリからの応答形式が不正です' };
  }
  if (json['ok'] === true) return { ok: true };
  const message =
    typeof json['message'] === 'string' && json['message'] !== ''
      ? json['message']
      : 'アプリ側のリロード処理に失敗しました';
  return { ok: false, kind: 'error', message };
}

/** 起動中の Electron アプリへリロード要求を送る */
export function sendReloadRequest(
  socketPath: string,
  req: ReloadRequest,
  timeoutMs: number = DEFAULT_CONNECT_TIMEOUT_MS,
): Promise<SendReloadResult> {
  return new Promise((resolve) => {
    let settled = false;
    let connected = false;
    let buffer = '';

    const finish = (result: SendReloadResult): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    const socket = net.createConnection(socketPath);
    socket.setEncoding('utf8');
    socket.setTimeout(timeoutMs);

    socket.once('connect', (): void => {
      connected = true;
      socket.write(`${JSON.stringify(req)}\n`);
    });

    socket.on('data', (chunk: string): void => {
      buffer += chunk;
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx !== -1) {
        finish(parseReloadResponse(buffer.slice(0, newlineIdx).trim()));
      }
    });

    socket.once('end', (): void => {
      if (settled) return;
      const trimmed = buffer.trim();
      if (trimmed === '') {
        finish({ ok: false, kind: 'error', message: 'アプリから応答がありませんでした' });
      } else {
        finish(parseReloadResponse(trimmed));
      }
    });

    socket.once('timeout', (): void => {
      finish({
        ok: false,
        kind: connected ? 'error' : 'not-running',
        message: connected
          ? 'アプリからのリロード応答がタイムアウトしました'
          : '起動中の naniyaru アプリへの接続がタイムアウトしました',
      });
    });

    socket.once('error', (err: Error): void => {
      const code = errorCode(err);
      if (
        !connected ||
        code === 'ENOENT' ||
        code === 'ECONNREFUSED' ||
        code === 'ENOTSOCK' ||
        code === 'EACCES'
      ) {
        finish({
          ok: false,
          kind: 'not-running',
          message: '起動中の naniyaru アプリに接続できませんでした',
        });
      } else {
        finish({ ok: false, kind: 'error', message: err.message });
      }
    });
  });
}

/** 起動中の Electron アプリのリロード用ソケットが稼働しているか確認する（リロードは発火しない） */
export function isReloadServerRunning(
  socketPath: string,
  timeoutMs: number = DEFAULT_CONNECT_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (running: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(running);
    };
    const socket = net.createConnection(socketPath);
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}
