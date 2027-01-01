import { issueKey, REPO_NAME_RE } from '../shared/parse';
import { toPrView } from '../shared/stage';
import { LOOKUP_LIMIT, planLookups, type LookupTarget, type LookupTask } from '../shared/task';
import type {
  IssueData,
  IssueKey,
  LinkedIssueView,
  LinkedPrView,
  PrData,
  RepoError,
} from '../shared/types';
import { runGh, type GhError } from './gh';
import { parseIssueList, parseIssueView, parseJson, parsePrList, parsePrView } from './ghParse';

const ISSUE_LIMIT = 100;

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
  /**
   * gh での取得が失敗した（一覧の取得・解釈の失敗、紐づけ Issue / PR の個別取得の失敗）。
   * 警告（100 件超・上限超過）は含まない。
   * 致命的な gh エラーの回は偽（fatal で見る）
   */
  fetchFailed: boolean;
  /** 紐づけ Issue / PR の状態。取得できなかったものは入らない（状態不明） */
  linkedIssues: Map<IssueKey, LinkedIssueView>;
  linkedPrs: Map<IssueKey, LinkedPrView>;
  /** 個別取得の上限を超えて取得しなかった件数 */
  lookupOverflow: number;
}

interface RepoFetch {
  repo: string;
  issues: IssueData[] | null;
  prs: PrData[];
  /** PR 一覧を取得して解釈できた */
  prsOk: boolean;
  /** 一覧の取得または解釈に失敗した（致命的エラーの回は偽） */
  failed: boolean;
  errors: RepoError[];
  fatal: GhError | null;
}

async function fetchRepo(repo: string): Promise<RepoFetch> {
  const [issueRes, prRes] = await Promise.all([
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
  ]);

  const errors: RepoError[] = [];
  for (const r of [issueRes, prRes]) {
    if (!r.ok && (r.error.kind === 'not-installed' || r.error.kind === 'not-authenticated')) {
      return {
        repo,
        issues: null,
        prs: [],
        prsOk: false,
        failed: false,
        errors: [],
        fatal: r.error,
      };
    }
  }

  if (!issueRes.ok) {
    errors.push({ repo, message: `Issue を取得できません: ${issueRes.error.message}` });
    return { repo, issues: null, prs: [], prsOk: false, failed: true, errors, fatal: null };
  }
  const rawIssues = parseIssueList(parseJson(issueRes.stdout));
  if (!rawIssues) {
    errors.push({ repo, message: 'Issue 一覧の形式を解釈できませんでした。' });
    return { repo, issues: null, prs: [], prsOk: false, failed: true, errors, fatal: null };
  }
  if (rawIssues.length >= ISSUE_LIMIT) {
    errors.push({
      repo,
      message: `open の Issue が ${ISSUE_LIMIT} 件を超えています。新しい順に ${ISSUE_LIMIT} 件だけ表示しています。`,
    });
  }

  let prs: PrData[] = [];
  let prsOk = false;
  let failed = false;
  if (!prRes.ok) {
    errors.push({ repo, message: `PR を取得できません: ${prRes.error.message}` });
    failed = true;
  } else {
    const parsed = parsePrList(parseJson(prRes.stdout), repo);
    if (parsed) {
      prs = parsed;
      prsOk = true;
    } else {
      errors.push({ repo, message: 'PR 一覧の形式を解釈できませんでした。' });
      failed = true;
    }
  }

  const issues: IssueData[] = rawIssues.map((raw) => ({ repo, ...raw }));

  return { repo, issues, prs, prsOk, failed, errors, fatal: null };
}

/** 同じ repo・同じ文言のエラーを 1 件にまとめる（同じ Issue / PR を複数のタスクが紐づけた場合） */
function dedupeErrors(errors: readonly RepoError[]): RepoError[] {
  const seen = new Set<string>();
  const out: RepoError[] = [];
  for (const e of errors) {
    const id = `${e.repo ?? ''}\n${e.message}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(e);
  }
  return out;
}

/**
 * open 一覧に無い紐づけ Issue / PR を gh issue view / gh pr view で個別に取得する。
 * 取得または解釈に失敗したものは、エラー欄に出すエラーとして返す（そのタスクは状態不明になる）
 */
async function lookupLinked(
  targets: readonly LookupTarget[],
  linkedIssues: Map<IssueKey, LinkedIssueView>,
  linkedPrs: Map<IssueKey, LinkedPrView>,
): Promise<RepoError[]> {
  const errors: RepoError[] = [];
  await Promise.all(
    targets.map(async (t): Promise<void> => {
      const { repo, number } = t.ref;
      if (!REPO_NAME_RE.test(repo)) return;
      const key = issueKey(repo, number);
      const label = t.kind === 'issue' ? 'Issue' : 'PR';
      const res =
        t.kind === 'issue'
          ? await runGh(
              ['issue', 'view', String(number), '--repo', repo, '--json', 'number,title,state,url'],
              { ghRepo: repo },
            )
          : await runGh(['pr', 'view', String(number), '--repo', repo, '--json', PR_VIEW_FIELDS], {
              ghRepo: repo,
            });
      if (!res.ok) {
        errors.push({
          repo,
          message: `紐づけた ${label} #${number} を取得できません: ${res.error.message}`,
        });
        return;
      }
      if (t.kind === 'issue') {
        const view = parseIssueView(parseJson(res.stdout));
        if (view) linkedIssues.set(key, { repo, number, ...view });
        else
          errors.push({
            repo,
            message: `紐づけた Issue #${number} の形式を解釈できませんでした。`,
          });
        return;
      }
      const view = parsePrView(parseJson(res.stdout), repo);
      if (view) linkedPrs.set(key, view);
      else errors.push({ repo, message: `紐づけた PR #${number} の形式を解釈できませんでした。` });
    }),
  );
  return dedupeErrors(errors);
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
      fetchFailed: false,
      linkedIssues: new Map(),
      linkedPrs: new Map(),
      lookupOverflow: 0,
    };
  }

  const issues = results.flatMap((r) => r.issues ?? []);
  const prs = results.flatMap((r) => r.prs);
  const errors = results.flatMap((r) => r.errors);
  const fetchedRepos = new Set(results.filter((r) => r.issues !== null).map((r) => r.repo));
  const prRepos = new Set(results.filter((r) => r.prsOk).map((r) => r.repo));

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
  const lookupErrors = await lookupLinked(plan.targets, linkedIssues, linkedPrs);

  return {
    issues,
    prs,
    errors: [...errors, ...lookupErrors],
    fatal: null,
    prListFailed: results.some((r) => !r.prsOk),
    fetchFailed: results.some((r) => r.failed) || lookupErrors.length > 0,
    linkedIssues,
    linkedPrs,
    lookupOverflow: plan.overflow,
  };
}
