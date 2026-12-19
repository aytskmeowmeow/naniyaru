import { issueKey, parseBlockedByLines, REPO_NAME_RE } from '../shared/parse';
import { toPrView } from '../shared/stage';
import { LOOKUP_LIMIT, planLookups, type LookupTarget, type LookupTask } from '../shared/task';
import type {
  DepRef,
  IssueData,
  IssueKey,
  LinkedIssueView,
  LinkedPrView,
  PrData,
  RepoError,
} from '../shared/types';
import { runGh, type GhError } from './gh';
import {
  parseDepsQuery,
  parseIssueList,
  parseIssueView,
  parseJson,
  parsePrList,
  parsePrView,
  type DepsResult,
} from './ghParse';

const ISSUE_LIMIT = 100;
/** 本文パース時に、状態不明の別リポジトリ Issue を個別に引く上限（1 回の取得あたり） */
const EXTERNAL_LOOKUP_LIMIT = 20;

/**
 * 依存関係の GraphQL クエリ。owner / name は gh の {owner} / {repo} プレースホルダで渡し、
 * 値そのものは GH_REPO 環境変数から gh が埋める（引数に外部入力を連結しない）。
 * 読み取り専用の query のみ。
 */
const DEPS_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    issues(first: ${ISSUE_LIMIT}, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage }
      nodes {
        number
        blockedBy(first: 50) { nodes { number title state repository { nameWithOwner } } }
        blocking(first: 50) { nodes { number title state repository { nameWithOwner } } }
      }
    }
  }
}`;

const ISSUE_FIELDS = 'number,title,body,labels,assignees,state,url';
const PR_FIELDS =
  'number,title,url,closingIssuesReferences,statusCheckRollup,reviewDecision,mergeable';
const PR_VIEW_FIELDS = 'number,title,url,state,statusCheckRollup,reviewDecision,mergeable';

export interface FetchResult {
  issues: IssueData[];
  prs: PrData[];
  errors: RepoError[];
  /** 致命的な gh エラー（未インストール・未認証）。あれば他の結果は空 */
  fatal: GhError | null;
  /** どれかのリポジトリで PR 一覧を取得できなかった（Issue 一覧の失敗で PR を捨てた場合を含む） */
  prListFailed: boolean;
  /** 紐づけ Issue / PR の状態。取得できなかったものは入らない（状態不明） */
  linkedIssues: Map<IssueKey, LinkedIssueView>;
  linkedPrs: Map<IssueKey, LinkedPrView>;
  /** 個別取得の上限を超えて取得しなかった件数 */
  lookupOverflow: number;
  /** Issue 一覧の取得と解釈に成功したリポジトリ（fatal の回は空）。通知抑止の解除に使う */
  issueRepos: string[];
}

interface RepoFetch {
  repo: string;
  issues: IssueData[] | null;
  prs: PrData[];
  /** PR 一覧を取得して解釈できた */
  prsOk: boolean;
  errors: RepoError[];
  fatal: GhError | null;
}

async function fetchDeps(repo: string): Promise<DepsResult | null> {
  const res = await runGh(
    ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `query=${DEPS_QUERY}`],
    { ghRepo: repo },
  );
  if (!res.ok) return null;
  return parseDepsQuery(parseJson(res.stdout));
}

async function fetchRepo(repo: string): Promise<RepoFetch> {
  const [issueRes, prRes, deps] = await Promise.all([
    runGh(
      [
        'issue',
        'list',
        '--repo',
        repo,
        '--state',
        'open',
        '--limit',
        String(ISSUE_LIMIT),
        '--json',
        ISSUE_FIELDS,
      ],
      { ghRepo: repo },
    ),
    runGh(
      ['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', PR_FIELDS],
      { ghRepo: repo },
    ),
    fetchDeps(repo),
  ]);

  const errors: RepoError[] = [];
  for (const r of [issueRes, prRes]) {
    if (!r.ok && (r.error.kind === 'not-installed' || r.error.kind === 'not-authenticated')) {
      return { repo, issues: null, prs: [], prsOk: false, errors: [], fatal: r.error };
    }
  }

  if (!issueRes.ok) {
    errors.push({ repo, message: `Issue を取得できません: ${issueRes.error.message}` });
    return { repo, issues: null, prs: [], prsOk: false, errors, fatal: null };
  }
  const rawIssues = parseIssueList(parseJson(issueRes.stdout));
  if (!rawIssues) {
    errors.push({ repo, message: 'Issue 一覧の形式を解釈できませんでした。' });
    return { repo, issues: null, prs: [], prsOk: false, errors, fatal: null };
  }
  if (rawIssues.length >= ISSUE_LIMIT || deps?.hasNextPage) {
    errors.push({
      repo,
      message: `open の Issue が ${ISSUE_LIMIT} 件を超えています。新しい順に ${ISSUE_LIMIT} 件だけ表示しています。`,
    });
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
    }
  }

  if (!deps) {
    errors.push({
      repo,
      message:
        'GitHub の依存関係（blocked by）を取得できなかったため、本文の「Blocked by #n」行で代用しています。',
    });
  }

  const issues: IssueData[] = rawIssues.map((raw) => {
    const d = deps?.deps.get(raw.number);
    const blockedBy: DepRef[] = d
      ? d.blockedBy
      : parseBlockedByLines(raw.body, repo, raw.number).map((r) => ({
          ...r,
          title: null,
          state: null,
        }));
    return {
      repo,
      ...raw,
      blockedBy,
      blocking: d?.blocking ?? [],
      depSource: d || deps ? 'github' : 'body',
    };
  });

  return { repo, issues, prs, prsOk, errors, fatal: null };
}

/**
 * 本文パースで得たブロッカーは状態が不明なので補う。
 * - 取得に成功した設定済みリポジトリ: open 一覧に無ければ closed とみなす
 * - それ以外（別リポジトリ）: gh issue view で個別に引く（上限あり）
 */
async function resolveUnknownStates(issues: IssueData[], fetchedRepos: Set<string>): Promise<void> {
  const open = new Map<IssueKey, IssueData>();
  for (const i of issues) open.set(issueKey(i.repo, i.number), i);

  const lookups = new Map<IssueKey, DepRef[]>();
  for (const issue of issues) {
    for (const ref of issue.blockedBy) {
      if (ref.state !== null) continue;
      const key = issueKey(ref.repo, ref.number);
      const known = open.get(key);
      if (known) {
        ref.state = 'OPEN';
        ref.title = known.title;
      } else if (fetchedRepos.has(ref.repo)) {
        ref.state = 'CLOSED';
      } else if (REPO_NAME_RE.test(ref.repo)) {
        const list = lookups.get(key) ?? [];
        list.push(ref);
        lookups.set(key, list);
      }
    }
  }

  const targets = [...lookups.entries()].slice(0, EXTERNAL_LOOKUP_LIMIT);
  await Promise.all(
    targets.map(async ([, refs]) => {
      const first = refs[0];
      if (!first) return;
      const res = await runGh(
        [
          'issue',
          'view',
          String(first.number),
          '--repo',
          first.repo,
          '--json',
          'number,title,state',
        ],
        { ghRepo: first.repo },
      );
      if (!res.ok) return;
      const view = parseIssueView(parseJson(res.stdout));
      if (!view) return;
      for (const ref of refs) {
        ref.state = view.state;
        ref.title = view.title;
      }
    }),
  );
}

/** open 一覧に無い紐づけ Issue / PR を gh issue view / gh pr view で個別に取得する */
async function lookupLinked(
  targets: readonly LookupTarget[],
  linkedIssues: Map<IssueKey, LinkedIssueView>,
  linkedPrs: Map<IssueKey, LinkedPrView>,
): Promise<void> {
  await Promise.all(
    targets.map(async (t) => {
      const { repo, number } = t.ref;
      if (!REPO_NAME_RE.test(repo)) return;
      const key = issueKey(repo, number);
      if (t.kind === 'issue') {
        const res = await runGh(
          ['issue', 'view', String(number), '--repo', repo, '--json', 'number,title,state,url'],
          { ghRepo: repo },
        );
        if (!res.ok) return;
        const view = parseIssueView(parseJson(res.stdout));
        if (view) linkedIssues.set(key, { repo, number, ...view });
        return;
      }
      const res = await runGh(
        ['pr', 'view', String(number), '--repo', repo, '--json', PR_VIEW_FIELDS],
        {
          ghRepo: repo,
        },
      );
      if (!res.ok) return;
      const view = parsePrView(parseJson(res.stdout), repo);
      if (view) linkedPrs.set(key, view);
    }),
  );
}

/**
 * 設定リポジトリの open な Issue / PR を取得する。
 * tasks の紐づけ Issue / PR が open 一覧に無ければ、上限（LOOKUP_LIMIT）まで個別に取得する。
 */
export async function fetchAll(
  repos: readonly string[],
  tasks: readonly LookupTask[],
): Promise<FetchResult> {
  const results = await Promise.all(repos.map(fetchRepo));
  const fatal = results.find((r) => r.fatal)?.fatal ?? null;
  if (fatal) {
    return {
      issues: [],
      prs: [],
      errors: [],
      fatal,
      prListFailed: false,
      linkedIssues: new Map(),
      linkedPrs: new Map(),
      lookupOverflow: 0,
      issueRepos: [],
    };
  }

  const issues = results.flatMap((r) => r.issues ?? []);
  const prs = results.flatMap((r) => r.prs);
  const errors = results.flatMap((r) => r.errors);
  const fetchedRepos = new Set(results.filter((r) => r.issues !== null).map((r) => r.repo));
  const prRepos = new Set(results.filter((r) => r.prsOk).map((r) => r.repo));

  if (issues.some((i) => i.depSource === 'body')) {
    await resolveUnknownStates(issues, fetchedRepos);
  }

  // 紐づけ Issue / PR の状態。open 一覧にあるものはそこから、無いものは個別に取得する
  const linkedIssues = new Map<IssueKey, LinkedIssueView>();
  const linkedPrs = new Map<IssueKey, LinkedPrView>();
  const openIssues = new Set<IssueKey>();
  for (const i of issues) {
    const key = issueKey(i.repo, i.number);
    openIssues.add(key);
    linkedIssues.set(key, {
      repo: i.repo,
      number: i.number,
      title: i.title,
      url: i.url,
      state: i.state,
    });
  }
  const openPrs = new Set<IssueKey>();
  for (const p of prs) {
    const key = issueKey(p.repo, p.number);
    openPrs.add(key);
    linkedPrs.set(key, { ...toPrView(p), state: 'OPEN' });
  }
  const plan = planLookups(
    tasks,
    { openIssues, openPrs, issueRepos: fetchedRepos, prRepos },
    LOOKUP_LIMIT,
  );
  await lookupLinked(plan.targets, linkedIssues, linkedPrs);

  return {
    issues,
    prs,
    errors,
    fatal: null,
    prListFailed: results.some((r) => !r.prsOk),
    linkedIssues,
    linkedPrs,
    lookupOverflow: plan.overflow,
    issueRepos: [...fetchedRepos],
  };
}
