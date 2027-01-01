// 受け入れテスト: 「待機」の廃止・バックログの追加・GitHub の blocked by の撤去（docs/backlog-and-block/acceptance.md の AC-1・AC-2・AC-4〜AC-7）
import { describe, expect, it } from 'vitest';
import { shouldShowProjectsTrayAlert, sumReady } from '../../../src/shared/project';
import { computeIssues, newlyReady } from '../../../src/shared/stage';
import {
  buildBoard,
  computeTaskStage,
  isConflict,
  reconcileStage,
  type ComputedStage,
  type TaskRecord,
  type TaskStageInput,
} from '../../../src/shared/task';
import type {
  Card,
  ComputedIssue,
  IssueData,
  IssueState,
  LinkedIssueView,
  LinkedPrView,
  PrData,
  PrState,
  Stage,
} from '../../../src/shared/types';
import { STAGE_LABEL, STAGES } from '../../../src/shared/types';

const REPO = 'acme/app';
const IN_PROGRESS_LABEL = 'doing';

function issueData(labels: string[]): IssueData {
  return {
    repo: REPO,
    number: 1,
    title: 'issue 1',
    body: '',
    url: `https://github.com/${REPO}/issues/1`,
    state: 'OPEN',
    labels,
    assignees: [],
  };
}

const CLOSING_PR: PrData = {
  repo: REPO,
  number: 10,
  title: 'pr 10',
  url: `https://github.com/${REPO}/pull/10`,
  closingIssues: [{ repo: REPO, number: 1 }],
  ci: 'SUCCESS',
  review: 'NONE',
  mergeable: 'MERGEABLE',
};

function linkedIssue(state: IssueState): LinkedIssueView {
  return {
    repo: REPO,
    number: 1,
    title: 'issue 1',
    url: `https://github.com/${REPO}/issues/1`,
    state,
  };
}

function linkedPr(state: PrState): LinkedPrView {
  return {
    repo: REPO,
    number: 9,
    title: 'pr 9',
    url: `https://github.com/${REPO}/pull/9`,
    ci: 'SUCCESS',
    review: 'APPROVED',
    mergeable: 'MERGEABLE',
    ready: true,
    state,
  };
}

function computeIssue1(labels: string[], prs: PrData[]): ComputedIssue {
  const computed = computeIssues({
    issues: [issueData(labels)],
    prs,
    inProgressLabel: IN_PROGRESS_LABEL,
  }).find((i) => i.number === 1);
  if (computed === undefined) throw new Error('issue 1 not computed');
  return computed;
}

function stageInput(over: Partial<TaskStageInput>): TaskStageInput {
  return {
    issue: null,
    pr: null,
    linkedIssue: null,
    linkedPr: null,
    issueCard: null,
    prListFailed: false,
    inProgressLabel: IN_PROGRESS_LABEL,
    ...over,
  };
}

function openIssue(labels: string[] = [], prs: PrData[] = []): Partial<TaskStageInput> {
  return {
    issue: { repo: REPO, number: 1 },
    linkedIssue: linkedIssue('OPEN'),
    issueCard: computeIssue1(labels, prs),
  };
}

function withPr(state: PrState): Partial<TaskStageInput> {
  return { pr: { repo: REPO, number: 9 }, linkedPr: linkedPr(state) };
}

function taskRecord(id: number, stage: Stage): TaskRecord {
  return {
    id,
    title: `task ${id}`,
    stage,
    lastComputedStage: null,
    memo: '',
    issue: null,
    pr: null,
    urls: [],
  };
}

describe('バックログと着手前のステージ（受け入れ）', () => {
  // ADR-0069
  it('AC-1: ステージは 5 つで、決めた順と表示名になっている', () => {
    expect(STAGES.map((s) => [s, STAGE_LABEL[s]])).toEqual([
      ['backlog', 'バックログ'],
      ['ready', '着手前'],
      ['inProgress', '作業中'],
      ['mergeWait', 'マージ待ち'],
      ['releaseWait', 'リリース待ち'],
    ]);
    expect(Object.keys(STAGE_LABEL)).toHaveLength(5);
  });

  // ADR-0070
  it('AC-2: 計算ステージは PR・作業中ラベル・Issue の状態で決まる', () => {
    const cases: [string, Partial<TaskStageInput>, ComputedStage][] = [
      ['(a) PR・ラベルなし', openIssue(), 'ready'],
      ['(b) 作業中ラベルあり', openIssue([IN_PROGRESS_LABEL]), 'inProgress'],
      ['(c) Closes の open の PR あり', openIssue([], [CLOSING_PR]), 'mergeWait'],
      ['(d) 紐づけた PR が open', { ...openIssue(), ...withPr('OPEN') }, 'mergeWait'],
      ['(e) ラベルと PR の両方', openIssue([IN_PROGRESS_LABEL], [CLOSING_PR]), 'mergeWait'],
      [
        '(f) Issue closed・PR merged',
        {
          issue: { repo: REPO, number: 1 },
          linkedIssue: linkedIssue('CLOSED'),
          ...withPr('MERGED'),
        },
        'releaseWait',
      ],
      ['(g) Issue の状態を取得できない', { issue: { repo: REPO, number: 1 } }, 'unknown'],
    ];
    expect(cases.map(([name, input]) => [name, computeTaskStage(stageInput(input))])).toEqual(
      cases.map(([name, , expected]) => [name, expected]),
    );
  });

  // ADR-0007, ADR-0069
  it('AC-4: バックログのタスクは「着手前」では動かず、その先に進んだときだけ移る', () => {
    interface Case {
      name: string;
      last: Stage | null;
      computed: ComputedStage;
      stage: Stage;
      nextLast: Stage | null;
      conflict: boolean;
    }
    const cases: Case[] = [
      {
        name: '(a)',
        last: null,
        computed: 'ready',
        stage: 'backlog',
        nextLast: 'ready',
        conflict: false,
      },
      {
        name: '(b)',
        last: 'ready',
        computed: 'inProgress',
        stage: 'inProgress',
        nextLast: 'inProgress',
        conflict: false,
      },
      {
        name: '(c)',
        last: 'ready',
        computed: 'mergeWait',
        stage: 'mergeWait',
        nextLast: 'mergeWait',
        conflict: false,
      },
      {
        name: '(d)',
        last: 'mergeWait',
        computed: 'releaseWait',
        stage: 'releaseWait',
        nextLast: 'releaseWait',
        conflict: false,
      },
      {
        name: '(e)',
        last: 'mergeWait',
        computed: 'ready',
        stage: 'backlog',
        nextLast: 'ready',
        conflict: false,
      },
      {
        name: '(f)',
        last: 'mergeWait',
        computed: 'mergeWait',
        stage: 'backlog',
        nextLast: 'mergeWait',
        conflict: true,
      },
      {
        name: '(g)',
        last: 'ready',
        computed: 'unknown',
        stage: 'backlog',
        nextLast: 'ready',
        conflict: false,
      },
    ];
    const actual = cases.map((c) => {
      const next = reconcileStage({ stage: 'backlog', lastComputedStage: c.last }, c.computed);
      return {
        name: c.name,
        stage: next.stage,
        nextLast: next.lastComputedStage,
        changed: next.changed,
        conflict: isConflict(next.stage, c.computed),
      };
    });
    expect(actual).toEqual(
      cases.map((c) => ({
        name: c.name,
        stage: c.stage,
        nextLast: c.nextLast,
        changed: c.last !== c.nextLast,
        conflict: c.conflict,
      })),
    );
  });

  // ADR-0069
  it('AC-5: ほかの列は、計算ステージが「着手前」に変わったら移り、手動で動かした間は残る', () => {
    expect(reconcileStage({ stage: 'mergeWait', lastComputedStage: 'mergeWait' }, 'ready')).toEqual(
      { stage: 'ready', lastComputedStage: 'ready', changed: true },
    );

    expect(reconcileStage({ stage: 'inProgress', lastComputedStage: 'ready' }, 'ready')).toEqual({
      stage: 'inProgress',
      lastComputedStage: 'ready',
      changed: false,
    });
    expect(isConflict('inProgress', 'ready')).toBe(true);
  });

  // ADR-0023, ADR-0045
  it('AC-6: 「着手 N」と通知の対象は「着手前」のカードだけ', () => {
    const stages: Stage[] = ['backlog', 'ready', 'inProgress', 'mergeWait', 'releaseWait'];
    const cards: Card[] = buildBoard({
      issues: [],
      tasks: stages.map((stage, i) => taskRecord(i + 1, stage)),
      linkedIssues: new Map(),
      linkedPrs: new Map(),
      computed: new Map(stages.map((_s, i): [number, ComputedStage] => [i + 1, null])),
    });
    expect(cards).toHaveLength(5);
    expect(sumReady([{ cards }])).toBe(1);
    expect(newlyReady(new Set(), cards).map((c) => c.key)).toEqual(['task:2']);
  });

  // ADR-0071
  it('AC-7: 「着手 !」は取得の失敗と全体のエラーだけで出る', () => {
    expect(shouldShowProjectsTrayAlert([{ fetchFailed: false }, { fetchFailed: false }], 0)).toBe(
      false,
    );
    expect(shouldShowProjectsTrayAlert([{ fetchFailed: false }, { fetchFailed: true }], 0)).toBe(
      true,
    );
    expect(shouldShowProjectsTrayAlert([], 1)).toBe(true);
  });
});
