// 受け入れテスト: ブロック中の判定と、「着手 N」・通知の対象（docs/task-block/acceptance.md の AC-7・AC-9〜AC-11）
import { describe, expect, it } from 'vitest';
import { sumReady } from '../../../src/shared/project';
import { newlyReady } from '../../../src/shared/stage';
import { buildBoard, type ComputedStage, type TaskRecord } from '../../../src/shared/task';
import { readyKeys } from '../../../src/shared/taskOps';
import type { Card, LinkedPrView, Stage, TaskDependency } from '../../../src/shared/types';
import { STAGES } from '../../../src/shared/types';

const REPO = 'acme/app';
const DONE_AT = '2027-01-01T00:00:00.000Z';

function task(id: number, stage: Stage, over: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    title: `task ${id}`,
    stage,
    lastComputedStage: null,
    memo: '',
    issue: null,
    pr: null,
    urls: [],
    ...over,
  };
}

function dep(id: number, stage: Stage, doneAt: string | null = null): TaskDependency {
  return { id, title: `task ${id}`, stage, doneAt };
}

interface BoardOptions {
  dependencies?: ReadonlyMap<number, readonly TaskDependency[]>;
  computed?: ReadonlyMap<number, ComputedStage>;
  linkedPrs?: ReadonlyMap<string, LinkedPrView>;
}

function board(tasks: TaskRecord[], opts: BoardOptions = {}): Card[] {
  return buildBoard({
    issues: [],
    tasks,
    linkedIssues: new Map(),
    linkedPrs: opts.linkedPrs ?? new Map(),
    computed: opts.computed ?? new Map(tasks.map((t): [number, ComputedStage] => [t.id, null])),
    ...(opts.dependencies ? { dependencies: opts.dependencies } : {}),
  });
}

describe('ブロック中の判定（受け入れ）', () => {
  // ADR-0074
  it('AC-7: 「リリース待ち」でも完了でもない相手が 1 件でもあればブロック中', () => {
    const cases: [string, TaskDependency[], boolean][] = [
      ['(a) 相手なし', [], false],
      ['(b) backlog', [dep(2, 'backlog')], true],
      ['(c) ready', [dep(2, 'ready')], true],
      ['(d) inProgress', [dep(2, 'inProgress')], true],
      ['(e) mergeWait', [dep(2, 'mergeWait')], true],
      ['(f) releaseWait', [dep(2, 'releaseWait')], false],
      ['(g) 完了済み', [dep(2, 'inProgress', DONE_AT)], false],
      ['(h) releaseWait と ready', [dep(2, 'releaseWait'), dep(3, 'ready')], true],
      ['(i) releaseWait と完了済み', [dep(2, 'releaseWait'), dep(3, 'ready', DONE_AT)], false],
    ];
    for (const own of STAGES) {
      for (const [name, deps, blocked] of cases) {
        const [card] = board([task(1, own)], { dependencies: new Map([[1, deps]]) });
        expect(card?.blocked, `${name} / ${own}`).toBe(blocked);
        expect(card?.task.dependencies, `${name} / ${own}`).toEqual(deps);
      }
      const [plain] = board([task(1, own)]);
      expect(plain?.blocked).toBe(false);
      expect(plain?.task.dependencies).toEqual([]);
    }
  });

  // ADR-0074, ADR-0076
  it('AC-9: ブロックの有無で、並び順・ステージ・計算ステージ・矛盾は変わらない', () => {
    const mergeablePr: LinkedPrView = {
      repo: REPO,
      number: 9,
      title: 'pr 9',
      url: `https://github.com/${REPO}/pull/9`,
      ci: 'SUCCESS',
      review: 'APPROVED',
      mergeable: 'MERGEABLE',
      ready: true,
      state: 'OPEN',
    };
    const tasks = [
      task(1, 'mergeWait'),
      task(2, 'mergeWait', { pr: { repo: REPO, number: 9 } }),
      task(3, 'inProgress', { pr: { repo: REPO, number: 10 } }),
    ];
    const opts: BoardOptions = {
      computed: new Map<number, ComputedStage>([
        [1, null],
        [2, 'mergeWait'],
        [3, 'mergeWait'],
      ]),
      linkedPrs: new Map([
        [`${REPO}#9`, mergeablePr],
        [`${REPO}#10`, { ...mergeablePr, number: 10, ready: false, review: 'NONE' }],
      ]),
    };
    const free = board(tasks, opts);
    const blocked = board(tasks, {
      ...opts,
      dependencies: new Map([
        [2, [dep(1, 'mergeWait')]],
        [3, [dep(1, 'mergeWait')]],
      ]),
    });
    const summary = (cards: Card[]): unknown[] =>
      cards.map((c) => [c.task.id, c.stage, c.task.computedStage, c.task.conflict]);

    expect(
      blocked
        .filter((c) => c.blocked)
        .map((c) => c.task.id)
        .sort(),
    ).toEqual([2, 3]);
    expect(free.filter((c) => c.blocked)).toEqual([]);
    expect(summary(blocked)).toEqual(summary(free));
    // 比べる前提: マージできるカードが先に並び、矛盾するカードがある
    expect(free.filter((c) => c.stage === 'mergeWait').map((c) => c.task.id)).toEqual([2, 1]);
    expect(free.find((c) => c.task.id === 3)?.task.conflict).toBe(true);
  });
});

describe('「着手 N」と通知の対象（受け入れ）', () => {
  // ADR-0023, ADR-0045
  it('AC-10: 「着手前」にあってブロック中でないカードだけを対象にする', () => {
    const tasks = STAGES.flatMap((s, i) => [task(i * 2 + 1, s), task(i * 2 + 2, s)]);
    const cards = board(tasks, {
      dependencies: new Map(STAGES.map((_s, i) => [i * 2 + 2, [dep(99, 'ready')]])),
    });
    expect(cards).toHaveLength(10);
    const target = tasks.find((t) => t.stage === 'ready');
    const key = `task:${target?.id}`;

    expect(sumReady([{ cards }])).toBe(1);
    expect(newlyReady(new Set(), cards).map((c) => c.key)).toEqual([key]);
    expect([...readyKeys(cards)]).toEqual([key]);
    expect(sumReady([{ cards: [{ stage: 'ready' }, { stage: 'ready', blocked: true }] }])).toBe(1);
  });

  // ADR-0045
  it('AC-11: 取得でブロックが外れたときだけ通知し、自分の操作では通知しない', () => {
    /** A（id 1）と B（id 2）のボード。deps が false なら依存関係なし、bDone なら B は完了済み */
    const state = (a: Stage, b: Stage, deps = true, bDone = false): Card[] =>
      board(bDone ? [task(1, a)] : [task(1, a), task(2, b)], {
        dependencies: new Map(deps ? [[1, [dep(2, b, bDone ? DONE_AT : null)]]] : []),
      });
    const notified = (lastOp: Card[], fetched: Card[]): string[] =>
      newlyReady(readyKeys(lastOp), fetched).map((c) => c.key);

    const blocked = state('ready', 'mergeWait');
    const released = state('ready', 'releaseWait');
    const unlinked = state('ready', 'mergeWait', false);
    const completed = state('ready', 'mergeWait', true, true);

    expect(notified(blocked, released), '(a)').toEqual(['task:1']);
    expect(notified(released, released), '(b)').toEqual([]);
    expect(notified(unlinked, unlinked), '(c)').toEqual([]);
    expect(notified(completed, completed), '(d)').toEqual([]);
    // (b)〜(d) の前提: 操作の後は A が「前回の集合」に入っている
    for (const cards of [released, unlinked, completed]) {
      expect([...readyKeys(cards)]).toEqual(['task:1']);
    }
    // (e) 前回の集合に A がいる状態から登録すると、A は集合から外れる
    const afterAdd = state('ready', 'mergeWait');
    expect(readyKeys(afterAdd).size).toBe(0);
    expect(notified(afterAdd, released), '(e)').toEqual(['task:1']);
    expect(notified(state('backlog', 'mergeWait'), state('backlog', 'releaseWait')), '(f)').toEqual(
      [],
    );
    // (g) 「バックログ」から手動で「着手前」に移した後のボードは (a) の前と同じ
    expect(newlyReady(readyKeys(state('backlog', 'mergeWait')), blocked), '(g)').toEqual([]);
    expect(notified(blocked, released), '(g)').toEqual(['task:1']);
  });
});
