import { extractGoalSection, issueKey } from './parse';
import type { Card, ComputedIssue, IssueData, IssueKey, PrData, PrView, Stage } from './types';
import { STAGES } from './types';

export interface BoardInput {
  issues: IssueData[];
  prs: PrData[];
  inProgressLabel: string;
}

export function isPrReady(pr: Pick<PrData, 'ci' | 'review' | 'mergeable'>): boolean {
  return pr.ci === 'SUCCESS' && pr.review === 'APPROVED' && pr.mergeable === 'MERGEABLE';
}

/**
 * open の Issue のステージ判定。優先順位は マージ待ち > 作業中 > 着手前。
 */
export function decideStage(params: { prCount: number; hasInProgressLabel: boolean }): Stage {
  if (params.prCount > 0) return 'mergeWait';
  if (params.hasInProgressLabel) return 'inProgress';
  return 'ready';
}

export function toPrView(pr: PrData): PrView {
  return {
    repo: pr.repo,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    ci: pr.ci,
    review: pr.review,
    mergeable: pr.mergeable,
    ready: isPrReady(pr),
  };
}

/**
 * Issue / PR から、open の Issue ごとの情報（ステージ・PR など）を計算する純粋関数。
 * ステージは PR・作業中ラベル・Issue の状態から毎回決める。
 */
export function computeIssues(input: BoardInput): ComputedIssue[] {
  const openIssues = new Map<IssueKey, IssueData>();
  for (const issue of input.issues) {
    if (issue.state === 'OPEN') openIssues.set(issueKey(issue.repo, issue.number), issue);
  }

  const prsByIssue = new Map<IssueKey, PrData[]>();
  for (const pr of input.prs) {
    for (const ref of pr.closingIssues) {
      const key = issueKey(ref.repo, ref.number);
      const list = prsByIssue.get(key) ?? [];
      list.push(pr);
      prsByIssue.set(key, list);
    }
  }

  const computedIssues: ComputedIssue[] = [];
  for (const [key, issue] of openIssues) {
    const prs = (prsByIssue.get(key) ?? []).map(toPrView);
    prs.sort((a, b) => Number(b.ready) - Number(a.ready) || a.number - b.number);
    computedIssues.push({
      key,
      repo: issue.repo,
      number: issue.number,
      title: issue.title,
      url: issue.url,
      stage: decideStage({
        prCount: prs.length,
        hasInProgressLabel: issue.labels.includes(input.inProgressLabel),
      }),
      labels: issue.labels,
      assignees: issue.assignees,
      prs,
      goal: extractGoalSection(issue.body),
    });
  }

  const stageOrder = (s: Stage): number => STAGES.indexOf(s);
  const prReady = (c: ComputedIssue): number => (c.prs.some((p) => p.ready) ? 1 : 0);
  computedIssues.sort(
    (a, b) =>
      stageOrder(a.stage) - stageOrder(b.stage) ||
      prReady(b) - prReady(a) ||
      a.repo.localeCompare(b.repo) ||
      a.number - b.number,
  );
  return computedIssues;
}

/**
 * 前回の「着手前」集合と比べて、新しく着手できるようになった（「着手前」にあってブロック中でない）カードを返す。
 * 前回が null（初回取得）のときは通知しない。
 */
export function newlyReady(prevReadyKeys: ReadonlySet<IssueKey> | null, cards: Card[]): Card[] {
  if (prevReadyKeys === null) return [];
  return cards.filter((c) => c.stage === 'ready' && !c.blocked && !prevReadyKeys.has(c.key));
}
