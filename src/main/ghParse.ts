import { parseBlockedByLines, REPO_NAME_RE } from '../shared/parse';
import type { GhErrorKind } from './gh';
import { isPrReady } from '../shared/stage';
import type {
  CiState,
  DepRef,
  DepSource,
  IssueData,
  IssueRef,
  IssueState,
  LinkedPrView,
  MergeableState,
  PrData,
  PrState,
  ReviewState,
} from '../shared/types';

type Rec = Record<string, unknown>;

function isRecord(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(r: Rec, k: string): string {
  const v = r[k];
  return typeof v === 'string' ? v : '';
}

function num(r: Rec, k: string): number | null {
  const v = r[k];
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}

function arr(r: Rec, k: string): unknown[] {
  const v = r[k];
  return Array.isArray(v) ? v : [];
}

function rec(r: Rec, k: string): Rec {
  const v = r[k];
  return isRecord(v) ? v : {};
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function toState(v: string): IssueState | null {
  if (v === 'OPEN') return 'OPEN';
  if (v === 'CLOSED') return 'CLOSED';
  return null;
}

/** gh issue list --json number,title,body,labels,assignees,state,url の 1 件 */
export interface RawIssue {
  number: number;
  title: string;
  body: string;
  url: string;
  state: IssueState;
  labels: string[];
  assignees: string[];
}

export function parseIssueList(json: unknown): RawIssue[] | null {
  if (!Array.isArray(json)) return null;
  const out: RawIssue[] = [];
  for (const item of json) {
    if (!isRecord(item)) continue;
    const number = num(item, 'number');
    const state = toState(str(item, 'state'));
    if (number === null || state === null) continue;
    out.push({
      number,
      title: str(item, 'title'),
      body: str(item, 'body'),
      url: str(item, 'url'),
      state,
      labels: arr(item, 'labels')
        .filter(isRecord)
        .map((l) => str(l, 'name')),
      assignees: arr(item, 'assignees')
        .filter(isRecord)
        .map((a) => str(a, 'login')),
    });
  }
  return out;
}

const CHECK_OK = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const CHECK_PENDING_STATES = new Set(['PENDING', 'EXPECTED']);

/** statusCheckRollup（CheckRun / StatusContext の混在）を 1 つの CI 状態にまとめる */
export function summarizeChecks(rollup: unknown[]): CiState {
  if (rollup.length === 0) return 'NONE';
  let pending = false;
  for (const c of rollup) {
    if (!isRecord(c)) continue;
    if (str(c, '__typename') === 'StatusContext') {
      const state = str(c, 'state');
      if (state === 'SUCCESS') continue;
      if (CHECK_PENDING_STATES.has(state)) pending = true;
      else return 'FAILURE';
      continue;
    }
    // CheckRun
    if (str(c, 'status') !== 'COMPLETED') {
      pending = true;
      continue;
    }
    if (!CHECK_OK.has(str(c, 'conclusion'))) return 'FAILURE';
  }
  return pending ? 'PENDING' : 'SUCCESS';
}

function toReview(v: string): ReviewState {
  if (v === 'APPROVED' || v === 'CHANGES_REQUESTED' || v === 'REVIEW_REQUIRED') return v;
  return 'NONE';
}

function toMergeable(v: string): MergeableState {
  if (v === 'MERGEABLE' || v === 'CONFLICTING') return v;
  return 'UNKNOWN';
}

function closingRef(v: unknown): IssueRef | null {
  if (!isRecord(v)) return null;
  const number = num(v, 'number');
  const repoRec = rec(v, 'repository');
  const repo = `${str(rec(repoRec, 'owner'), 'login')}/${str(repoRec, 'name')}`;
  if (number === null || !REPO_NAME_RE.test(repo)) return null;
  return { repo, number };
}

/** gh pr list --json number,title,url,closingIssuesReferences,statusCheckRollup,reviewDecision,mergeable */
export function parsePrList(json: unknown, repo: string): PrData[] | null {
  if (!Array.isArray(json)) return null;
  const out: PrData[] = [];
  for (const item of json) {
    if (!isRecord(item)) continue;
    const number = num(item, 'number');
    if (number === null) continue;
    out.push({
      repo,
      number,
      title: str(item, 'title'),
      url: str(item, 'url'),
      closingIssues: arr(item, 'closingIssuesReferences')
        .map(closingRef)
        .filter((r): r is IssueRef => r !== null),
      ci: summarizeChecks(arr(item, 'statusCheckRollup')),
      review: toReview(str(item, 'reviewDecision')),
      mergeable: toMergeable(str(item, 'mergeable')),
    });
  }
  return out;
}

export interface IssueDeps {
  blockedBy: DepRef[];
  blocking: DepRef[];
}

function depNode(v: unknown): DepRef | null {
  if (!isRecord(v)) return null;
  const number = num(v, 'number');
  const repo = str(rec(v, 'repository'), 'nameWithOwner');
  if (number === null || !REPO_NAME_RE.test(repo)) return null;
  return { repo, number, title: str(v, 'title') || null, state: toState(str(v, 'state')) };
}

function depNodes(issue: Rec, field: string): DepRef[] {
  return arr(rec(issue, field), 'nodes')
    .map(depNode)
    .filter((d): d is DepRef => d !== null);
}

export interface DepsResult {
  deps: Map<number, IssueDeps>;
  hasNextPage: boolean;
}

/** GraphQL の依存関係クエリ結果。形が想定と違えば null（フォールバックへ） */
export function parseDepsQuery(json: unknown): DepsResult | null {
  if (!isRecord(json)) return null;
  if (arr(json, 'errors').length > 0) return null;
  const issues = rec(rec(rec(json, 'data'), 'repository'), 'issues');
  const nodes = issues['nodes'];
  if (!Array.isArray(nodes)) return null;
  const deps = new Map<number, IssueDeps>();
  for (const n of nodes) {
    if (!isRecord(n)) continue;
    const number = num(n, 'number');
    if (number === null) continue;
    deps.set(number, { blockedBy: depNodes(n, 'blockedBy'), blocking: depNodes(n, 'blocking') });
  }
  return { deps, hasNextPage: rec(issues, 'pageInfo')['hasNextPage'] === true };
}

/** GraphQL 応答に errors 配列があれば先頭のメッセージを返す */
export function extractGraphqlError(json: unknown): string | null {
  if (!isRecord(json)) return null;
  const errors = arr(json, 'errors');
  if (errors.length === 0) return null;
  const first = errors[0];
  if (isRecord(first)) {
    const message = str(first, 'message').trim();
    if (message !== '') return message;
  }
  return 'GraphQL エラーが発生しました。';
}

/** gh api graphql の viewer { login } 応答からログイン名を返す */
export function parseViewerLogin(json: unknown): string | null {
  if (!isRecord(json)) return null;
  if (arr(json, 'errors').length > 0) return null;
  const login = str(rec(rec(json, 'data'), 'viewer'), 'login').trim();
  return login === '' ? null : login;
}

export interface OpenIssuesPage {
  issues: IssueData[];
  hasNextPage: boolean;
  endCursor: string | null;
}

/** GraphQL のページネーション付き open Issue クエリ応答を解釈する */
export function parseOpenIssuesPage(
  json: unknown,
  repo: string,
  depSource: DepSource,
): OpenIssuesPage | null {
  if (!isRecord(json)) return null;
  if (arr(json, 'errors').length > 0) return null;
  const data = rec(json, 'data');
  const repository = data['repository'];
  if (!isRecord(repository)) return null;
  const issuesObj = repository['issues'];
  if (!isRecord(issuesObj)) return null;
  const nodes = issuesObj['nodes'];
  if (!Array.isArray(nodes)) return null;

  const pageInfo = rec(issuesObj, 'pageInfo');
  const hasNextPage = pageInfo['hasNextPage'] === true;
  const rawCursor = pageInfo['endCursor'];
  const endCursor = typeof rawCursor === 'string' && rawCursor !== '' ? rawCursor : null;

  const issues: IssueData[] = [];
  for (const n of nodes) {
    if (!isRecord(n)) continue;
    const state = toState(str(n, 'state'));
    if (state !== 'OPEN') continue;
    const number = num(n, 'number');
    if (number === null) continue;
    const body = str(n, 'body');
    const labels = arr(rec(n, 'labels'), 'nodes')
      .filter(isRecord)
      .map((l) => str(l, 'name'));
    const assignees = arr(rec(n, 'assignees'), 'nodes')
      .filter(isRecord)
      .map((a) => str(a, 'login'));
    const blockedBy: DepRef[] =
      depSource === 'github'
        ? depNodes(n, 'blockedBy')
        : parseBlockedByLines(body, repo, number).map((r) => ({
            ...r,
            title: null,
            state: null,
          }));
    const blocking: DepRef[] = depSource === 'github' ? depNodes(n, 'blocking') : [];
    issues.push({
      repo,
      number,
      title: str(n, 'title'),
      body,
      url: str(n, 'url'),
      state: 'OPEN',
      labels,
      assignees,
      blockedBy,
      blocking,
      depSource,
    });
  }

  return { issues, hasNextPage, endCursor };
}

/** gh issue view --json number,title,state,url */
export function parseIssueView(
  json: unknown,
): { title: string; state: IssueState; url: string } | null {
  if (!isRecord(json)) return null;
  const state = toState(str(json, 'state'));
  if (state === null) return null;
  return { title: str(json, 'title'), state, url: str(json, 'url') };
}

/** リポジトリの存在確認（repo view の nameWithOwner）。リポジトリ名として妥当でなければ null */
export function parseRepoView(json: unknown): string | null {
  if (!isRecord(json)) return null;
  const name = str(json, 'nameWithOwner');
  return REPO_NAME_RE.test(name) ? name : null;
}

/**
 * リポジトリの存在確認に失敗したときの拒否理由。
 * 未インストール・未認証は gh のメッセージ、ネットワークは専用の文言、それ以外は「見つかりません」。
 * 存在しないリポジトリに対しても "Could not resolve to a Repository" が返り、
 * gh.ts の分類ではネットワーク扱いになるので、その文言は「見つかりません」に戻す。
 */
export function repoCheckFailureReason(repo: string, kind: GhErrorKind, message: string): string {
  const notFound = `${repo} が見つかりません（gh で見えません）`;
  if (kind === 'not-installed' || kind === 'not-authenticated') return message;
  if (kind === 'network') {
    if (message.toLowerCase().includes('could not resolve to a repository')) return notFound;
    return '確認できませんでした（ネットワーク）';
  }
  return notFound;
}

function toPrState(v: string): PrState | null {
  if (v === 'OPEN' || v === 'MERGED' || v === 'CLOSED') return v;
  return null;
}

/** gh pr view --json number,title,url,state,statusCheckRollup,reviewDecision,mergeable */
export function parsePrView(json: unknown, repo: string): LinkedPrView | null {
  if (!isRecord(json)) return null;
  const number = num(json, 'number');
  const state = toPrState(str(json, 'state'));
  if (number === null || state === null) return null;
  const ci = summarizeChecks(arr(json, 'statusCheckRollup'));
  const review = toReview(str(json, 'reviewDecision'));
  const mergeable = toMergeable(str(json, 'mergeable'));
  return {
    repo,
    number,
    title: str(json, 'title'),
    url: str(json, 'url'),
    ci,
    review,
    mergeable,
    // マージ可能の判定は open の PR だけ
    ready: state === 'OPEN' && isPrReady({ ci, review, mergeable }),
    state,
  };
}
