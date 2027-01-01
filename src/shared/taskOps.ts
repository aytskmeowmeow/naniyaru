import type { Card, IssueKey, RepoError, Stage } from './types';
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

/** 着手できるカード（「着手前」にあってブロック中でない）の key */
export function readyKeys(
  cards: readonly Pick<Card, 'key' | 'stage' | 'blocked'>[],
): Set<IssueKey> {
  return new Set(cards.filter((c) => c.stage === 'ready' && !c.blocked).map((c) => c.key));
}

/** 通知を抑止する（前回の「着手前」集合へ足す）操作 */
export type ReadyNoticeOp =
  | { kind: 'create'; id: number }
  | { kind: 'setStage'; id: number; stage: Stage }
  | { kind: 'import'; ids: number[] };

/** 自分の操作で「着手前」に入りうるカードの key のうち、通知しないものを返す（作成 / 手動で着手前へ / インポート） */
export function readyKeysToSuppress(op: ReadyNoticeOp): IssueKey[] {
  switch (op.kind) {
    case 'create':
      return [taskKey(op.id)];
    case 'setStage':
      return op.stage === 'ready' ? [taskKey(op.id)] : [];
    case 'import':
      return op.ids.map(taskKey);
  }
}

/**
 * Issue の紐づけで通知を抑止しているカードの key のうち、取得が終わった後も抑止を続けるもの（ADR-0045）。
 * 計算ステージがまだ決まっていない（task.unknown が真の）カードだけを残す。
 * 決まった回は、同じ回の reconcile でステージが動き済みなので外す。カードが無い（完了した）key も外す
 */
export function remainingLinkSuppressed(
  pending: ReadonlySet<IssueKey>,
  cards: readonly Pick<Card, 'key' | 'task'>[],
): Set<IssueKey> {
  const unknownKeys = new Set(cards.filter((c) => c.task.unknown).map((c) => c.key));
  return new Set([...pending].filter((key) => unknownKeys.has(key)));
}
