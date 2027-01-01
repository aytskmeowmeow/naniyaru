import type { IssueKey, IssueRef } from './types';

/** "owner/name" 形式のリポジトリ名（GitHub の命名規則の範囲） */
export const REPO_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export function issueKey(repo: string, number: number): IssueKey {
  return `${repo}#${number}`;
}

const SHORT_REF_RE = /^([^\s/#]+\/[^\s/#]+)#(\d+)$/;
const ISSUE_URL_RE = /^https:\/\/github\.com\/([^\s/]+\/[^\s/]+)\/issues\/(\d+)\/?$/;
const PR_URL_RE = /^https:\/\/github\.com\/([^\s/]+\/[^\s/]+)\/pull\/(\d+)\/?$/;

/**
 * 紐付け入力から Issue / PR の参照を取り出す（形式だけ見る。リポジトリ名の妥当性は呼び出し側で検証する）。
 * 受け付けるのは「owner/repo#123」（Issue / PR 共通）と、kind に合う GitHub の URL
 * （Issue は /issues/、PR は /pull/）。番号は 1 以上の整数。
 */
export function parseGithubRef(text: string, kind: 'issue' | 'pr'): IssueRef | null {
  const trimmed = text.trim();
  const m =
    SHORT_REF_RE.exec(trimmed) ?? (kind === 'issue' ? ISSUE_URL_RE : PR_URL_RE).exec(trimmed);
  if (!m) return null;
  const repo = m[1];
  const number = Number(m[2]);
  if (repo === undefined || !Number.isSafeInteger(number) || number <= 0) return null;
  return { repo, number };
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

/**
 * 本文の「## ゴール」セクションを取り出す。次の同レベル以上の見出しまで。
 * 見つからない・空なら null。
 */
export function extractGoalSection(body: string): string | null {
  const lines = body.split(/\r?\n/);
  let level = 0;
  const collected: string[] = [];
  for (const line of lines) {
    const h = HEADING_RE.exec(line);
    if (level === 0) {
      if (h && h[2] === 'ゴール') level = (h[1] ?? '').length;
      continue;
    }
    if (h && (h[1] ?? '').length <= level) break;
    collected.push(line);
  }
  const text = collected.join('\n').trim();
  return text === '' ? null : text;
}

/** テキストから https:// の URL を切り出す。描画側でリンク化するために使う */
export type TextSegment = { kind: 'text'; text: string } | { kind: 'link'; url: string };

const URL_RE = /https:\/\/[^\s<>"'）」]+/g;

export function splitLinks(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index;
    if (start > last) segments.push({ kind: 'text', text: text.slice(last, start) });
    const url = m[0].replace(/[.,;:!?)\]]+$/, '');
    segments.push({ kind: 'link', url });
    last = start + url.length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}

const GITHUB_URL_PREFIX = 'https://github.com/';

/**
 * プロジェクトのリポジトリ入力を "owner/name" にそろえる。
 * `https://github.com/owner/name`（末尾の `/`・`.git`・`/issues` などのサブパス・`?` / `#` 以降は除く）と
 * `owner/name`（末尾の `/`・`.git` は除く）を受け付ける。形式が合わなければ null。
 */
export function parseRepoInput(text: string): string | null {
  const trimmed = text.trim();
  let candidate: string;
  if (trimmed.startsWith(GITHUB_URL_PREFIX)) {
    const rest = trimmed.slice(GITHUB_URL_PREFIX.length).split(/[?#]/)[0] ?? '';
    const [owner, name] = rest.split('/');
    if (owner === undefined || name === undefined) return null;
    candidate = `${owner}/${name}`;
  } else {
    candidate = trimmed.replace(/\/+$/, '');
  }
  candidate = candidate.replace(/\.git$/, '');
  return REPO_NAME_RE.test(candidate) ? candidate : null;
}

/** https のみ許可。URL として正しく、プロトコルが https: のものだけ true */
export function isAllowedExternalUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}
