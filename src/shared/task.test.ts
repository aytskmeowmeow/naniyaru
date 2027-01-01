import { describe, expect, it } from 'vitest';
import {
  buildBoard,
  completionNotice,
  computeTaskStage,
  importInitialStage,
  isCardMergeable,
  isCompletable,
  isConflict,
  isStage,
  planLookups,
  stageOf,
  reconcileStage,
  stageMismatchMessage,
  validateLinkInput,
  type TaskRecord,
  type TaskStageInput,
} from './task';
import type {
  ComputedIssue,
  IssueRef,
  LinkedIssueView,
  LinkedPrView,
  PrView,
  TaskView,
} from './types';

const REPO = 'me/app';

function ref(number: number, repo: string = REPO): IssueRef {
  return { repo, number };
}

function prView(number: number, over: Partial<PrView> = {}): PrView {
  return {
    repo: REPO,
    number,
    title: `pr ${number}`,
    url: `https://github.com/${REPO}/pull/${number}`,
    ci: 'SUCCESS',
    review: 'APPROVED',
    mergeable: 'MERGEABLE',
    ready: true,
    ...over,
  };
}

function linkedPr(number: number, over: Partial<LinkedPrView> = {}): LinkedPrView {
  return { ...prView(number), state: 'OPEN', ...over };
}

function linkedIssue(number: number, over: Partial<LinkedIssueView> = {}): LinkedIssueView {
  return {
    repo: REPO,
    number,
    title: `issue ${number}`,
    url: `https://github.com/${REPO}/issues/${number}`,
    state: 'OPEN',
    ...over,
  };
}

function issueCard(number: number, over: Partial<ComputedIssue> = {}): ComputedIssue {
  return {
    key: `${REPO}#${number}`,
    repo: REPO,
    number,
    title: `issue ${number}`,
    url: `https://github.com/${REPO}/issues/${number}`,
    stage: 'ready',
    labels: [],
    assignees: [],
    prs: [],
    goal: null,
    ...over,
  };
}

function task(id: number, over: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    title: `task ${id}`,
    stage: 'ready',
    lastComputedStage: null,
    memo: '',
    issue: null,
    pr: null,
    urls: [],
    ...over,
  };
}

function stageInput(over: Partial<TaskStageInput> = {}): TaskStageInput {
  return {
    issue: null,
    pr: null,
    linkedIssue: null,
    linkedPr: null,
    issueCard: null,
    prListFailed: false,
    inProgressLabel: 'in progress',
    ...over,
  };
}

// ADR-0004
describe('validateLinkInput', () => {
  const repos = [REPO, 'me/api'];
  it('config.repos にある owner/repo#n を受ける', () => {
    expect(validateLinkInput('me/api#4', 'issue', repos)).toEqual({
      ok: true,
      ref: ref(4, 'me/api'),
    });
  });
  it('Issue の URL と PR の URL を kind ごとに受ける', () => {
    expect(validateLinkInput(`https://github.com/${REPO}/issues/3`, 'issue', repos).ok).toBe(true);
    expect(validateLinkInput(`https://github.com/${REPO}/pull/3`, 'pr', repos).ok).toBe(true);
  });
  it('kind と URL の種類が合わなければ形式エラー', () => {
    const r = validateLinkInput(`https://github.com/${REPO}/pull/3`, 'issue', repos);
    expect(r.ok).toBe(false);
  });
  it('形式が違えばエラー（理由つき）', () => {
    const r = validateLinkInput('これは違う', 'pr', repos);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toContain('PR');
  });
  it('リポジトリ名が不正ならエラー', () => {
    const r = validateLinkInput('-bad/app#1', 'issue', ['-bad/app']);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('形式');
  });
  // ADR-0038
  it('大文字小文字が違っても受け、プロジェクト側の表記に揃える', () => {
    expect(validateLinkInput('ME/API#4', 'issue', repos)).toEqual({
      ok: true,
      ref: ref(4, 'me/api'),
    });
    expect(validateLinkInput('https://github.com/Me/App/pull/2', 'pr', ['me/App'])).toEqual({
      ok: true,
      ref: ref(2, 'me/App'),
    });
  });
  it('repos に無いリポジトリはエラー', () => {
    const r = validateLinkInput('other/app#1', 'issue', repos);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('リポジトリにありません');
  });
});

// ADR-0070
describe('computeTaskStage', () => {
  it('Issue も PR もなければ null（計算ステージなし）', () => {
    expect(computeTaskStage(stageInput())).toBeNull();
  });

  it('open の Issue は担当者がいても着手前、作業中ラベルがあれば作業中', () => {
    const base = { issue: ref(1), linkedIssue: linkedIssue(1) };
    expect(computeTaskStage(stageInput({ ...base, issueCard: issueCard(1) }))).toBe('ready');
    expect(
      computeTaskStage(stageInput({ ...base, issueCard: issueCard(1, { assignees: ['me'] }) })),
    ).toBe('ready');
    expect(
      computeTaskStage(
        stageInput({ ...base, issueCard: issueCard(1, { labels: ['in progress'] }) }),
      ),
    ).toBe('inProgress');
  });

  it('open の Issue を closing 参照する open の PR があればマージ待ち（作業中ラベルより優先）', () => {
    expect(
      computeTaskStage(
        stageInput({
          issue: ref(1),
          linkedIssue: linkedIssue(1),
          issueCard: issueCard(1, { labels: ['in progress'], prs: [prView(9)] }),
        }),
      ),
    ).toBe('mergeWait');
  });

  it('紐づけ PR が open なら Issue を closing 参照していなくてもマージ待ち', () => {
    expect(
      computeTaskStage(
        stageInput({
          issue: ref(1),
          pr: ref(9, 'me/api'),
          linkedIssue: linkedIssue(1),
          linkedPr: linkedPr(9, { repo: 'me/api' }),
          issueCard: issueCard(1),
        }),
      ),
    ).toBe('mergeWait');
  });

  it('closing PR と紐づけ PR が同じでも二重に数えない（結果はマージ待ち）', () => {
    expect(
      computeTaskStage(
        stageInput({
          issue: ref(1),
          pr: ref(9),
          linkedIssue: linkedIssue(1),
          linkedPr: linkedPr(9),
          issueCard: issueCard(1, { prs: [prView(9)] }),
        }),
      ),
    ).toBe('mergeWait');
  });

  it('紐づけ PR が merged / closed なら PR は数えない', () => {
    expect(
      computeTaskStage(
        stageInput({
          issue: ref(1),
          pr: ref(9),
          linkedIssue: linkedIssue(1),
          linkedPr: linkedPr(9, { state: 'MERGED' }),
          issueCard: issueCard(1),
        }),
      ),
    ).toBe('ready');
  });

  it('Issue なし、または Issue が closed で、紐づけ PR が merged ならリリース待ち', () => {
    const merged = linkedPr(9, { state: 'MERGED' });
    expect(computeTaskStage(stageInput({ pr: ref(9), linkedPr: merged }))).toBe('releaseWait');
    expect(
      computeTaskStage(
        stageInput({
          issue: ref(1),
          pr: ref(9),
          linkedIssue: linkedIssue(1, { state: 'CLOSED' }),
          linkedPr: merged,
        }),
      ),
    ).toBe('releaseWait');
  });

  it('Issue なしで PR が open ならマージ待ち、closed なら null', () => {
    expect(computeTaskStage(stageInput({ pr: ref(9), linkedPr: linkedPr(9) }))).toBe('mergeWait');
    expect(
      computeTaskStage(stageInput({ pr: ref(9), linkedPr: linkedPr(9, { state: 'CLOSED' }) })),
    ).toBeNull();
  });

  it('Issue が closed で PR が open ならマージ待ち、PR なしなら null', () => {
    const closed = linkedIssue(1, { state: 'CLOSED' });
    expect(
      computeTaskStage(
        stageInput({ issue: ref(1), pr: ref(9), linkedIssue: closed, linkedPr: linkedPr(9) }),
      ),
    ).toBe('mergeWait');
    expect(computeTaskStage(stageInput({ issue: ref(1), linkedIssue: closed }))).toBeNull();
  });

  // ADR-0008
  it('紐づけ Issue / PR の状態が取れていなければ unknown', () => {
    expect(computeTaskStage(stageInput({ issue: ref(1) }))).toBe('unknown');
    expect(computeTaskStage(stageInput({ pr: ref(9) }))).toBe('unknown');
    // Issue は分かっていても PR が分からなければ unknown
    expect(
      computeTaskStage(
        stageInput({
          issue: ref(1),
          pr: ref(9),
          linkedIssue: linkedIssue(1),
          issueCard: issueCard(1),
        }),
      ),
    ).toBe('unknown');
  });

  // ADR-0008
  it('open なのにボード上にない Issue（100 件超）は unknown', () => {
    expect(
      computeTaskStage(stageInput({ issue: ref(1), linkedIssue: linkedIssue(1), issueCard: null })),
    ).toBe('unknown');
  });

  // ADR-0008
  it('PR 一覧の取得に失敗した回は、Issue を紐づけたタスクだけ unknown', () => {
    expect(
      computeTaskStage(
        stageInput({
          issue: ref(1),
          linkedIssue: linkedIssue(1, { state: 'CLOSED' }),
          prListFailed: true,
        }),
      ),
    ).toBe('unknown');
    // Issue なしで PR だけのタスクは影響を受けない
    expect(
      computeTaskStage(stageInput({ pr: ref(9), linkedPr: linkedPr(9), prListFailed: true })),
    ).toBe('mergeWait');
  });
});

// ADR-0067
describe('completionNotice', () => {
  it('リリース待ちの列は、完了にできる状態かを問わずリリース後の完了を促す', () => {
    expect(completionNotice('releaseWait', true)).toBe('リリースしたら完了にしてください');
    expect(completionNotice('releaseWait', false)).toBe('リリースしたら完了にしてください');
  });

  it('それ以外の列は、完了にできる状態のときだけ「完了にできます」', () => {
    expect(completionNotice('mergeWait', true)).toBe('完了にできます');
    expect(completionNotice('mergeWait', false)).toBeNull();
  });
});

// ADR-0069
describe('reconcileStage', () => {
  // ADR-0008
  it('unknown なら何も変えない', () => {
    expect(reconcileStage({ stage: 'ready', lastComputedStage: 'mergeWait' }, 'unknown')).toEqual({
      stage: 'ready',
      lastComputedStage: 'mergeWait',
      changed: false,
    });
  });

  it('計算ステージが前回と同じなら手動の変更を尊重する', () => {
    expect(reconcileStage({ stage: 'inProgress', lastComputedStage: 'ready' }, 'ready')).toEqual({
      stage: 'inProgress',
      lastComputedStage: 'ready',
      changed: false,
    });
  });

  it('計算ステージが変わったら保存済みステージを上書きする', () => {
    expect(reconcileStage({ stage: 'mergeWait', lastComputedStage: 'mergeWait' }, 'ready')).toEqual(
      {
        stage: 'ready',
        lastComputedStage: 'ready',
        changed: true,
      },
    );
  });

  it('なし → あり（紐づけて計算ステージができた）も変わったとみなす', () => {
    expect(reconcileStage({ stage: 'inProgress', lastComputedStage: null }, 'mergeWait')).toEqual({
      stage: 'mergeWait',
      lastComputedStage: 'mergeWait',
      changed: true,
    });
  });

  it('あり → なしは last だけ更新し、ステージは動かさない', () => {
    expect(reconcileStage({ stage: 'mergeWait', lastComputedStage: 'mergeWait' }, null)).toEqual({
      stage: 'mergeWait',
      lastComputedStage: null,
      changed: true,
    });
  });

  it('なし → なしは何もしない', () => {
    expect(reconcileStage({ stage: 'ready', lastComputedStage: null }, null).changed).toBe(false);
  });

  it('バックログは、計算が着手前に変わっても動かさず last だけ更新する', () => {
    for (const lastComputedStage of [null, 'mergeWait', 'inProgress'] as const) {
      expect(reconcileStage({ stage: 'backlog', lastComputedStage }, 'ready')).toEqual({
        stage: 'backlog',
        lastComputedStage: 'ready',
        changed: true,
      });
    }
  });

  it('バックログで計算が着手前のままなら何もしない', () => {
    expect(reconcileStage({ stage: 'backlog', lastComputedStage: 'ready' }, 'ready').changed).toBe(
      false,
    );
  });

  it('バックログは、作業中・マージ待ち・リリース待ちに変わったら移す', () => {
    for (const computed of ['inProgress', 'mergeWait', 'releaseWait'] as const) {
      expect(reconcileStage({ stage: 'backlog', lastComputedStage: 'ready' }, computed)).toEqual({
        stage: computed,
        lastComputedStage: computed,
        changed: true,
      });
    }
  });

  it('バックログでも unknown は何もせず、計算ステージなしは last だけ更新する', () => {
    const task = { stage: 'backlog', lastComputedStage: 'ready' } as const;
    expect(reconcileStage(task, 'unknown').changed).toBe(false);
    expect(reconcileStage(task, null)).toEqual({
      stage: 'backlog',
      lastComputedStage: null,
      changed: true,
    });
  });
});

// ADR-0007
describe('isConflict', () => {
  it('計算ステージが保存済みと違えば矛盾', () => {
    expect(isConflict('ready', 'mergeWait')).toBe(true);
  });
  it('同じなら矛盾でない', () => {
    expect(isConflict('ready', 'ready')).toBe(false);
  });
  it('計算ステージなし・unknown は矛盾でない', () => {
    expect(isConflict('ready', null)).toBe(false);
    expect(isConflict('ready', 'unknown')).toBe(false);
    expect(isConflict('backlog', null)).toBe(false);
    expect(isConflict('backlog', 'unknown')).toBe(false);
  });
  it('バックログは、計算が着手前なら矛盾でなく、ほかは矛盾', () => {
    expect(isConflict('backlog', 'ready')).toBe(false);
    expect(isConflict('backlog', 'inProgress')).toBe(true);
    expect(isConflict('backlog', 'mergeWait')).toBe(true);
    expect(isConflict('backlog', 'releaseWait')).toBe(true);
  });
  it('バックログ以外の列は、計算ステージと違えば矛盾', () => {
    expect(isConflict('ready', 'mergeWait')).toBe(true);
    expect(isConflict('mergeWait', 'ready')).toBe(true);
  });
});

// ADR-0073
describe('importInitialStage', () => {
  it('着手前・計算できないときはバックログ', () => {
    expect(importInitialStage('ready')).toBe('backlog');
    expect(importInitialStage(null)).toBe('backlog');
    expect(importInitialStage('unknown')).toBe('backlog');
  });
  it('作業中・マージ待ちはその列', () => {
    expect(importInitialStage('inProgress')).toBe('inProgress');
    expect(importInitialStage('mergeWait')).toBe('mergeWait');
  });
});

// ADR-0067
describe('isCompletable', () => {
  it('Issue が closed なら完了にできる', () => {
    expect(isCompletable({ state: 'CLOSED' }, null)).toBe(true);
  });
  it('PR が merged / closed なら完了にできる', () => {
    expect(isCompletable(null, { state: 'MERGED' })).toBe(true);
    expect(isCompletable({ state: 'OPEN' }, { state: 'CLOSED' })).toBe(true);
  });
  it('open の Issue / PR だけ、または何もなければ完了にできない', () => {
    expect(isCompletable({ state: 'OPEN' }, { state: 'OPEN' })).toBe(false);
    expect(isCompletable(null, null)).toBe(false);
  });
});

// ADR-0008, ADR-0010
describe('planLookups', () => {
  const none = new Set<string>();
  const allRepos = new Set([REPO, 'me/api']);

  it('open 一覧にあるものは取得しない', () => {
    const plan = planLookups(
      [{ id: 1, issue: ref(1), pr: ref(2) }],
      {
        openIssues: new Set([`${REPO}#1`]),
        openPrs: new Set([`${REPO}#2`]),
        issueRepos: allRepos,
        prRepos: allRepos,
      },
      30,
    );
    expect(plan).toEqual({ targets: [], overflow: 0 });
  });

  it('一覧の取得に成功していないリポジトリのものは対象にしない', () => {
    const plan = planLookups(
      [{ id: 1, issue: ref(1), pr: ref(2) }],
      { openIssues: none, openPrs: none, issueRepos: new Set([REPO]), prRepos: none },
      30,
    );
    expect(plan.targets).toEqual([{ kind: 'issue', ref: ref(1) }]);
  });

  it('タスク id 昇順、同じタスクは Issue → PR の順に並ぶ', () => {
    const plan = planLookups(
      [
        { id: 5, issue: ref(50), pr: ref(51) },
        { id: 2, issue: ref(20), pr: ref(21) },
      ],
      { openIssues: none, openPrs: none, issueRepos: allRepos, prRepos: allRepos },
      30,
    );
    expect(plan.targets.map((t) => `${t.kind}:${t.ref.number}`)).toEqual([
      'issue:20',
      'pr:21',
      'issue:50',
      'pr:51',
    ]);
  });

  it('上限ちょうどは超過なし、超えたら先頭から取り超過件数を返す', () => {
    const tasks = Array.from({ length: 4 }, (_, i) => ({ id: i + 1, issue: ref(i + 1), pr: null }));
    const known = { openIssues: none, openPrs: none, issueRepos: allRepos, prRepos: allRepos };
    expect(planLookups(tasks, known, 4)).toMatchObject({ overflow: 0 });
    const over = planLookups(tasks, known, 3);
    expect(over.overflow).toBe(1);
    expect(over.targets.map((t) => t.ref.number)).toEqual([1, 2, 3]);
  });

  it('Issue と PR を合わせて上限を数える', () => {
    const plan = planLookups(
      [
        { id: 1, issue: ref(1), pr: ref(2) },
        { id: 2, issue: ref(3), pr: ref(4) },
      ],
      { openIssues: none, openPrs: none, issueRepos: allRepos, prRepos: allRepos },
      3,
    );
    expect(plan.targets).toHaveLength(3);
    expect(plan.overflow).toBe(1);
  });
});

describe('isCardMergeable', () => {
  it('closing PR か open の紐づけ PR がマージ可能なら true', () => {
    const t = (pr: LinkedPrView | null): TaskView => ({
      id: 1,
      memo: '',
      urls: [],
      dependencies: [],
      issueRef: null,
      issue: null,
      prRef: null,
      pr,
      unknown: false,
      computedStage: null,
      conflict: false,
      completable: false,
    });
    expect(isCardMergeable({ prs: [prView(1)], task: t(null) })).toBe(true);
    expect(isCardMergeable({ prs: [], task: t(linkedPr(2)) })).toBe(true);
    expect(
      isCardMergeable({ prs: [], task: t(linkedPr(2, { state: 'MERGED', ready: false })) }),
    ).toBe(false);
    expect(isCardMergeable({ prs: [], task: t(null) })).toBe(false);
  });
});

describe('stageOf', () => {
  it('null（計算ステージなし）と未登録（unknown）を区別する', () => {
    const m = new Map<number, 'ready' | null>([
      [1, null],
      [2, 'ready'],
    ]);
    expect(stageOf(m, 1)).toBeNull();
    expect(stageOf(m, 2)).toBe('ready');
    expect(stageOf(m, 3)).toBe('unknown');
  });
});

// ADR-0069
describe('isStage', () => {
  it('5 値だけ true', () => {
    expect(isStage('mergeWait')).toBe(true);
    expect(isStage('done')).toBe(false);
    expect(isStage(1)).toBe(false);
  });
});

// ADR-0034
describe('stageMismatchMessage', () => {
  const code = ['backlog', 'ready', 'inProgress', 'mergeWait', 'releaseWait'];

  it('一致なら null（並びが違っても一致）', () => {
    expect(stageMismatchMessage(code, code)).toBeNull();
    expect(stageMismatchMessage(code, [...code].reverse())).toBeNull();
  });

  it('DB に足りないとき、DB に無い値を出す', () => {
    const msg = stageMismatchMessage(code, ['backlog', 'ready', 'inProgress', 'mergeWait']);
    expect(msg).toBe('DB のステージ一覧がアプリと一致しません\nDB に無い: releaseWait');
  });

  it('DB に余計なものがあるとき、アプリに無い値を名前順で出す', () => {
    const msg = stageMismatchMessage(code, [...code, 'zeta', 'alpha']);
    expect(msg).toBe('DB のステージ一覧がアプリと一致しません\nアプリに無い: alpha, zeta');
  });

  it('両方あるとき、2 行とも出す', () => {
    const msg = stageMismatchMessage(code, ['backlog', 'ready', 'inProgress', 'mergeWait', 'old']);
    expect(msg).toBe(
      'DB のステージ一覧がアプリと一致しません\nDB に無い: releaseWait\nアプリに無い: old',
    );
  });
});

// ADR-0043
describe('buildBoard', () => {
  const emptyMaps = {
    linkedIssues: new Map<string, LinkedIssueView>(),
    linkedPrs: new Map<string, LinkedPrView>(),
  };

  it('タスクの関連リンクを TaskView.urls にそのまま渡す', () => {
    const urls = [
      { id: 1, url: 'https://a.example/', label: 'A' },
      { id: 2, url: 'https://b.example/', label: '' },
    ];
    const cards = buildBoard({
      issues: [],
      tasks: [task(7, { urls }), task(8)],
      ...emptyMaps,
      computed: new Map(),
    });
    expect(cards.find((c) => c.task.id === 7)?.task.urls).toEqual(urls);
    expect(cards.find((c) => c.task.id === 8)?.task.urls).toEqual([]);
  });

  it('依存関係を TaskView に渡し、待ちの相手があるカードだけをブロック中にする', () => {
    const waiting = { id: 9, title: 'a', stage: 'inProgress', doneAt: null } as const;
    const released = { id: 9, title: 'a', stage: 'releaseWait', doneAt: null } as const;
    const cards = buildBoard({
      issues: [],
      tasks: [task(1), task(2), task(3)],
      ...emptyMaps,
      computed: new Map(),
      dependencies: new Map([
        [1, [waiting]],
        [2, [released]],
      ]),
    });
    expect(cards.map((c) => c.blocked)).toEqual([true, false, false]);
    expect(cards[0]?.task.dependencies).toEqual([waiting]);
    expect(cards[2]?.task.dependencies).toEqual([]);
  });

  // ADR-0007
  it('Issue を紐づけたタスクのカードに、Issue の情報（ラベル・担当者・PR・ゴール）と aliasKeys が載る', () => {
    const issue = issueCard(1, {
      labels: ['bug'],
      assignees: ['me'],
      prs: [prView(10)],
      goal: 'goal',
      stage: 'mergeWait',
    });
    const cards = buildBoard({
      issues: [issue],
      tasks: [task(7, { issue: ref(1), stage: 'inProgress', title: 'my task' })],
      ...emptyMaps,
      linkedIssues: new Map([[`${REPO}#1`, linkedIssue(1)]]),
      computed: new Map([[7, 'mergeWait']]),
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      key: 'task:7',
      aliasKeys: [`${REPO}#1`],
      repo: REPO,
      number: 1,
      title: 'my task',
      stage: 'inProgress',
      labels: ['bug'],
      assignees: ['me'],
      goal: 'goal',
    });
    expect(cards[0]?.prs.map((p) => p.number)).toEqual([10]);
    expect(cards[0]?.task.conflict).toBe(true);
    expect(cards[0]?.task.computedStage).toBe('mergeWait');
  });

  it('タスクになっていない Issue はカードにならない', () => {
    const cards = buildBoard({
      issues: [issueCard(1), issueCard(2)],
      tasks: [task(7, { issue: ref(1) })],
      ...emptyMaps,
      computed: new Map([[7, 'ready']]),
    });
    expect(cards.map((c) => c.key)).toEqual(['task:7']);
  });

  it('Issue のないタスクは repo / number / url が null のカードになり、Issue はカードにならない', () => {
    const cards = buildBoard({
      issues: [issueCard(1)],
      tasks: [task(3)],
      ...emptyMaps,
      computed: new Map([[3, null]]),
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ repo: null, number: null, url: null, key: 'task:3' });
    expect(cards[0]?.task.unknown).toBe(false);
  });

  it('紐づけ Issue が open 一覧に無ければ、Issue の情報も aliasKeys も無い', () => {
    const cards = buildBoard({
      issues: [issueCard(1, { labels: ['bug'] })],
      tasks: [task(3, { issue: ref(99) })],
      ...emptyMaps,
      computed: new Map([[3, 'unknown']]),
    });
    expect(cards).toHaveLength(1);
    const t = cards[0];
    expect(t?.task.unknown).toBe(true);
    expect(t?.aliasKeys).toEqual([]);
    expect(t?.labels).toEqual([]);
    expect(t?.url).toBe(`https://github.com/${REPO}/issues/99`);
  });

  // ADR-0007, ADR-0008
  it('計算結果が無いタスクは unknown 扱い', () => {
    const cards = buildBoard({
      issues: [],
      tasks: [task(1)],
      ...emptyMaps,
      computed: new Map(),
    });
    expect(cards[0]?.task.unknown).toBe(true);
    expect(cards[0]?.task.conflict).toBe(false);
  });

  it('紐づけ PR が closing PR にも入っていれば prs から除く', () => {
    const cards = buildBoard({
      issues: [issueCard(1, { prs: [prView(9), prView(10)] })],
      tasks: [task(1, { issue: ref(1), pr: ref(9) })],
      linkedIssues: new Map([[`${REPO}#1`, linkedIssue(1)]]),
      linkedPrs: new Map([[`${REPO}#9`, linkedPr(9)]]),
      computed: new Map([[1, 'mergeWait']]),
    });
    expect(cards[0]?.prs.map((p) => p.number)).toEqual([10]);
    expect(cards[0]?.task.pr?.number).toBe(9);
  });

  // ADR-0067
  it('completable / 状態を持つ', () => {
    const cards = buildBoard({
      issues: [],
      tasks: [task(1, { issue: ref(1) })],
      linkedIssues: new Map([[`${REPO}#1`, linkedIssue(1, { state: 'CLOSED' })]]),
      linkedPrs: new Map(),
      computed: new Map([[1, null]]),
    });
    expect(cards[0]?.task.completable).toBe(true);
    expect(cards[0]?.task.issue?.state).toBe('CLOSED');
  });

  it('並び順: ステージ → マージ可能 → リポジトリ → 番号。Issue のないタスクは同じ区分の最後で id 順', () => {
    const cards = buildBoard({
      issues: [
        issueCard(5),
        issueCard(2),
        issueCard(9, { prs: [prView(30)] }),
        issueCard(1, { key: 'me/aaa#1', repo: 'me/aaa' }),
        issueCard(8),
      ],
      tasks: [
        task(1, { issue: ref(5) }),
        task(2, { issue: ref(2) }),
        task(3, { issue: ref(9) }),
        task(4, { issue: ref(1, 'me/aaa') }),
        task(5, { issue: ref(8), stage: 'backlog' }),
        task(20),
        task(10),
        task(11, { stage: 'backlog' }),
      ],
      ...emptyMaps,
      computed: new Map(),
    });
    const order = cards.map((c) => c.key);
    // バックログが先。その中では Issue のあるタスクの後ろに Issue のないタスク
    expect(order.slice(0, 2)).toEqual(['task:5', 'task:11']);
    // 着手前の中: マージ可能 → リポジトリ → 番号 → Issue のないタスク（id 順）
    expect(order.slice(2)).toEqual(['task:3', 'task:4', 'task:2', 'task:1', 'task:10', 'task:20']);
  });

  it('紐づけ PR がマージ可能なタスクは、同じステージで先に並ぶ', () => {
    const cards = buildBoard({
      issues: [issueCard(1)],
      tasks: [task(5, { pr: ref(9) })],
      linkedIssues: new Map(),
      linkedPrs: new Map([[`${REPO}#9`, linkedPr(9)]]),
      computed: new Map([[5, 'mergeWait']]),
    });
    expect(cards[0]?.key).toBe('task:5');
  });
});
