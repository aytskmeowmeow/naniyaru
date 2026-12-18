import { issueKey } from './parse';
import type { Card, IssueKey, IssueRef, RepoError, Stage } from './types';
import { taskKey, type ComputedStage, type TaskRecord } from './task';

export const MAX_TITLE_LENGTH = 200;

/** タスク id として正しいか（正の安全な整数） */
export function isTaskId(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

/** trim 後 1〜200 文字のタイトルを返す。不正なら null */
export function parseTitle(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const title = v.trim();
  if (title === '' || title.length > MAX_TITLE_LENGTH) return null;
  return title;
}

export interface BoardErrorInput {
  /** 致命的な gh エラー・設定の読み込み失敗。あればこれだけを返す */
  statusError: RepoError | null;
  /** 最後に成功した取得結果のエラー（取得結果が無ければ空） */
  fetchErrors: readonly RepoError[];
  /** 保存済みステージが GitHub の状況と食い違っているタスクの件数 */
  conflictCount: number;
  /** 個別取得が上限を超えて取得しなかった件数 */
  lookupOverflow: number;
}

/** エラー欄に出す内容。致命的エラーの回は、そのメッセージだけにする */
export function buildBoardErrors(input: BoardErrorInput): RepoError[] {
  if (input.statusError) return [input.statusError];
  const errors: RepoError[] = [...input.fetchErrors];
  if (input.conflictCount > 0) {
    errors.push({
      repo: null,
      message: `ステージが GitHub の状況と食い違っているタスクが ${input.conflictCount} 件あります。`,
    });
  }
  if (input.lookupOverflow > 0) {
    errors.push({
      repo: null,
      message: `紐づけた Issue / PR の個別取得が上限を超えたため、${input.lookupOverflow} 件の状態を取得していません。`,
    });
  }
  return errors;
}

/**
 * メニューバーを「着手 !」にするか。エラーがあり、GitHub 由来のカードが 1 枚もないとき true。
 * タスクカードは DB から常に出るので数えない（Issue を統合したタスクカードは数える）
 */
export function shouldShowTrayAlert(
  errorCount: number,
  cards: readonly Pick<Card, 'kind' | 'aliasKeys'>[],
): boolean {
  const githubCards = cards.filter((c) => c.kind === 'issue' || c.aliasKeys.length > 0);
  return errorCount > 0 && githubCards.length === 0;
}

/**
 * ボードの組み立てに使う計算ステージ。
 * 致命的エラーの回は、紐づけのあるタスクだけ 'unknown'、紐づけの無いタスクは null（計算ステージなし）。
 * それ以外の回は通常の計算結果をそのまま使う
 */
export function selectBoardComputed(
  fatalRound: boolean,
  records: readonly Pick<TaskRecord, 'id' | 'issue' | 'pr'>[],
  computed: ReadonlyMap<number, ComputedStage>,
): ReadonlyMap<number, ComputedStage> {
  if (!fatalRound) return computed;
  const next = new Map<number, ComputedStage>();
  for (const t of records) {
    next.set(t.id, t.issue || t.pr ? 'unknown' : null);
  }
  return next;
}

/** 通知を抑止する（前回の「着手可能」集合へ足す）操作 */
export type ReadyNoticeOp =
  | { kind: 'create'; id: number }
  | { kind: 'setStage'; id: number; stage: Stage }
  | { kind: 'unlinkIssue'; issue: IssueRef | null }
  | { kind: 'complete'; issue: IssueRef | null };

/**
 * 自分の操作で「着手可能」になりうるカードの key のうち、通知しないものを返す。
 * 作成 / 手動で着手可能へ: タスクの key。Issue を外す / 完了: その Issue の key（Issue のカードが戻るため）
 */
export function readyKeysToSuppress(op: ReadyNoticeOp): IssueKey[] {
  switch (op.kind) {
    case 'create':
      return [taskKey(op.id)];
    case 'setStage':
      return op.stage === 'ready' ? [taskKey(op.id)] : [];
    case 'unlinkIssue':
    case 'complete':
      return op.issue ? [issueKey(op.issue.repo, op.issue.number)] : [];
  }
}
