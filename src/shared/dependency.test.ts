import { describe, expect, it } from 'vitest';
import {
  createsCycle,
  dependencyChoices,
  isBlocked,
  isPendingDependency,
  type DependencyEdge,
} from './dependency';
import type { Stage, TaskDependency } from './types';

const DONE_AT = '2026-01-01T00:00:00.000Z';

function dep(id: number, stage: Stage = 'ready', doneAt: string | null = null): TaskDependency {
  return { id, title: `t${id}`, stage, doneAt };
}

// ADR-0074
describe('isPendingDependency', () => {
  it('リリース待ちより前の未完了の相手は待ちの対象', () => {
    for (const stage of ['backlog', 'ready', 'inProgress', 'mergeWait'] as const) {
      expect(isPendingDependency(dep(1, stage))).toBe(true);
    }
  });

  it('リリース待ちか完了した相手は対象にしない', () => {
    expect(isPendingDependency(dep(1, 'releaseWait'))).toBe(false);
    expect(isPendingDependency(dep(1, 'ready', DONE_AT))).toBe(false);
  });
});

// ADR-0074
describe('isBlocked', () => {
  it('待ちの相手が 1 件でもあればブロック中', () => {
    expect(isBlocked([dep(1, 'releaseWait'), dep(2, 'inProgress')], null)).toBe(true);
  });

  it('相手が無い、または全部外れていればブロック中でない', () => {
    expect(isBlocked([], null)).toBe(false);
    expect(isBlocked([dep(1, 'releaseWait'), dep(2, 'ready', DONE_AT)], null)).toBe(false);
  });

  it('完了済みのタスク自身はブロック中でない', () => {
    expect(isBlocked([dep(1)], DONE_AT)).toBe(false);
  });
});

// ADR-0075
describe('createsCycle', () => {
  const edges: DependencyEdge[] = [
    { taskId: 1, dependsOnId: 2 },
    { taskId: 2, dependsOnId: 3 },
  ];

  it('直接と何段先の循環を検出する', () => {
    expect(createsCycle(edges, 2, 1)).toBe(true);
    expect(createsCycle(edges, 3, 1)).toBe(true);
    expect(createsCycle([], 1, 1)).toBe(true);
  });

  it('循環にならなければ false', () => {
    expect(createsCycle(edges, 1, 3)).toBe(false);
    expect(createsCycle(edges, 4, 1)).toBe(false);
  });
});

// ADR-0077
describe('dependencyChoices', () => {
  it('自分自身と登録済みを除き、未完了と完了済みに分けて id 順にする', () => {
    const tasks = [dep(5), dep(4, 'ready', DONE_AT), dep(3), dep(2), dep(1)];
    const choices = dependencyChoices(tasks, 1, [dep(2)]);
    expect(choices.open.map((t) => t.id)).toEqual([3, 5]);
    expect(choices.done.map((t) => t.id)).toEqual([4]);
  });
});
