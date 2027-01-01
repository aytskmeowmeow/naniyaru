import { isBlocked } from './dependency';
import { issueKey, parseGithubRef, REPO_NAME_RE } from './parse';
import { decideStage } from './stage';
import type {
  Card,
  ComputedIssue,
  IssueKey,
  IssueRef,
  LinkedIssueView,
  LinkedPrView,
  Stage,
  TaskDependency,
  TaskUrlRecord,
  TaskView,
} from './types';
import { STAGES } from './types';

/** 個別取得（gh issue view / gh pr view）を 1 回の取得で行う上限（Issue と PR の合計） */
export const LOOKUP_LIMIT = 30;

export type { TaskUrlRecord } from './types';

/** DB に保存されている未完了タスク 1 件 */
export interface TaskRecord {
  id: number;
  title: string;
  /** 保存済みステージ（手動で選んだ値、または自動上書きされた値） */
  stage: Stage;
  /** 前回の計算ステージ。計算ステージなしは null */
  lastComputedStage: Stage | null;
  memo: string;
  issue: IssueRef | null;
  pr: IssueRef | null;
  /** 関連リンク（追加順） */
  urls: TaskUrlRecord[];
}

/** 計算ステージ。null は「計算ステージなし」、'unknown' は「状態が分からない」 */
export type ComputedStage = Stage | null | 'unknown';

/** 計算結果の取り出し。null（計算ステージなし）と未登録（unknown）を区別する */
export function stageOf(computed: ReadonlyMap<number, ComputedStage>, id: number): ComputedStage {
  const v = computed.get(id);
  return v === undefined ? 'unknown' : v;
}

export function isStage(v: unknown): v is Stage {
  return STAGES.some((s) => s === v);
}

/**
 * コードのステージ一覧と DB の stages の突き合わせ。集合として比べ、同じなら null。
 * ずれていれば、エラーダイアログに出す文を返す（値はコードの並び・名前順）
 */
export function stageMismatchMessage(
  codeStages: readonly string[],
  dbStages: readonly string[],
): string | null {
  const missingInDb = codeStages.filter((s) => !dbStages.includes(s));
  const missingInCode = dbStages.filter((s) => !codeStages.includes(s)).sort();
  if (missingInDb.length === 0 && missingInCode.length === 0) return null;
  const lines = ['DB のステージ一覧がアプリと一致しません'];
  if (missingInDb.length > 0) lines.push(`DB に無い: ${missingInDb.join(', ')}`);
  if (missingInCode.length > 0) lines.push(`アプリに無い: ${missingInCode.join(', ')}`);
  return lines.join('\n');
}

export function taskKey(id: number): IssueKey {
  return `task:${id}`;
}

export type ValidatedLink = { ok: true; ref: IssueRef } | { ok: false; reason: string };

/**
 * 紐付け入力の検証。形式 → リポジトリ名 → プロジェクトのリポジトリ（repos）に含まれるか、の順に見る。
 * Issue / PR が実在するかは確認しない。
 */
export function validateLinkInput(
  text: string,
  kind: 'issue' | 'pr',
  repos: readonly string[],
): ValidatedLink {
  const ref = parseGithubRef(text, kind);
  if (!ref) {
    return {
      ok: false,
      reason:
        kind === 'issue'
          ? 'owner/repo#123 または Issue の URL（/issues/123）で入力してください'
          : 'owner/repo#123 または PR の URL（/pull/123）で入力してください',
    };
  }
  if (!REPO_NAME_RE.test(ref.repo)) {
    return { ok: false, reason: `リポジトリ名 ${ref.repo} の形式が正しくありません` };
  }
  // GitHub のリポジトリ名は大文字小文字を区別しない。保存はプロジェクト側の表記に揃える
  const lower = ref.repo.toLowerCase();
  const matched = repos.find((r) => r.toLowerCase() === lower);
  if (matched === undefined) {
    return { ok: false, reason: `${ref.repo} はこのプロジェクトのリポジトリにありません` };
  }
  return { ok: true, ref: { ...ref, repo: matched } };
}

export interface TaskStageInput {
  issue: IssueRef | null;
  pr: IssueRef | null;
  /** 紐づけ Issue の状態。取得できていなければ null */
  linkedIssue: LinkedIssueView | null;
  /** 紐づけ PR の状態。取得できていなければ null */
  linkedPr: LinkedPrView | null;
  /** 紐づけ Issue がボード上（open 一覧にある）ときのカード */
  issueCard: Pick<ComputedIssue, 'labels' | 'assignees' | 'prs'> | null;
  /** その回にどれかのリポジトリで PR 一覧の取得に失敗した */
  prListFailed: boolean;
  inProgressLabel: string;
}

/**
 * 紐づけ Issue / PR から計算するステージ。
 * 状態が分からなければ 'unknown'。紐づけ Issue が open なら PR と作業中ラベルから決める。
 * Issue なし、または Issue が closed なら、紐づけ PR が open で「マージ待ち」、merged で「リリース待ち」、
 * それ以外は null。
 */
export function computeTaskStage(input: TaskStageInput): ComputedStage {
  const { issue, pr, linkedIssue, linkedPr, issueCard } = input;
  if (issue && input.prListFailed) return 'unknown';
  if (issue && !linkedIssue) return 'unknown';
  if (pr && !linkedPr) return 'unknown';
  const prOpen = linkedPr?.state === 'OPEN';

  if (issue && linkedIssue?.state === 'OPEN') {
    // open なのにボード上にない（open 一覧に入らなかった）Issue は、ラベルや PR が分からない
    if (!issueCard) return 'unknown';
    const prKeys = new Set<IssueKey>(issueCard.prs.map((p) => issueKey(p.repo, p.number)));
    if (linkedPr && prOpen) prKeys.add(issueKey(linkedPr.repo, linkedPr.number));
    return decideStage({
      prCount: prKeys.size,
      hasInProgressLabel: issueCard.labels.includes(input.inProgressLabel),
    });
  }
  // Issue なし、または紐づけ Issue が closed
  if (prOpen) return 'mergeWait';
  return linkedPr?.state === 'MERGED' ? 'releaseWait' : null;
}

export interface ReconcileResult {
  stage: Stage;
  lastComputedStage: Stage | null;
  /** DB を更新する必要がある */
  changed: boolean;
}

/**
 * 「バックログ」は何を作るかが決まっていない状態で、GitHub からは決まったかどうかが分からないので、
 * 計算ステージが「着手前」の間は列を動かさず、矛盾にもしない
 */
function staysInBacklog(stage: Stage, computed: ComputedStage): boolean {
  return stage === 'backlog' && computed === 'ready';
}

/** インポートするタスクの列。「作業中」「マージ待ち」などはその列、「着手前」か計算できないときはバックログ */
export function importInitialStage(computed: ComputedStage): Stage {
  if (computed === null || computed === 'unknown' || computed === 'ready') return 'backlog';
  return computed;
}

/**
 * ポーリングで計算ステージが前回と変わったときだけ、保存済みステージを上書きする。
 * 'unknown' のときは何もしない。計算ステージなし（null）に変わったときと、
 * 「バックログ」のタスクが「着手前」に変わったときは last だけ更新する。
 */
export function reconcileStage(
  task: Pick<TaskRecord, 'stage' | 'lastComputedStage'>,
  computed: ComputedStage,
): ReconcileResult {
  const unchanged: ReconcileResult = {
    stage: task.stage,
    lastComputedStage: task.lastComputedStage,
    changed: false,
  };
  if (computed === 'unknown') return unchanged;
  if (computed === task.lastComputedStage) return unchanged;
  const stage = staysInBacklog(task.stage, computed) ? task.stage : (computed ?? task.stage);
  return {
    stage,
    lastComputedStage: computed,
    changed: true,
  };
}

/** 計算ステージがあり、保存済みステージと違う（「バックログ」と計算「着手前」の組は除く） */
export function isConflict(stage: Stage, computed: ComputedStage): boolean {
  if (computed === null || computed === 'unknown') return false;
  return computed !== stage && !staysInBacklog(stage, computed);
}

/** 紐づけ Issue が closed、または紐づけ PR が merged / closed */
export function isCompletable(
  issue: Pick<LinkedIssueView, 'state'> | null,
  pr: Pick<LinkedPrView, 'state'> | null,
): boolean {
  return issue?.state === 'CLOSED' || (pr !== null && pr.state !== 'OPEN');
}

/**
 * カードに出す完了の案内。「リリース待ち」の列では、完了にできる状態かを問わずリリース後の完了を促す
 * （stage はカードのある列。計算ステージではない）
 */
export function completionNotice(stage: Stage, completable: boolean): string | null {
  if (stage === 'releaseWait') return 'リリースしたら完了にしてください';
  return completable ? '完了にできます' : null;
}

export interface LookupTask {
  id: number;
  issue: IssueRef | null;
  pr: IssueRef | null;
}

export interface LookupTarget {
  kind: 'issue' | 'pr';
  ref: IssueRef;
}

export interface LookupPlan {
  targets: LookupTarget[];
  /** 上限を超えて取得しなかった件数 */
  overflow: number;
}

export interface LookupKnown {
  /** open 一覧にある Issue / PR */
  openIssues: ReadonlySet<IssueKey>;
  openPrs: ReadonlySet<IssueKey>;
  /** Issue 一覧 / PR 一覧の取得に成功したリポジトリ */
  issueRepos: ReadonlySet<string>;
  prRepos: ReadonlySet<string>;
}

/**
 * open 一覧に無い紐づけ Issue / PR のうち、個別に取得するものを決める。
 * タスク id の昇順（同じタスクは Issue → PR の順）に先頭から limit 件まで。
 */
export function planLookups(
  tasks: readonly LookupTask[],
  known: LookupKnown,
  limit: number,
): LookupPlan {
  const candidates: LookupTarget[] = [];
  for (const t of [...tasks].sort((a, b) => a.id - b.id)) {
    if (
      t.issue &&
      known.issueRepos.has(t.issue.repo) &&
      !known.openIssues.has(issueKey(t.issue.repo, t.issue.number))
    ) {
      candidates.push({ kind: 'issue', ref: t.issue });
    }
    if (
      t.pr &&
      known.prRepos.has(t.pr.repo) &&
      !known.openPrs.has(issueKey(t.pr.repo, t.pr.number))
    ) {
      candidates.push({ kind: 'pr', ref: t.pr });
    }
  }
  return {
    targets: candidates.slice(0, limit),
    overflow: Math.max(0, candidates.length - limit),
  };
}

/** マージ可能（CI 通過・承認済み・コンフリクトなし）な open の PR があるか。紐づけ PR も含める */
export function isCardMergeable(card: Pick<Card, 'prs' | 'task'>): boolean {
  const linked = card.task.pr;
  return card.prs.some((p) => p.ready) || (linked?.state === 'OPEN' && linked.ready);
}

export interface BuildBoardInput {
  /** computeIssues の結果（open の Issue ごとの情報。タスクのカードに載せる） */
  issues: ComputedIssue[];
  /** 未完了のタスク */
  tasks: TaskRecord[];
  linkedIssues: ReadonlyMap<IssueKey, LinkedIssueView>;
  linkedPrs: ReadonlyMap<IssueKey, LinkedPrView>;
  /** タスク id ごとの計算ステージ。無ければ 'unknown' 扱い */
  computed: ReadonlyMap<number, ComputedStage>;
  /** タスクの id ごとの相手。省いたときと、無いタスクは相手なし */
  dependencies?: ReadonlyMap<number, readonly TaskDependency[]>;
}

function stageOrder(s: Stage): number {
  return STAGES.indexOf(s);
}

/**
 * タスクのカードだけを並べたボードを作る。タスクになっていない Issue はカードにしない。
 * Issue を紐づけたタスクのカードには、その Issue の情報（ラベル・担当者・PR など）を載せる。
 */
export function buildBoard(input: BuildBoardInput): Card[] {
  const issueByKey = new Map<IssueKey, ComputedIssue>();
  for (const i of input.issues) issueByKey.set(i.key, i);

  const cards: Card[] = [];

  for (const task of input.tasks) {
    const issueK = task.issue ? issueKey(task.issue.repo, task.issue.number) : null;
    const prK = task.pr ? issueKey(task.pr.repo, task.pr.number) : null;
    const issueCard = issueK ? (issueByKey.get(issueK) ?? null) : null;
    const linkedIssue = issueK ? (input.linkedIssues.get(issueK) ?? null) : null;
    const linkedPr = prK ? (input.linkedPrs.get(prK) ?? null) : null;
    const computed = stageOf(input.computed, task.id);
    const dependencies = [...(input.dependencies?.get(task.id) ?? [])];

    const view: TaskView = {
      id: task.id,
      dependencies,
      memo: task.memo,
      urls: task.urls,
      issueRef: task.issue,
      issue: linkedIssue,
      prRef: task.pr,
      pr: linkedPr,
      unknown: computed === 'unknown',
      computedStage: computed === 'unknown' ? null : computed,
      conflict: isConflict(task.stage, computed),
      completable: isCompletable(linkedIssue, linkedPr),
    };

    cards.push({
      key: taskKey(task.id),
      aliasKeys: issueCard ? [issueCard.key] : [],
      task: view,
      repo: task.issue?.repo ?? null,
      number: task.issue?.number ?? null,
      title: task.title,
      url: task.issue
        ? (issueCard?.url ??
          linkedIssue?.url ??
          `https://github.com/${task.issue.repo}/issues/${task.issue.number}`)
        : null,
      stage: task.stage,
      // input.tasks は未完了のタスクだけ
      blocked: isBlocked(dependencies, null),
      labels: issueCard?.labels ?? [],
      assignees: issueCard?.assignees ?? [],
      // 紐づけ PR が closing PR にも入っているときは、紐づけ PR の欄にだけ出す
      prs: (issueCard?.prs ?? []).filter((p) => issueKey(p.repo, p.number) !== prK),
      goal: issueCard?.goal ?? null,
    });
  }

  cards.sort(
    (a, b) =>
      stageOrder(a.stage) - stageOrder(b.stage) ||
      Number(isCardMergeable(b)) - Number(isCardMergeable(a)) ||
      Number(a.repo === null) - Number(b.repo === null) ||
      (a.repo ?? '').localeCompare(b.repo ?? '') ||
      (a.number ?? 0) - (b.number ?? 0) ||
      a.task.id - b.task.id,
  );
  return cards;
}
