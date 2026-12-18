import { extractGoalSection, issueKey } from './parse';
import type {
  BlockerPlace,
  BlockerView,
  Card,
  DepRef,
  IssueData,
  IssueKey,
  PrData,
  PrView,
  Stage,
} from './types';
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
 * ステージ判定。優先順位は 待機 > マージ待ち > 作業中 > Ready(担当者あり) > 着手可能。
 */
export function decideStage(params: {
  openBlockerCount: number;
  prCount: number;
  hasInProgressLabel: boolean;
  assigneeCount: number;
}): Stage {
  if (params.openBlockerCount > 0) return 'waiting';
  if (params.prCount > 0) return 'mergeWait';
  if (params.hasInProgressLabel) return 'inProgress';
  if (params.assigneeCount > 0) return 'assigned';
  return 'ready';
}

/**
 * 有向グラフで、循環（強連結成分のサイズ 2 以上、または自己ループ）に含まれるノードを返す。
 * Tarjan 法を反復で実装しており、どんなグラフでも各辺を一度しか辿らないため停止する。
 */
export function findCycleNodes(edges: ReadonlyMap<IssueKey, readonly IssueKey[]>): Set<IssueKey> {
  const index = new Map<IssueKey, number>();
  const low = new Map<IssueKey, number>();
  const onStack = new Set<IssueKey>();
  const stack: IssueKey[] = [];
  const result = new Set<IssueKey>();
  let counter = 0;

  const nodes = new Set<IssueKey>();
  for (const [from, tos] of edges) {
    nodes.add(from);
    for (const to of tos) nodes.add(to);
  }

  for (const root of nodes) {
    if (index.has(root)) continue;
    // 反復版 DFS。各フレームは (ノード, 次に見る辺の位置)
    const work: Array<{ node: IssueKey; next: number }> = [{ node: root, next: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);

    while (work.length > 0) {
      const frame = work[work.length - 1];
      if (!frame) break;
      const succ = edges.get(frame.node) ?? [];
      if (frame.next < succ.length) {
        const to = succ[frame.next];
        frame.next += 1;
        if (to === undefined) continue;
        if (!index.has(to)) {
          index.set(to, counter);
          low.set(to, counter);
          counter += 1;
          stack.push(to);
          onStack.add(to);
          work.push({ node: to, next: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.node, Math.min(low.get(frame.node) ?? 0, index.get(to) ?? 0));
        }
        continue;
      }
      // frame.node の探索完了
      work.pop();
      const parent = work[work.length - 1];
      if (parent) {
        low.set(parent.node, Math.min(low.get(parent.node) ?? 0, low.get(frame.node) ?? 0));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: IssueKey[] = [];
        for (;;) {
          const n = stack.pop();
          if (n === undefined) break;
          onStack.delete(n);
          component.push(n);
          if (n === frame.node) break;
        }
        const selfLoop = (edges.get(frame.node) ?? []).includes(frame.node);
        if (component.length > 1 || selfLoop) {
          for (const n of component) result.add(n);
        }
      }
    }
  }
  return result;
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
 * Issue / PR / 依存関係からボードのカードを計算する純粋関数。
 * ステージはラベルではなく、依存関係と状態から毎回決める。
 */
export function computeCards(input: BoardInput): Card[] {
  const openIssues = new Map<IssueKey, IssueData>();
  for (const issue of input.issues) {
    if (issue.state === 'OPEN') openIssues.set(issueKey(issue.repo, issue.number), issue);
  }

  /** ブロッカーが未完了か。ボード上にあれば open、無ければ取得した状態、不明なら未完了とみなす */
  const isOpen = (ref: DepRef): boolean => {
    if (openIssues.has(issueKey(ref.repo, ref.number))) return true;
    return ref.state !== 'CLOSED';
  };

  const prsByIssue = new Map<IssueKey, PrData[]>();
  for (const pr of input.prs) {
    for (const ref of pr.closingIssues) {
      const key = issueKey(ref.repo, ref.number);
      const list = prsByIssue.get(key) ?? [];
      list.push(pr);
      prsByIssue.set(key, list);
    }
  }

  // 1 周目: 未完了ブロッカーとステージ
  const openBlockersByKey = new Map<IssueKey, DepRef[]>();
  const stageByKey = new Map<IssueKey, Stage>();
  const edges = new Map<IssueKey, IssueKey[]>();
  for (const [key, issue] of openIssues) {
    const openBlockers = issue.blockedBy.filter(isOpen);
    openBlockersByKey.set(key, openBlockers);
    edges.set(
      key,
      openBlockers.map((b) => issueKey(b.repo, b.number)),
    );
    stageByKey.set(
      key,
      decideStage({
        openBlockerCount: openBlockers.length,
        prCount: (prsByIssue.get(key) ?? []).length,
        hasInProgressLabel: issue.labels.includes(input.inProgressLabel),
        assigneeCount: issue.assignees.length,
      }),
    );
  }

  const cycleNodes = findCycleNodes(edges);

  const placeOf = (ref: DepRef): BlockerPlace => {
    const stage = stageByKey.get(issueKey(ref.repo, ref.number));
    if (stage) return stage;
    if (ref.state === 'CLOSED') return 'closed';
    if (ref.state === 'OPEN') return 'external';
    return 'unknown';
  };
  const toView = (ref: DepRef): BlockerView => {
    const key = issueKey(ref.repo, ref.number);
    return {
      key,
      repo: ref.repo,
      number: ref.number,
      title: openIssues.get(key)?.title ?? ref.title,
      place: placeOf(ref),
    };
  };

  // 逆方向: このIssueが待たせている未完了のIssue
  const blockingByKey = new Map<IssueKey, Map<IssueKey, BlockerView>>();
  const addBlocking = (blockerKey: IssueKey, view: BlockerView): void => {
    const m = blockingByKey.get(blockerKey) ?? new Map<IssueKey, BlockerView>();
    m.set(view.key, view);
    blockingByKey.set(blockerKey, m);
  };
  for (const [key, issue] of openIssues) {
    for (const b of openBlockersByKey.get(key) ?? []) {
      addBlocking(
        issueKey(b.repo, b.number),
        toView({ repo: issue.repo, number: issue.number, title: issue.title, state: 'OPEN' }),
      );
    }
    // GitHub の blocking 関係（別リポジトリでボード外の Issue も含む）
    for (const blocked of issue.blocking) {
      if (isOpen(blocked)) addBlocking(key, toView(blocked));
    }
  }

  const cards: Card[] = [];
  for (const [key, issue] of openIssues) {
    const prs = (prsByIssue.get(key) ?? []).map(toPrView);
    prs.sort((a, b) => Number(b.ready) - Number(a.ready) || a.number - b.number);
    cards.push({
      key,
      kind: 'issue',
      aliasKeys: [],
      task: null,
      repo: issue.repo,
      number: issue.number,
      title: issue.title,
      url: issue.url,
      stage: stageByKey.get(key) ?? 'ready',
      labels: issue.labels,
      assignees: issue.assignees,
      openBlockers: (openBlockersByKey.get(key) ?? []).map(toView),
      blocking: [...(blockingByKey.get(key)?.values() ?? [])],
      prs,
      goal: extractGoalSection(issue.body),
      inCycle: cycleNodes.has(key),
      depSource: issue.depSource,
    });
  }

  const stageOrder = (s: Stage): number => STAGES.indexOf(s);
  const cardReady = (c: Card): number => (c.prs.some((p) => p.ready) ? 1 : 0);
  cards.sort(
    (a, b) =>
      stageOrder(a.stage) - stageOrder(b.stage) ||
      cardReady(b) - cardReady(a) ||
      (a.repo ?? '').localeCompare(b.repo ?? '') ||
      (a.number ?? 0) - (b.number ?? 0),
  );
  return cards;
}

/**
 * 前回の「着手可能」集合と比べて、新しく着手可能になったカードを返す。
 * 前回が null（初回取得）のときは通知しない。カードの key と aliasKeys のどれかが
 * 前回の集合にあれば新しくないとみなす（Issue をタスクに統合して key が変わっても通知しない）。
 */
export function newlyReady(prevReadyKeys: ReadonlySet<IssueKey> | null, cards: Card[]): Card[] {
  if (prevReadyKeys === null) return [];
  return cards.filter(
    (c) =>
      c.stage === 'ready' &&
      !prevReadyKeys.has(c.key) &&
      !c.aliasKeys.some((k) => prevReadyKeys.has(k)),
  );
}
