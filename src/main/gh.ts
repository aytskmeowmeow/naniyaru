import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { parseJson, parseRepoView, repoCheckFailureReason } from './ghParse';

export type GhErrorKind = 'not-installed' | 'not-authenticated' | 'network' | 'other';

export interface GhError {
  kind: GhErrorKind;
  message: string;
}

export type GhResult = { ok: true; stdout: string } | { ok: false; error: GhError };

/** Finder から起動すると PATH が最小限になるため、よくある場所も探す */
const EXTRA_PATHS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];

let cachedGhPath: string | null = null;

function searchPathFromEnv(pathValue: string | undefined): string[] {
  return [...new Set((pathValue ?? '').split(path.delimiter).filter((p) => p !== ''))];
}

function searchPath(): string[] {
  const fromEnv = (process.env.PATH ?? '').split(path.delimiter).filter((p) => p !== '');
  return [...new Set([...fromEnv, ...EXTRA_PATHS])];
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveGhPath(customEnv?: NodeJS.ProcessEnv): string | null {
  if (customEnv !== undefined) {
    // env が明示された場合はキャッシュ・process.env・EXTRA_PATHS を混ぜず、渡された env.PATH のみから探す
    for (const dir of searchPathFromEnv(customEnv.PATH)) {
      const candidate = path.join(dir, 'gh');
      if (isExecutableFile(candidate)) return candidate;
    }
    return null;
  }
  if (cachedGhPath && isExecutableFile(cachedGhPath)) return cachedGhPath;
  for (const dir of searchPath()) {
    const candidate = path.join(dir, 'gh');
    if (isExecutableFile(candidate)) {
      cachedGhPath = candidate;
      return candidate;
    }
  }
  return null;
}

function classify(stderr: string, fallback: string): GhError {
  const text = stderr.trim() || fallback;
  const lower = text.toLowerCase();
  if (
    lower.includes('gh auth login') ||
    lower.includes('not logged') ||
    lower.includes('authentication') ||
    lower.includes('bad credentials') ||
    lower.includes('http 401')
  ) {
    return {
      kind: 'not-authenticated',
      message: 'gh が未認証です。ターミナルで `gh auth login` を実行してください。',
    };
  }
  if (
    lower.includes('dial tcp') ||
    lower.includes('could not resolve') ||
    lower.includes('no such host') ||
    lower.includes('connection refused') ||
    lower.includes('error connecting') ||
    lower.includes('timeout') ||
    lower.includes('network is unreachable') ||
    lower.includes('etimedout')
  ) {
    return {
      kind: 'network',
      message: `GitHub に接続できません（ネットワークを確認してください）: ${firstLine(text)}`,
    };
  }
  return { kind: 'other', message: firstLine(text) };
}

function firstLine(text: string): string {
  return text.split('\n').find((l) => l.trim() !== '') ?? text;
}

export interface RunGhOptions {
  /** gh の {owner} / {repo} プレースホルダと --repo 省略時の対象。検証済みの値だけを渡す */
  ghRepo?: string;
  timeoutMs?: number;
  /** 明示指定時は cachedGhPath・process.env・EXTRA_PATHS を使わず、この env のみで gh を検索・実行する */
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export interface CheckRepoOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export type RepoCheckResult = { ok: true; nameWithOwner: string } | { ok: false; reason: string };

/**
 * リポジトリが見えるか確認し、返ってきた表記（nameWithOwner）を得る。
 * repo は parseRepoInput で検証済みの値だけを渡す
 */
export async function checkRepoExists(
  repo: string,
  options: CheckRepoOptions = {},
): Promise<RepoCheckResult> {
  const res = await runGh(['repo', 'view', repo, '--json', 'nameWithOwner'], {
    ghRepo: repo,
    env: options.env,
    cwd: options.cwd,
  });
  if (!res.ok) {
    return { ok: false, reason: repoCheckFailureReason(repo, res.error.kind, res.error.message) };
  }
  const nameWithOwner = parseRepoView(parseJson(res.stdout));
  if (nameWithOwner === null) {
    return { ok: false, reason: `${repo} が見つかりません（gh で見えません）` };
  }
  return { ok: true, nameWithOwner };
}

/**
 * gh をシェルを介さず execFile で実行する。args は定数か検証済みの値を個別の要素として渡し、
 * 文字列連結でコマンドを組み立てない。
 */
export function runGh(args: readonly string[], options: RunGhOptions = {}): Promise<GhResult> {
  const ghPath = resolveGhPath(options.env);
  if (!ghPath) {
    return Promise.resolve({
      ok: false,
      error: {
        kind: 'not-installed',
        message: 'gh CLI が見つかりません。`brew install gh` でインストールしてください。',
      },
    });
  }
  const env: NodeJS.ProcessEnv =
    options.env !== undefined
      ? {
          ...options.env,
          GH_PROMPT_DISABLED: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          NO_COLOR: '1',
          CLICOLOR: '0',
        }
      : {
          ...process.env,
          PATH: searchPath().join(path.delimiter),
          GH_PROMPT_DISABLED: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          NO_COLOR: '1',
          CLICOLOR: '0',
        };
  if (options.ghRepo) env.GH_REPO = options.ghRepo;
  else delete env.GH_REPO;

  return new Promise((resolve) => {
    execFile(
      ghPath,
      [...args],
      {
        env,
        cwd: options.cwd,
        shell: false,
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = 'code' in err ? err.code : undefined;
          if (code === 'ENOENT') {
            resolve({
              ok: false,
              error: {
                kind: 'not-installed',
                message: 'gh CLI を実行できません（見つかりません）。',
              },
            });
            return;
          }
          if (err.killed) {
            resolve({
              ok: false,
              error: { kind: 'network', message: 'gh の実行がタイムアウトしました。' },
            });
            return;
          }
          resolve({ ok: false, error: classify(stderr, err.message) });
          return;
        }
        resolve({ ok: true, stdout });
      },
    );
  });
}
