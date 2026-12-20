import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { REPO_NAME_RE } from '../shared/parse';

const GIT_TIMEOUT_MS = 5_000;

const HTTPS_GITHUB_RE = /^https:\/\/github\.com\/([^/\s]+\/[^/\s?#]+?)(?:\.git)?\/?$/;
const SCP_GITHUB_RE = /^git@github\.com:([^/\s]+\/[^/\s?#]+?)(?:\.git)?\/?$/;
const SSH_GITHUB_RE = /^ssh:\/\/git@github\.com\/([^/\s]+\/[^/\s?#]+?)(?:\.git)?\/?$/;

/**
 * git remote の URL から GitHub の "owner/repo" を抽出する。
 * 対応形式:
 * - https://github.com/owner/repo(.git)
 * - git@github.com:owner/repo(.git)
 * - ssh://git@github.com/owner/repo(.git)
 */
export function parseGitRemoteUrl(url: string): string | null {
  const trimmed = url.trim();
  const match =
    HTTPS_GITHUB_RE.exec(trimmed) ?? SCP_GITHUB_RE.exec(trimmed) ?? SSH_GITHUB_RE.exec(trimmed);
  const candidate = match?.[1];
  if (candidate === undefined) return null;
  return REPO_NAME_RE.test(candidate) ? candidate : null;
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

function resolveGitPath(env: NodeJS.ProcessEnv): string | null {
  const dirs = (env.PATH ?? '').split(path.delimiter).filter((p) => p !== '');
  for (const dir of dirs) {
    const candidate = path.join(dir, 'git');
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function runGit(
  gitPath: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      gitPath,
      [...args],
      {
        cwd,
        env,
        shell: false,
        timeout: GIT_TIMEOUT_MS,
        encoding: 'utf8',
      },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/**
 * カレントディレクトリの git remote から GitHub リポジトリ（owner/repo）の候補一覧を返す。
 * origin を優先し、残りは remote 名の昇順で調べる。git 実行不可・非 git ディレクトリでは空配列。
 */
export async function detectGitHubRepos(cwd: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const gitPath = resolveGitPath(env);
  if (gitPath === null) return [];

  const listOut = await runGit(gitPath, ['remote'], cwd, env);
  if (listOut === null) return [];

  const names = listOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (names.length === 0) return [];

  const ordered = [
    ...names.filter((n) => n === 'origin'),
    ...names.filter((n) => n !== 'origin').sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  ];

  const seen = new Set<string>();
  const repos: string[] = [];
  for (const name of ordered) {
    const urlOut = await runGit(gitPath, ['remote', 'get-url', name], cwd, env);
    if (urlOut === null) continue;
    const repo = parseGitRemoteUrl(urlOut);
    if (repo === null) continue;
    const key = repo.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    repos.push(repo);
  }
  return repos;
}
