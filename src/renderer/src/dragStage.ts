import type { Stage } from '../../shared/types';
import { STAGES } from '../../shared/types';

/** このウィンドウを区別する識別子。別のウィンドウから来たドラッグを見分けるために MIME 型へ含める */
export const WINDOW_DRAG_ID: string = crypto.randomUUID();

/** ドラッグ中のカードを dataTransfer に載せる MIME 型。ウィンドウごとの識別子を含む。入力欄・アプリの外はこの型を受け付けない */
export function dragMime(windowId: string): string {
  return `application/x-naniyaru-task-${windowId.toLowerCase()}`;
}

/** dataTransfer の types に、このウィンドウで始めたドラッグの MIME 型が含まれるか（D7） */
export function isOwnDrag(types: readonly string[], windowId: string): boolean {
  return types.includes(dragMime(windowId));
}

/** 列の要素に付ける、ステージを示す属性の名前 */
export const STAGE_ATTR = 'data-stage';

/** 属性の値をステージにする。ステージでなければ null */
export function stageFromAttr(value: string | null): Stage | null {
  return STAGES.find((s) => s === value) ?? null;
}

/** 掴んでいるタスクの id と、掴んだ時点の列のステージ */
export interface DragState {
  taskId: number;
  fromStage: Stage;
}

/**
 * 列 `column` に落としたときに保存するステージ。落とせない（掴んでいない・元の列）ときは null。
 * dragover の判定・列の強調・drop の保存で同じ関数を使う
 */
export function dropStage(drag: DragState | null, column: Stage): Stage | null {
  if (drag === null) return null;
  if (drag.fromStage === column) return null;
  return column;
}

/**
 * drop を受けた列 `column` に保存するステージ。離した位置にある列 `pointStage` が
 * drop を受けた列と違う（直前に通った列で drop が発火した）ときは null
 */
export function dropStageAtPoint(
  drag: DragState | null,
  column: Stage,
  pointStage: Stage | null,
): Stage | null {
  if (pointStage !== column) return null;
  return dropStage(drag, column);
}
