import { MAX_TITLE_LENGTH } from './taskOps';
import type { ImportIssuesInput, ImportIssuesResult, ImportMode } from './types';

export type { ImportIssuesInput, ImportIssuesResult, ImportMode };

const MAX_IMPORT_REPOS = 50;
const MAX_IMPORT_REPO_LENGTH = 500;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * インポートするタスクのタイトルを正規化する。
 * 前後空白を除き、空なら `<repo>#<number>`、200 文字超なら先頭 200 文字に切り詰める。
 */
export function normalizeImportedTitle(rawTitle: string, repo: string, number: number): string {
  const trimmed = rawTitle.trim();
  if (trimmed === '') return `${repo}#${number}`;
  if (trimmed.length > MAX_TITLE_LENGTH) return trimmed.slice(0, MAX_TITLE_LENGTH);
  return trimmed;
}

/** プロジェクトのリポジトリ一覧から「小文字 → 正規表記」の対応表を作る（先勝ち） */
export function buildCanonicalRepoMap(projectRepos: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const repo of projectRepos) {
    const lower = repo.toLowerCase();
    if (!map.has(lower)) map.set(lower, repo);
  }
  return map;
}

/**
 * インポート対象リポジトリを検証する。
 * 空配列と未登録リポジトリ（大文字小文字無視）を拒否し、重複を除いてプロジェクト側の表記で返す。
 */
export function validateImportRepos(
  requestedRepos: readonly string[],
  projectRepos: readonly string[],
): { ok: true; repos: string[] } | { ok: false; reason: string } {
  if (requestedRepos.length === 0) {
    return { ok: false, reason: '対象リポジトリを 1 件以上選択してください' };
  }
  const canonicalByLower = buildCanonicalRepoMap(projectRepos);
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const requested of requestedRepos) {
    const lower = requested.toLowerCase();
    const canonical = canonicalByLower.get(lower);
    if (canonical === undefined) {
      return { ok: false, reason: `${requested} はこのプロジェクトのリポジトリにありません` };
    }
    if (seen.has(lower)) continue;
    seen.add(lower);
    normalized.push(canonical);
  }
  return { ok: true, repos: normalized };
}

/** IPC 等から受け取った生のインポート入力を検証する */
export function parseImportInput(
  raw: unknown,
  projectRepos: readonly string[],
): { ok: true; mode: ImportMode; repos: string[] } | { ok: false; reason: string } {
  if (!isRecord(raw)) {
    return { ok: false, reason: 'インポートの入力形式が不正です' };
  }
  const mode = raw['mode'];
  if (mode !== 'all' && mode !== 'assigned') {
    return { ok: false, reason: 'インポート対象モードが不正です' };
  }
  const rawRepos = raw['repos'];
  if (!Array.isArray(rawRepos) || rawRepos.length > MAX_IMPORT_REPOS) {
    return { ok: false, reason: '対象リポジトリの指定が不正です' };
  }
  const repos: string[] = [];
  for (const item of rawRepos) {
    if (typeof item !== 'string' || item.length > MAX_IMPORT_REPO_LENGTH) {
      return { ok: false, reason: '対象リポジトリの指定が不正です' };
    }
    repos.push(item);
  }
  const validated = validateImportRepos(repos, projectRepos);
  if (!validated.ok) return validated;
  return { ok: true, mode, repos: validated.repos };
}

/** エラー無し完了時のトースト文言を整形する */
export function formatImportToast(createdCount: number, skippedCount: number): string {
  if (createdCount > 0 && skippedCount > 0) {
    return `${createdCount} 件をインポートしました（${skippedCount} 件は既存タスクのためスキップ）`;
  }
  if (createdCount > 0) {
    return `${createdCount} 件をインポートしました`;
  }
  if (skippedCount > 0) {
    return `新しくインポートする Issue はありませんでした（${skippedCount} 件は既存タスクのためスキップ）`;
  }
  return 'インポート対象の open Issue はありませんでした';
}
