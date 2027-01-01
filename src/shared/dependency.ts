import type { TaskDependency } from './types';

/** 依存関係の 1 行。taskId のタスクが dependsOnId のタスクを待つ */
export interface DependencyEdge {
  taskId: number;
  dependsOnId: number;
}

/** 相手 1 件がまだ待ちの対象か。相手が「リリース待ち」か完了なら待たない */
export function isPendingDependency(dependency: Pick<TaskDependency, 'stage' | 'doneAt'>): boolean {
  return dependency.doneAt === null && dependency.stage !== 'releaseWait';
}

/** タスクがブロック中か。完了済みのタスク自身は、相手が残っていてもブロック中としない */
export function isBlocked(
  dependencies: readonly Pick<TaskDependency, 'stage' | 'doneAt'>[],
  doneAt: string | null,
): boolean {
  return doneAt === null && dependencies.some(isPendingDependency);
}

/** taskId が dependsOnId を待つ関係を足すと循環になるか（相手から辿って待つ側に着くか） */
export function createsCycle(
  edges: readonly DependencyEdge[],
  taskId: number,
  dependsOnId: number,
): boolean {
  const next = new Map<number, number[]>();
  for (const e of edges) {
    const list = next.get(e.taskId) ?? [];
    list.push(e.dependsOnId);
    next.set(e.taskId, list);
  }
  const seen = new Set<number>();
  const stack = [dependsOnId];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  return false;
}

export interface DependencyChoices {
  open: TaskDependency[];
  done: TaskDependency[];
}

/**
 * 依存関係の追加欄の選択肢。自分自身と登録済みの相手を除き、未完了と完了済みに分けて id 順にする。
 * 循環になる相手は除かない（追加したときに理由を出して拒否する）
 */
export function dependencyChoices(
  tasks: readonly TaskDependency[],
  taskId: number,
  registered: readonly Pick<TaskDependency, 'id'>[],
): DependencyChoices {
  const excluded = new Set<number>([taskId, ...registered.map((d) => d.id)]);
  const candidates = tasks.filter((t) => !excluded.has(t.id)).sort((a, b) => a.id - b.id);
  return {
    open: candidates.filter((t) => t.doneAt === null),
    done: candidates.filter((t) => t.doneAt !== null),
  };
}
