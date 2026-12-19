import { issueKey, parseGithubRef, REPO_NAME_RE } from './parse';
import { decideStage } from './stage';
import type {
  BlockerView,
  Card,
  IssueKey,
  IssueRef,
  LinkedIssueView,
  LinkedPrView,
  Stage,
  TaskView,
} from './types';
import { STAGES } from './types';

/** 個別取得（gh issue view / gh pr view）を 1 回の取得で行う上限（Issue と PR の合計） */
export const LOOKUP_LIMIT = 30;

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

/** Issue のメモをタスクのメモへ合わせる。タスク側が空なら Issue のメモ、両方あれば空行を挟んで後ろに足す */
export function mergeMemo(taskMemo: string, issueMemo: string): string {
  if (issueMemo.trim() === '') return taskMemo;
  if (taskMemo.trim() === '') return issueMemo;
  return `${taskMemo}\n\n${issueMemo}`;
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
  issueCard: Pick<Card, 'openBlockers' | 'labels' | 'assignees' | 'prs'> | null;
  /** その回にどれかのリポジトリで PR 一覧の取得に失敗した */
  prListFailed: boolean;
  inProgressLabel: string;
}

/**
 * 紐づけ Issue / PR から計算するステージ。
 * 状態が分からなければ 'unknown'、Issue も open の PR もなければ null。
 */
export function computeTaskStage(input: TaskStageInput): ComputedStage {
  const { issue, pr, linkedIssue, linkedPr, issueCard } = input;
  if (issue && input.prListFailed) return 'unknown';
  if (issue && !linkedIssue) return 'unknown';
  if (pr && !linkedPr) return 'unknown';
  const prOpen = linkedPr?.state === 'OPEN';

  if (issue && linkedIssue?.state === 'OPEN') {
    // open なのにボード上にない（open 一覧に入らなかった）Issue は、ブロッカーが分からない
    if (!issueCard) return 'unknown';
    const prKeys = new Set<IssueKey>(issueCard.prs.map((p) => issueKey(p.repo, p.number)));
    if (linkedPr && prOpen) prKeys.add(issueKey(linkedPr.repo, linkedPr.number));
    return decideStage({
      openBlockerCount: issueCard.openBlockers.length,
      prCount: prKeys.size,
      hasInProgressLabel: issueCard.labels.includes(input.inProgressLabel),
      assigneeCount: issueCard.assignees.length,
    });
  }
  // Issue なし、または紐づけ Issue が closed
  return prOpen ? 'mergeWait' : null;
}

export interface ReconcileResult {
  stage: Stage;
  lastComputedStage: Stage | null;
  /** DB を更新する必要がある */
  changed: boolean;
}

/**
 * ポーリングで計算ステージが前回と変わったときだけ、保存済みステージを上書きする。
 * 'unknown' のときは何もしない。計算ステージなし（null）に変わったときは last だけ更新する。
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
  const stage = computed ?? task.stage;
  return {
    stage,
    lastComputedStage: computed,
    changed: true,
  };
}

/** 計算ステージが 5 値のどれかで、保存済みステージと違う */
export function isConflict(stage: Stage, computed: ComputedStage): boolean {
  return computed !== null && computed !== 'unknown' && computed !== stage;
}

/** 紐づけ Issue が closed、または紐づけ PR が merged / closed */
export function isCompletable(
  issue: Pick<LinkedIssueView, 'state'> | null,
  pr: Pick<LinkedPrView, 'state'> | null,
): boolean {
  return issue?.state === 'CLOSED' || (pr !== null && pr.state !== 'OPEN');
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
  const linked = card.task?.pr;
  return card.prs.some((p) => p.ready) || (linked?.state === 'OPEN' && linked.ready);
}

export interface BuildBoardInput {
  /** computeCards の結果（Issue カード） */
  issueCards: Card[];
  /** 未完了のタスク */
  tasks: TaskRecord[];
  linkedIssues: ReadonlyMap<IssueKey, LinkedIssueView>;
  linkedPrs: ReadonlyMap<IssueKey, LinkedPrView>;
  /** タスク id ごとの計算ステージ。無ければ 'unknown' 扱い */
  computed: ReadonlyMap<number, ComputedStage>;
}

function stageOrder(s: Stage): number {
  return STAGES.indexOf(s);
}

/**
 * Issue カードとタスクを 1 つのボードにまとめる。
 * Issue を紐づけたタスクはその Issue のカードを置き換え、Issue 側の情報を引き継ぐ。
 */
export function buildBoard(input: BuildBoardInput): Card[] {
  const cardByKey = new Map<IssueKey, Card>();
  for (const c of input.issueCards) cardByKey.set(c.key, c);

  const integratedStage = new Map<IssueKey, Stage>();
  const taskCards: Card[] = [];
  const replaced = new Set<IssueKey>();

  for (const task of input.tasks) {
    const issueK = task.issue ? issueKey(task.issue.repo, task.issue.number) : null;
    const prK = task.pr ? issueKey(task.pr.repo, task.pr.number) : null;
    const candidate = issueK ? cardByKey.get(issueK) : undefined;
    const issueCard = candidate && !replaced.has(candidate.key) ? candidate : null;
    const linkedIssue = issueK ? (input.linkedIssues.get(issueK) ?? null) : null;
    const linkedPr = prK ? (input.linkedPrs.get(prK) ?? null) : null;
    const computed = stageOf(input.computed, task.id);

    if (issueCard) {
      replaced.add(issueCard.key);
      integratedStage.set(issueCard.key, task.stage);
    }

    const view: TaskView = {
      id: task.id,
      memo: task.memo,
      issueRef: task.issue,
      issue: linkedIssue,
      prRef: task.pr,
      pr: linkedPr,
      unknown: computed === 'unknown',
      computedStage: computed === 'unknown' ? null : computed,
      conflict: isConflict(task.stage, computed),
      completable: isCompletable(linkedIssue, linkedPr),
    };

    taskCards.push({
      key: taskKey(task.id),
      kind: 'task',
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
      labels: issueCard?.labels ?? [],
      assignees: issueCard?.assignees ?? [],
      openBlockers: issueCard?.openBlockers ?? [],
      blocking: issueCard?.blocking ?? [],
      // 紐づけ PR が closing PR にも入っているときは、紐づけ PR の欄にだけ出す
      prs: (issueCard?.prs ?? []).filter((p) => issueKey(p.repo, p.number) !== prK),
      goal: issueCard?.goal ?? null,
      inCycle: issueCard?.inCycle ?? false,
      depSource: issueCard?.depSource ?? 'github',
    });
  }

  // 統合した Issue をブロッカー / 待たせているタスクとして出すときの現在位置は、タスクのステージにする
  const relocate = (c: Card): Card => {
    if (integratedStage.size === 0) return c;
    const fix = (b: BlockerView): BlockerView => {
      const s = integratedStage.get(b.key);
      return s ? { ...b, place: s } : b;
    };
    return { ...c, openBlockers: c.openBlockers.map(fix), blocking: c.blocking.map(fix) };
  };

  const cards = [...input.issueCards.filter((c) => !replaced.has(c.key)), ...taskCards].map(
    relocate,
  );
  cards.sort(
    (a, b) =>
      stageOrder(a.stage) - stageOrder(b.stage) ||
      Number(isCardMergeable(b)) - Number(isCardMergeable(a)) ||
      Number(a.repo === null) - Number(b.repo === null) ||
      (a.repo ?? '').localeCompare(b.repo ?? '') ||
      (a.number ?? 0) - (b.number ?? 0) ||
      (a.task?.id ?? 0) - (b.task?.id ?? 0),
  );
  return cards;
}
