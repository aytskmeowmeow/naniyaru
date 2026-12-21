import {
  buildCanonicalRepoMap,
  normalizeImportedTitle,
  validateImportRepos,
  type ImportIssuesResult,
  type ImportMode,
} from '../shared/issueImport';
import { issueKey } from '../shared/parse';
import { computeIssues } from '../shared/stage';
import { computeTaskStage } from '../shared/task';
import type {
  ComputedIssue,
  DepRef,
  DepSource,
  IssueData,
  IssueKey,
  LinkedIssueView,
  PrData,
  RepoError,
  Stage,
} from '../shared/types';
import type { ImportTaskItem, TaskStore } from './db';
import { runGh, type GhError, type GhResult, type RunGhOptions } from './gh';
import {
  extractGraphqlError,
  parseJson,
  parseOpenIssuesPage,
  parsePrList,
  parseViewerLogin,
} from './ghParse';

const ISSUE_PAGE_SIZE = 100;
const PR_LIMIT = 100;
const PR_FIELDS =
  'number,title,url,closingIssuesReferences,statusCheckRollup,reviewDecision,mergeable';
const VIEWER_QUERY = 'query { viewer { login } }';

export interface RepoImportFetch {
  repo: string;
  issues: IssueData[] | null;
  prs: PrData[];
  prsOk: boolean;
  errors: RepoError[];
  fatal: GhError | null;
}

export interface IssueImportSource {
  fetchViewerLogin(): Promise<{ ok: true; login: string } | { ok: false; error: GhError }>;
  fetchRepo(repo: string, assignee: string | null): Promise<RepoImportFetch>;
}

export type GhRunner = (args: readonly string[], options?: RunGhOptions) => Promise<GhResult>;

export interface ImportProjectIssuesParams {
  projectId: number;
  projectRepos: readonly string[];
  mode: ImportMode;
  repos: readonly string[];
  inProgressLabel: string;
  taskStore: TaskStore;
  source?: IssueImportSource;
  /** DB 保存直前の最新プロジェクトリポジトリ取得。null は削除済み */
  getCurrentProjectRepos?: () => readonly string[] | null;
  /** DB 保存直後に同一同期フレーム内で呼ばれる通知抑止用フック */
  onCreated?: (ids: readonly number[]) => void;
}

export interface ImportProjectIssuesOutcome {
  result: ImportIssuesResult;
  createdIds: number[];
}

function isFatalGhError(error: GhError): boolean {
  return error.kind === 'not-installed' || error.kind === 'not-authenticated';
}

function buildOpenIssuesQuery(withDeps: boolean, hasAssignee: boolean): string {
  const varDecls = ['$owner: String!', '$name: String!', '$cursor: String'];
  if (hasAssignee) varDecls.push('$assignee: String!');
  const issueArgs = [
    `first: ${ISSUE_PAGE_SIZE}`,
    'after: $cursor',
    'states: OPEN',
    'orderBy: {field: CREATED_AT, direction: DESC}',
  ];
  if (hasAssignee) issueArgs.push('filterBy: {assignee: $assignee}');
  const depFields = withDeps
    ? `
        blockedBy(first: 50) { nodes { number title state repository { nameWithOwner } } }
        blocking(first: 50) { nodes { number title state repository { nameWithOwner } } }`
    : '';
  return `query(${varDecls.join(', ')}) {
  repository(owner: $owner, name: $name) {
    issues(${issueArgs.join(', ')}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        title
        body
        url
        state
        labels(first: 100) { nodes { name } }
        assignees(first: 100) { nodes { login } }${depFields}
      }
    }
  }
}`;
}

type PaginatedIssuesResult =
  { ok: true; issues: IssueData[] } | { ok: false; error: GhError; canFallbackToBody: boolean };

async function fetchOpenIssuesPaginated(
  execGh: GhRunner,
  repo: string,
  assignee: string | null,
  withDeps: boolean,
): Promise<PaginatedIssuesResult> {
  const depSource: DepSource = withDeps ? 'github' : 'body';
  const query = buildOpenIssuesQuery(withDeps, assignee !== null);
  const seenCursors = new Set<string>();
  const all: IssueData[] = [];
  let cursor: string | null = null;

  for (;;) {
    const args: string[] = [
      'api',
      'graphql',
      '-F',
      'owner={owner}',
      '-F',
      'name={repo}',
      '-f',
      `query=${query}`,
    ];
    if (cursor !== null) args.push('-f', `cursor=${cursor}`);
    if (assignee !== null) args.push('-f', `assignee=${assignee}`);

    const res = await execGh(args, { ghRepo: repo });
    if (!res.ok) {
      return { ok: false, error: res.error, canFallbackToBody: res.error.kind === 'other' };
    }

    const json = parseJson(res.stdout);
    const gqlError = extractGraphqlError(json);
    if (gqlError !== null) {
      return { ok: false, error: { kind: 'other', message: gqlError }, canFallbackToBody: true };
    }

    const page = parseOpenIssuesPage(json, repo, depSource);
    if (!page) {
      return {
        ok: false,
        error: { kind: 'other', message: 'Issue 一覧の形式を解釈できませんでした。' },
        canFallbackToBody: true,
      };
    }
    all.push(...page.issues);
    if (!page.hasNextPage) return { ok: true, issues: all };
    if (page.endCursor === null || seenCursors.has(page.endCursor)) {
      return {
        ok: false,
        error: { kind: 'other', message: 'Issue 一覧のページネーションカーソルが不正です。' },
        canFallbackToBody: false,
      };
    }
    seenCursors.add(page.endCursor);
    cursor = page.endCursor;
  }
}

async function fetchOpenIssuesWithFallback(
  execGh: GhRunner,
  repo: string,
  assignee: string | null,
): Promise<PaginatedIssuesResult> {
  const first = await fetchOpenIssuesPaginated(execGh, repo, assignee, true);
  if (first.ok || isFatalGhError(first.error) || !first.canFallbackToBody) return first;
  return fetchOpenIssuesPaginated(execGh, repo, assignee, false);
}

/** `gh` CLI を用いた既定の Issue / PR 取得ソースを作成する */
export function createGhImportSource(execGh: GhRunner = runGh): IssueImportSource {
  return {
    async fetchViewerLogin(): Promise<{ ok: true; login: string } | { ok: false; error: GhError }> {
      const res = await execGh(['api', 'graphql', '-f', `query=${VIEWER_QUERY}`]);
      if (!res.ok) return { ok: false, error: res.error };
      const json = parseJson(res.stdout);
      const gqlError = extractGraphqlError(json);
      if (gqlError !== null) {
        return { ok: false, error: { kind: 'other', message: gqlError } };
      }
      const login = parseViewerLogin(json);
      if (login === null) {
        return {
          ok: false,
          error: { kind: 'other', message: 'GitHub の認証ユーザー情報を取得できませんでした。' },
        };
      }
      return { ok: true, login };
    },

    async fetchRepo(repo: string, assignee: string | null): Promise<RepoImportFetch> {
      const [issueRes, prRes] = await Promise.all([
        fetchOpenIssuesWithFallback(execGh, repo, assignee),
        execGh(
          [
            'pr',
            'list',
            '--repo',
            repo,
            '--state',
            'open',
            '--limit',
            String(PR_LIMIT),
            '--json',
            PR_FIELDS,
          ],
          { ghRepo: repo },
        ),
      ]);

      if (!issueRes.ok && isFatalGhError(issueRes.error)) {
        return { repo, issues: null, prs: [], prsOk: false, errors: [], fatal: issueRes.error };
      }
      if (!prRes.ok && isFatalGhError(prRes.error)) {
        return { repo, issues: null, prs: [], prsOk: false, errors: [], fatal: prRes.error };
      }

      const errors: RepoError[] = [];
      if (!issueRes.ok) {
        errors.push({ repo, message: `Issue を取得できません: ${issueRes.error.message}` });
        return { repo, issues: null, prs: [], prsOk: false, errors, fatal: null };
      }

      let prs: PrData[] = [];
      let prsOk = false;
      if (!prRes.ok) {
        errors.push({ repo, message: `PR を取得できません: ${prRes.error.message}` });
      } else {
        const parsed = parsePrList(parseJson(prRes.stdout), repo);
        if (parsed) {
          prs = parsed;
          prsOk = true;
        } else {
          errors.push({ repo, message: 'PR 一覧の形式を解釈できませんでした。' });
        }
      }

      return { repo, issues: issueRes.issues, prs, prsOk, errors, fatal: null };
    },
  };
}

const defaultSource: IssueImportSource = createGhImportSource();

function canonicalizeRepoName(repo: string, canonicalByLower: ReadonlyMap<string, string>): string {
  return canonicalByLower.get(repo.toLowerCase()) ?? repo;
}

function normalizeDepRef(ref: DepRef, canonicalByLower: ReadonlyMap<string, string>): DepRef {
  return { ...ref, repo: canonicalizeRepoName(ref.repo, canonicalByLower) };
}

function normalizePrForProject(pr: PrData, canonicalByLower: ReadonlyMap<string, string>): PrData {
  return {
    ...pr,
    repo: canonicalizeRepoName(pr.repo, canonicalByLower),
    closingIssues: pr.closingIssues.map((ref) => ({
      ...ref,
      repo: canonicalizeRepoName(ref.repo, canonicalByLower),
    })),
  };
}

/**
 * 本文パース由来の未解決ブロッカー（state === null）を補完する。
 * - mode === 'all': 取得成功したリポジトリの open 一覧に無ければ CLOSED とみなす
 * - mode === 'assigned': 未取得の open Issue を誤って CLOSED にしないよう、OPEN が確定しているもののみ補完する
 */
function resolveBodyBlockers(
  issues: readonly IssueData[],
  fetchedRepoLowers: ReadonlySet<string>,
  mode: ImportMode,
): IssueData[] {
  const openByKey = new Map<IssueKey, IssueData>();
  for (const issue of issues) {
    openByKey.set(issueKey(issue.repo.toLowerCase(), issue.number), issue);
  }

  return issues.map((issue) => {
    if (issue.depSource !== 'body') return issue;
    const blockedBy: DepRef[] = issue.blockedBy.map((ref): DepRef => {
      if (ref.state !== null) return ref;
      const lower = ref.repo.toLowerCase();
      const known = openByKey.get(issueKey(lower, ref.number));
      if (known) {
        return { ...ref, state: 'OPEN', title: known.title };
      }
      if (mode === 'all' && fetchedRepoLowers.has(lower)) {
        return { ...ref, state: 'CLOSED' };
      }
      return ref;
    });
    return { ...issue, blockedBy };
  });
}

function isAssignedTo(issue: IssueData, viewerLoginLower: string): boolean {
  return issue.assignees.some((login) => login.toLowerCase() === viewerLoginLower);
}

/**
 * 指定されたリポジトリから open Issue を取得し、計算ステージを算出して DB へ一括インポートする。
 */
export async function importProjectIssues(
  params: ImportProjectIssuesParams,
): Promise<ImportProjectIssuesOutcome> {
  const validated = validateImportRepos(params.repos, params.projectRepos);
  if (!validated.ok) {
    return { result: { ok: false, reason: validated.reason }, createdIds: [] };
  }

  const source = params.source ?? defaultSource;
  let viewerLogin: string | null = null;
  if (params.mode === 'assigned') {
    const viewerRes = await source.fetchViewerLogin();
    if (!viewerRes.ok) {
      return { result: { ok: false, reason: viewerRes.error.message }, createdIds: [] };
    }
    viewerLogin = viewerRes.login;
  }

  const fetched = await Promise.all(
    validated.repos.map((repo) => source.fetchRepo(repo, viewerLogin)),
  );
  const fatal = fetched.find((r) => r.fatal !== null)?.fatal ?? null;
  if (fatal !== null) {
    return { result: { ok: false, reason: fatal.message }, createdIds: [] };
  }

  const canonicalByLower = buildCanonicalRepoMap(params.projectRepos);
  const errors: RepoError[] = fetched.flatMap((r) => r.errors);
  const fetchedRepoLowers = new Set<string>();
  const allOpenIssues: IssueData[] = [];
  const allNormalizedPrs: PrData[] = [];
  const repoEntries: Array<{ repo: string; issues: IssueData[]; prsOk: boolean }> = [];

  for (let i = 0; i < validated.repos.length; i++) {
    const canonicalRepo = validated.repos[i];
    const repoResult = fetched[i];
    if (canonicalRepo === undefined || repoResult === undefined || repoResult.issues === null) {
      continue;
    }

    const openIssues: IssueData[] = repoResult.issues
      .filter((issue) => issue.state === 'OPEN')
      .map((issue) => ({
        ...issue,
        repo: canonicalRepo,
        blockedBy: issue.blockedBy.map((ref) => normalizeDepRef(ref, canonicalByLower)),
        blocking: issue.blocking.map((ref) => normalizeDepRef(ref, canonicalByLower)),
      }));

    fetchedRepoLowers.add(canonicalRepo.toLowerCase());
    allOpenIssues.push(...openIssues);
    if (repoResult.prsOk) {
      for (const pr of repoResult.prs) {
        allNormalizedPrs.push(normalizePrForProject(pr, canonicalByLower));
      }
    }
    repoEntries.push({ repo: canonicalRepo, issues: openIssues, prsOk: repoResult.prsOk });
  }

  const resolvedIssues = resolveBodyBlockers(allOpenIssues, fetchedRepoLowers, params.mode);
  const computedIssues = computeIssues({
    issues: resolvedIssues,
    prs: allNormalizedPrs,
    inProgressLabel: params.inProgressLabel,
  });
  const issueCardByKey = new Map<IssueKey, ComputedIssue>(
    computedIssues.map((card) => [card.key, card]),
  );

  const viewerLoginLower = viewerLogin?.toLowerCase() ?? null;
  const items: ImportTaskItem[] = [];

  for (const entry of repoEntries) {
    const targetIssues =
      viewerLoginLower === null
        ? entry.issues
        : entry.issues.filter((issue) => isAssignedTo(issue, viewerLoginLower));

    if (!entry.prsOk) {
      for (const issue of targetIssues) {
        items.push({
          title: normalizeImportedTitle(issue.title, entry.repo, issue.number),
          issue: { repo: entry.repo, number: issue.number },
          stage: 'ready',
          lastComputedStage: null,
        });
      }
      continue;
    }

    for (const issue of targetIssues) {
      const key = issueKey(entry.repo, issue.number);
      const linkedIssue: LinkedIssueView = {
        repo: entry.repo,
        number: issue.number,
        title: issue.title,
        url: issue.url,
        state: 'OPEN',
      };
      const computed = computeTaskStage({
        issue: { repo: entry.repo, number: issue.number },
        pr: null,
        linkedIssue,
        linkedPr: null,
        issueCard: issueCardByKey.get(key) ?? null,
        prListFailed: false,
        inProgressLabel: params.inProgressLabel,
      });
      const stage: Stage = computed === null || computed === 'unknown' ? 'ready' : computed;
      const lastComputedStage: Stage | null = computed === 'unknown' ? null : computed;
      items.push({
        title: normalizeImportedTitle(issue.title, entry.repo, issue.number),
        issue: { repo: entry.repo, number: issue.number },
        stage,
        lastComputedStage,
      });
    }
  }

  let finalItems = items;
  if (params.getCurrentProjectRepos) {
    const currentRepos = params.getCurrentProjectRepos();
    if (currentRepos === null) {
      return { result: { ok: false, reason: 'プロジェクトが見つかりません' }, createdIds: [] };
    }
    const currentLower = new Set(currentRepos.map((repo) => repo.toLowerCase()));
    for (const repo of validated.repos) {
      const lower = repo.toLowerCase();
      if (fetchedRepoLowers.has(lower) && !currentLower.has(lower)) {
        errors.push({
          repo,
          message: 'インポート中にプロジェクトから外されたためスキップしました',
        });
      }
    }
    finalItems = items.filter((item) => currentLower.has(item.issue.repo.toLowerCase()));
  }

  const saved = params.taskStore.importIssues(params.projectId, finalItems);
  if (saved.createdIds.length > 0) {
    params.onCreated?.(saved.createdIds);
  }
  return {
    result: {
      ok: true,
      createdCount: saved.createdIds.length,
      skippedCount: saved.skippedCount,
      errors,
    },
    createdIds: saved.createdIds,
  };
}
