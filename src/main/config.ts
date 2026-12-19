import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_NAME_RE } from '../shared/parse';

export interface AppConfig {
  repos: string[];
  labels: { inProgress: string };
  pollIntervalSec: number;
  shortcut: string;
  /** 新しいリリースを自動でダウンロードし、ウィンドウが閉じているときに入れ替えて再起動する */
  autoUpdate: boolean;
}

export type ConfigResult =
  { ok: true; config: AppConfig; path: string } | { ok: false; message: string };

const DEFAULT_POLL_SEC = 60;
const MIN_POLL_SEC = 15;
const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+T';
export const DEFAULT_IN_PROGRESS_LABEL = 'in progress';
export const DEFAULT_AUTO_UPDATE = true;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function validateConfig(
  json: unknown,
): { ok: true; config: AppConfig } | { ok: false; message: string } {
  if (!isRecord(json)) return { ok: false, message: 'config.json がオブジェクトではありません。' };

  // repos は任意。省略も空配列も「リポジトリ無し」として通す
  const repos = json['repos'] ?? [];
  if (!Array.isArray(repos)) {
    return {
      ok: false,
      message: 'repos は "owner/name" 形式のリポジトリの配列で指定してください。',
    };
  }
  const validRepos: string[] = [];
  for (const r of repos) {
    if (typeof r !== 'string' || !REPO_NAME_RE.test(r)) {
      return {
        ok: false,
        message: `repos の値 ${JSON.stringify(r)} は "owner/name" 形式ではありません。`,
      };
    }
    if (!validRepos.includes(r)) validRepos.push(r);
  }

  const labels = json['labels'];
  const inProgress = isRecord(labels) ? labels['inProgress'] : undefined;
  if (typeof inProgress !== 'string' || inProgress.trim() === '') {
    return { ok: false, message: 'labels.inProgress に作業中ラベル名を指定してください。' };
  }

  const poll = json['pollIntervalSec'];
  let pollIntervalSec = DEFAULT_POLL_SEC;
  if (poll !== undefined) {
    if (typeof poll !== 'number' || !Number.isFinite(poll) || poll < MIN_POLL_SEC) {
      return {
        ok: false,
        message: `pollIntervalSec は ${MIN_POLL_SEC} 以上の数値にしてください。`,
      };
    }
    pollIntervalSec = Math.floor(poll);
  }

  const shortcut = json['shortcut'];
  if (shortcut !== undefined && (typeof shortcut !== 'string' || shortcut.trim() === '')) {
    return {
      ok: false,
      message: 'shortcut は文字列で指定してください（例: CommandOrControl+Shift+T）。',
    };
  }

  const autoUpdate = json['autoUpdate'];
  if (autoUpdate !== undefined && typeof autoUpdate !== 'boolean') {
    return { ok: false, message: 'autoUpdate は true / false で指定してください。' };
  }

  return {
    ok: true,
    config: {
      repos: validRepos,
      labels: { inProgress },
      pollIntervalSec,
      shortcut: typeof shortcut === 'string' ? shortcut : DEFAULT_SHORTCUT,
      autoUpdate: autoUpdate ?? DEFAULT_AUTO_UPDATE,
    },
  };
}

/**
 * config.json を探して読む。
 * 1. <userData>/config.json（リポジトリ外）
 * 2. 開発時のみ <プロジェクト>/config.json（.gitignore 対象）
 */
export function loadConfig(userDataDir: string, devProjectDir: string | null): ConfigResult {
  const candidates = [path.join(userDataDir, 'config.json')];
  if (devProjectDir) candidates.push(path.join(devProjectDir, 'config.json'));

  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    // config.json が無いときはエラーにせず既定値で動かす（design.md U22）。
    // path は置く予定の場所（そのパスにファイルは無い）
    return {
      ok: true,
      config: {
        repos: [],
        labels: { inProgress: DEFAULT_IN_PROGRESS_LABEL },
        pollIntervalSec: DEFAULT_POLL_SEC,
        shortcut: DEFAULT_SHORTCUT,
        autoUpdate: DEFAULT_AUTO_UPDATE,
      },
      path: path.join(userDataDir, 'config.json'),
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(readFileSync(found, 'utf8'));
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return { ok: false, message: `${found} を JSON として読めません: ${reason}` };
  }
  const v = validateConfig(json);
  if (!v.ok) return { ok: false, message: `${found}: ${v.message}` };
  return { ok: true, config: v.config, path: found };
}
