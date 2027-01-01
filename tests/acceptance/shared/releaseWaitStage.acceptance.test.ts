// 受け入れテスト: リリース待ちの追加と「Ready（担当者あり）」の廃止（docs/release-wait-stage/acceptance.md の AC-1〜AC-6）
import { describe, expect, it } from 'vitest';
import { sumReady } from '../../../src/shared/project';
import { computeIssues, newlyReady } from '../../../src/shared/stage';
import {
  buildBoard,
  completionNotice,
  computeTaskStage,
  isConflict,
  reconcileStage,
  type TaskRecord,
  type TaskStageInput,
} from '../../../src/shared/task';
import type {
  ComputedIssue,
  DepRef,
  IssueData,
  IssueState,
  LinkedIssueView,
  LinkedPrView,
  PrData,
  PrState,
} from '../../../src/shared/types';
import { STAGE_LABEL, STAGES } from '../../../src/shared/types';

const REPO = 'acme/app';
const IN_PROGRESS_LABEL = 'doing';
const OPEN_BLOCKER: DepRef = { repo: REPO, number: 2, title: 'blocker', state: 'OPEN' };

function issueData(over: Partial<IssueData> = {}): IssueData {
  return {
    repo: REPO,
    number: 1,
    title: 'issue 1',
    body: '',
    url: `https://github.com/${REPO}/issues/1`,
    state: 'OPEN',
    labels: [],
    assignees: [],
    blockedBy: [],
    blocking: [],
    depSource: 'github',
    ...over,
  };
}

function closingPr(number: number): PrData {
  return {
    repo: REPO,
    number,
    title: `pr ${number}`,
    url: `https://github.com/${REPO}/pull/${number}`,
    closingIssues: [{ repo: REPO, number: 1 }],
    ci: 'SUCCESS',
    review: 'NONE',
    mergeable: 'MERGEABLE',
  };
}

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
    mergeable: 'UNKNOWN',
    ready: false,
    state,
  };
}

/** open の Issue #1 を、取得結果から計算した情報にする */
function computeIssue1(over: Partial<IssueData> = {}, prs: PrData[] = []): ComputedIssue {
  const computed = computeIssues({
    issues: [issueData(over)],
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

const ISSUE = { issue: { repo: REPO, number: 1 } };
const PR = { pr: { repo: REPO, number: 9 } };
const CLOSED_ISSUE = { ...ISSUE, linkedIssue: linkedIssue('CLOSED') };
const MERGED_PR = { ...PR, linkedPr: linkedPr('MERGED') };

function openIssue(card: ComputedIssue): Partial<TaskStageInput> {
  return { ...ISSUE, linkedIssue: linkedIssue('OPEN'), issueCard: card };
}

describe('リリース待ちのステージ（受け入れ）', () => {
  // ADR-0065
  it('AC-1: ステージは 5 つで、決めた順と表示名になっている', () => {
    expect(STAGES.map((s) => [s, STAGE_LABEL[s]])).toEqual([
      ['waiting', '待機'],
      ['ready', '着手可能'],
      ['inProgress', '作業中'],
      ['mergeWait', 'マージ待ち'],
      ['releaseWait', 'リリース待ち'],
    ]);
    expect(Object.keys(STAGE_LABEL)).toHaveLength(5);
  });

  // ADR-0066
  it('AC-2: PR が merged で Issue が closed または無いときだけ「リリース待ち」になる', () => {
    const cases: [string, Partial<TaskStageInput>, string | null][] = [
      ['(a) merged・closed', { ...CLOSED_ISSUE, ...MERGED_PR }, 'releaseWait'],
      ['(b) merged・Issue なし', { ...MERGED_PR }, 'releaseWait'],
      ['(c) merged・open', { ...openIssue(computeIssue1()), ...MERGED_PR }, 'ready'],
      [
        '(d) merged・open・ブロッカーあり',
        { ...openIssue(computeIssue1({ blockedBy: [OPEN_BLOCKER] })), ...MERGED_PR },
        'waiting',
      ],
      [
        '(e) merged・open・別の open の PR あり',
        { ...openIssue(computeIssue1({}, [closingPr(10)])), ...MERGED_PR },
        'mergeWait',
      ],
      [
        '(f) merged・open・作業中ラベルあり',
        { ...openIssue(computeIssue1({ labels: [IN_PROGRESS_LABEL] })), ...MERGED_PR },
        'inProgress',
      ],
      [
        '(g) PR closed・Issue closed',
        { ...CLOSED_ISSUE, ...PR, linkedPr: linkedPr('CLOSED') },
        null,
      ],
      ['(h) PR closed・Issue なし', { ...PR, linkedPr: linkedPr('CLOSED') }, null],
      ['(i) PR なし・Issue closed', { ...CLOSED_ISSUE }, null],
      [
        '(j) PR open・Issue closed',
        { ...CLOSED_ISSUE, ...PR, linkedPr: linkedPr('OPEN') },
        'mergeWait',
      ],
      ['(k) PR 不明・Issue closed', { ...CLOSED_ISSUE, ...PR }, 'unknown'],
      ['(l) merged・Issue 不明', { ...ISSUE, ...MERGED_PR }, 'unknown'],
    ];
    expect(cases.map(([name, input]) => [name, computeTaskStage(stageInput(input))])).toEqual(
      cases.map(([name, , expected]) => [name, expected]),
    );
  });

  // ADR-0065
  it('AC-3: 計算ステージが変わったときだけ「リリース待ち」に移り、手動で戻すと矛盾になる', () => {
    const computed = computeTaskStage(stageInput({ ...CLOSED_ISSUE, ...MERGED_PR }));
    expect(computed).toBe('releaseWait');

    // (a) マージ待ちから、(b) 導入前にマージ済み（前回の計算ステージなし）
    for (const last of ['mergeWait', null] as const) {
      expect(reconcileStage({ stage: 'mergeWait', lastComputedStage: last }, computed)).toEqual({
        stage: 'releaseWait',
        lastComputedStage: 'releaseWait',
        changed: true,
      });
    }

    // (c) 移った後に手動で戻した
    expect(
      reconcileStage({ stage: 'inProgress', lastComputedStage: 'releaseWait' }, computed),
    ).toEqual({ stage: 'inProgress', lastComputedStage: 'releaseWait', changed: false });
    expect(isConflict('inProgress', computed)).toBe(true);
    expect(isConflict('releaseWait', computed)).toBe(false);
  });

  // ADR-0066
  it('AC-4: 担当者がいても、計算ステージはブロッカー・ラベルだけで決まる', () => {
    const cases: [Partial<IssueData>, string][] = [
      [{ assignees: ['bob'] }, 'ready'],
      [{ assignees: ['bob'], labels: [IN_PROGRESS_LABEL] }, 'inProgress'],
      [{ assignees: ['bob'], blockedBy: [OPEN_BLOCKER] }, 'waiting'],
    ];
    for (const [over, expected] of cases) {
      const card = computeIssue1(over);
      expect(card.stage).toBe(expected);
      expect(computeTaskStage(stageInput(openIssue(card)))).toBe(expected);
    }
  });

  // ADR-0066
  it('AC-5: 担当者のいるタスクも「着手 N」と通知の対象になる', () => {
    const issueCard = computeIssue1({ assignees: ['bob'] });
    const computed = computeTaskStage(stageInput(openIssue(issueCard)));
    const next = reconcileStage({ stage: 'waiting', lastComputedStage: 'waiting' }, computed);
    const task: TaskRecord = {
      id: 1,
      title: 'task 1',
      stage: next.stage,
      lastComputedStage: next.lastComputedStage,
      memo: '',
      issue: { repo: REPO, number: 1 },
      pr: null,
      urls: [],
    };
    const cards = buildBoard({
      issues: [issueCard],
      tasks: [task],
      linkedIssues: new Map([[issueCard.key, linkedIssue('OPEN')]]),
      linkedPrs: new Map(),
      computed: new Map([[1, computed]]),
    });

    expect(sumReady([{ cards }])).toBe(1);
    expect(newlyReady(new Set(), cards).map((c) => c.key)).toEqual(['task:1']);
  });

  // ADR-0067
  it('AC-6: 「リリース待ち」のカードだけ、完了の文言が変わる', () => {
    expect(completionNotice('releaseWait', true)).toBe('リリースしたら完了にしてください');
    expect(completionNotice('releaseWait', false)).toBe('リリースしたら完了にしてください');
    for (const stage of ['waiting', 'ready', 'inProgress', 'mergeWait'] as const) {
      expect(completionNotice(stage, true)).toBe('完了にできます');
      expect(completionNotice(stage, false)).toBeNull();
    }
  });
});
