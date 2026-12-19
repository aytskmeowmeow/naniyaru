import { describe, expect, it } from 'vitest';
import {
  buildProjectErrors,
  countOffBoardBlockerCards,
  dedupeRepos,
  markOffBoardBlockers,
  excludeSuppressedRepos,
  filterByRepos,
  findRepoOwner,
  parseOpenProjectIds,
  parseProjectName,
  parseStoredProjectId,
  pickStartupWindows,
  planConfigImport,
  projectDeleteBlockedReason,
  projectDeleteConfirmText,
  remainingSuppressedRepos,
  repoRemovalBlockedReason,
  resolveLastOpenedProject,
  shouldShowProjectsTrayAlert,
  sumReady,
} from './project';
import { newlyReady } from './stage';
import type { BlockerView, Card, Stage } from './types';

function card(key: string, repo: string | null, stage: Stage, kind: Card['kind'] = 'issue'): Card {
  return {
    key,
    kind,
    aliasKeys: [],
    repo,
    number: repo === null ? null : 1,
    title: key,
    url: null,
    task: null,
    stage,
    labels: [],
    assignees: [],
    openBlockers: [],
    blocking: [],
    prs: [],
    goal: null,
    inCycle: false,
    depSource: 'github',
  };
}

// ADR-0016
describe('parseProjectName', () => {
  it('前後の空白を除いて返す', () => {
    expect(parseProjectName('  Alpha  ')).toBe('Alpha');
  });

  it('空・空白だけは null', () => {
    expect(parseProjectName('')).toBeNull();
    expect(parseProjectName('   ')).toBeNull();
  });

  it('50 文字は通り、51 文字は null', () => {
    expect(parseProjectName('a'.repeat(50))).toBe('a'.repeat(50));
    expect(parseProjectName('a'.repeat(51))).toBeNull();
  });

  it('文字数はコードポイントで数える', () => {
    expect(parseProjectName('😀'.repeat(50))).not.toBeNull();
    expect(parseProjectName('😀'.repeat(51))).toBeNull();
  });

  it('大文字小文字は変えない', () => {
    expect(parseProjectName('Alpha')).toBe('Alpha');
  });
});

describe('dedupeRepos', () => {
  it('大文字小文字違いの重複を除き、先の表記を残す', () => {
    expect(dedupeRepos(['Me/App', 'me/app', 'me/api', 'ME/API'])).toEqual(['Me/App', 'me/api']);
  });

  it('重複が無ければそのまま、空なら空', () => {
    expect(dedupeRepos(['a/b', 'c/d'])).toEqual(['a/b', 'c/d']);
    expect(dedupeRepos([])).toEqual([]);
  });
});

// ADR-0014
describe('planConfigImport', () => {
  it('取り込み済みなら skip', () => {
    expect(planConfigImport({ projectCount: 0, imported: true, configRepos: ['a/b'] })).toBe(
      'skip',
    );
  });

  it('プロジェクトが 1 件以上なら markOnly', () => {
    expect(planConfigImport({ projectCount: 1, imported: false, configRepos: ['a/b'] })).toBe(
      'markOnly',
    );
  });

  it('0 件で configRepos が空なら skip（markOnly ではない）', () => {
    expect(planConfigImport({ projectCount: 0, imported: false, configRepos: [] })).toBe('skip');
  });

  it('0 件で configRepos があれば import', () => {
    expect(planConfigImport({ projectCount: 0, imported: false, configRepos: ['a/b'] })).toBe(
      'import',
    );
  });
});

// ADR-0026
describe('parseOpenProjectIds', () => {
  it('JSON 配列の正の整数を返す', () => {
    expect(parseOpenProjectIds('[3,1,2]')).toEqual([3, 1, 2]);
  });

  it('null・壊れた JSON・配列でないものは空', () => {
    expect(parseOpenProjectIds(null)).toEqual([]);
    expect(parseOpenProjectIds('{')).toEqual([]);
    expect(parseOpenProjectIds('{"a":1}')).toEqual([]);
  });

  it('不正な要素と重複を除く', () => {
    expect(parseOpenProjectIds('[1,"2",0,-1,1.5,null,1,4]')).toEqual([1, 4]);
  });
});

describe('拒否理由の文言', () => {
  // ADR-0019
  it('repoRemovalBlockedReason は件数を含む', () => {
    expect(repoRemovalBlockedReason(2)).toContain('2 件');
  });

  // ADR-0020
  it('projectDeleteBlockedReason は件数を含む', () => {
    expect(projectDeleteBlockedReason(3)).toContain('3 件');
  });
});

describe('parseStoredProjectId', () => {
  it('正の整数の文字列なら数値', () => {
    expect(parseStoredProjectId('3')).toBe(3);
  });

  it('null・0・負・小数・数字以外は null', () => {
    expect(parseStoredProjectId(null)).toBeNull();
    expect(parseStoredProjectId('0')).toBeNull();
    expect(parseStoredProjectId('-1')).toBeNull();
    expect(parseStoredProjectId('1.5')).toBeNull();
    expect(parseStoredProjectId('abc')).toBeNull();
    expect(parseStoredProjectId('')).toBeNull();
    expect(parseStoredProjectId('99999999999999999999')).toBeNull();
  });
});

// ADR-0026
describe('resolveLastOpenedProject', () => {
  it('今あるプロジェクトならそれ', () => {
    expect(resolveLastOpenedProject([1, 2, 3], 2)).toBe(2);
  });

  it('削除された・未保存ならいちばん古い（id 最小）', () => {
    expect(resolveLastOpenedProject([5, 3, 4], 9)).toBe(3);
    expect(resolveLastOpenedProject([5, 3, 4], null)).toBe(3);
  });

  it('0 件なら null', () => {
    expect(resolveLastOpenedProject([], 1)).toBeNull();
  });
});

// ADR-0026
describe('pickStartupWindows', () => {
  // ADR-0021
  it('プロジェクト 0 件なら作成画面', () => {
    expect(
      pickStartupWindows({ projectIds: [], openProjectIds: [1], lastOpenedProjectId: 1 }),
    ).toEqual({ kind: 'create' });
  });

  it('前回表示していたプロジェクトのうち、今あるものを全部開く', () => {
    expect(
      pickStartupWindows({
        projectIds: [1, 2, 3],
        openProjectIds: [3, 9, 1],
        lastOpenedProjectId: 2,
      }),
    ).toEqual({ kind: 'projects', ids: [3, 1] });
  });

  it('表示していたものが無ければ、最後に開いたプロジェクトを 1 枚', () => {
    expect(
      pickStartupWindows({ projectIds: [1, 2], openProjectIds: [], lastOpenedProjectId: 2 }),
    ).toEqual({ kind: 'projects', ids: [2] });
  });

  it('最後に開いたプロジェクトが削除されていれば、いちばん古いプロジェクト', () => {
    expect(
      pickStartupWindows({ projectIds: [4, 2], openProjectIds: [7], lastOpenedProjectId: 7 }),
    ).toEqual({ kind: 'projects', ids: [2] });
  });
});

// ADR-0020
describe('projectDeleteConfirmText', () => {
  it('プロジェクト名と完了済みタスクの件数を含む', () => {
    const t = projectDeleteConfirmText('Alpha', 4);
    expect(t.message).toContain('Alpha');
    expect(t.detail).toContain('4 件');
  });

  it('0 件でも件数を出す', () => {
    expect(projectDeleteConfirmText('Alpha', 0).detail).toContain('0 件');
  });
});

describe('filterByRepos', () => {
  it('repos に入っているリポジトリだけを残す（大文字小文字を区別しない）', () => {
    const items = [{ repo: 'Me/App' }, { repo: 'me/api' }, { repo: 'other/x' }];
    expect(filterByRepos(items, ['me/app', 'ME/API'])).toEqual([
      { repo: 'Me/App' },
      { repo: 'me/api' },
    ]);
  });

  it('repos が空なら空', () => {
    expect(filterByRepos([{ repo: 'a/b' }], [])).toEqual([]);
  });
});

// ADR-0017
describe('findRepoOwner', () => {
  const projects = [
    { id: 1, name: 'A', repos: ['Me/App'] },
    { id: 2, name: 'B', repos: ['me/api'] },
  ];

  it('そのリポジトリが入っているプロジェクトを返す（大文字小文字を区別しない）', () => {
    expect(findRepoOwner(projects, 'me/app')?.name).toBe('A');
    expect(findRepoOwner(projects, 'ME/API')?.name).toBe('B');
  });

  it('どこにも無ければ null', () => {
    expect(findRepoOwner(projects, 'me/other')).toBeNull();
  });
});

// ADR-0024
describe('excludeSuppressedRepos', () => {
  it('抑止中のリポジトリのカードだけを除く（大文字小文字を区別しない）', () => {
    const cards = [
      card('me/app#1', 'me/app', 'ready'),
      card('me/new#1', 'me/new', 'ready'),
      card('task:1', null, 'ready', 'task'),
    ];
    const out = excludeSuppressedRepos(cards, new Set(['Me/New']));
    expect(out.map((c) => c.key)).toEqual(['me/app#1', 'task:1']);
  });

  it('抑止が空ならそのまま', () => {
    const cards = [card('me/app#1', 'me/app', 'ready')];
    expect(excludeSuppressedRepos(cards, new Set())).toEqual(cards);
  });

  it('抑止した回の ready カードも prevReadyKeys に入れれば、次の回に通知されない', () => {
    const suppress = new Set(['me/new']);
    const round1 = [card('me/app#1', 'me/app', 'waiting'), card('me/new#1', 'me/new', 'ready')];
    // 1 回目（2 回目以降の取得）: 抑止したリポジトリのカードは通知候補から除く
    const prev0 = new Set<string>();
    expect(newlyReady(prev0, excludeSuppressedRepos(round1, suppress))).toEqual([]);
    // prevReadyKeys は抑止したものを含む全カードから作る
    const prev1 = new Set(round1.filter((c) => c.stage === 'ready').map((c) => c.key));
    // 2 回目: 抑止は解除済み。前回から ready だった me/new#1 は通知されず、新しく ready の me/app#1 だけ
    const round2 = [card('me/app#1', 'me/app', 'ready'), card('me/new#1', 'me/new', 'ready')];
    expect(newlyReady(prev1, excludeSuppressedRepos(round2, new Set())).map((c) => c.key)).toEqual([
      'me/app#1',
    ]);
  });
});

// ADR-0024
describe('remainingSuppressedRepos', () => {
  it('その回に渡し、Issue 一覧の取得に成功したリポジトリだけを外す', () => {
    const out = remainingSuppressedRepos(new Set(['me/a', 'me/b']), ['me/a', 'me/b'], ['me/a']);
    expect([...out]).toEqual(['me/b']);
  });

  it('取得中に追加された（その回に渡していない）リポジトリは残す', () => {
    const out = remainingSuppressedRepos(new Set(['me/new']), ['me/app'], ['me/app']);
    expect([...out]).toEqual(['me/new']);
  });

  it('大文字小文字を区別しない', () => {
    const out = remainingSuppressedRepos(new Set(['Me/App']), ['me/app'], ['ME/APP']);
    expect(out.size).toBe(0);
  });
});

// ADR-0023
describe('sumReady', () => {
  it('全プロジェクトの着手可能を合計する', () => {
    expect(
      sumReady([
        { cards: [card('a#1', 'a/a', 'ready'), card('a#2', 'a/a', 'waiting')] },
        { cards: [card('b#1', 'b/b', 'ready'), card('task:1', null, 'ready', 'task')] },
      ]),
    ).toBe(3);
  });

  it('プロジェクトが無ければ 0', () => {
    expect(sumReady([])).toBe(0);
  });
});

// ADR-0029
describe('shouldShowProjectsTrayAlert', () => {
  const issueCard = card('me/app#1', 'me/app', 'ready');
  const taskCard = card('task:1', null, 'ready', 'task');

  it('エラーがあり GitHub のカードが 0 枚のプロジェクトが 1 つでもあれば真', () => {
    expect(
      shouldShowProjectsTrayAlert(
        [
          { errorCount: 0, cards: [issueCard] },
          { errorCount: 1, cards: [taskCard] },
        ],
        0,
      ),
    ).toBe(true);
  });

  it('全プロジェクトに GitHub のカードがあれば、エラーがあっても偽', () => {
    expect(
      shouldShowProjectsTrayAlert(
        [
          { errorCount: 2, cards: [issueCard] },
          { errorCount: 1, cards: [issueCard] },
        ],
        0,
      ),
    ).toBe(false);
  });

  it('1 件以上あるときは、全体のエラー件数だけでは真にならない', () => {
    expect(shouldShowProjectsTrayAlert([{ errorCount: 0, cards: [] }], 2)).toBe(false);
  });

  it('プロジェクト 0 件で全体のエラーがあれば真、無ければ偽（ADR-0029）', () => {
    expect(shouldShowProjectsTrayAlert([], 1)).toBe(true);
    expect(shouldShowProjectsTrayAlert([], 0)).toBe(false);
  });
});

function withBlockers(base: Card, blockers: BlockerView[]): Card {
  return { ...base, openBlockers: blockers };
}

function blockerOf(repo: string, number: number, place: BlockerView['place']): BlockerView {
  return { key: `${repo}#${number}`, repo, number, title: null, place };
}

// ADR-0030
describe('markOffBoardBlockers', () => {
  const base = card('me/app#1', 'me/app', 'waiting');

  it('プロジェクトに無いリポジトリの external を offBoard にする', () => {
    const [out] = markOffBoardBlockers(
      [withBlockers(base, [blockerOf('other/x', 5, 'external')])],
      ['me/app'],
    );
    expect(out?.openBlockers[0]?.place).toBe('offBoard');
  });

  it('プロジェクトのリポジトリにある external（100 件超で漏れたもの）は external のまま', () => {
    const [out] = markOffBoardBlockers(
      [withBlockers(base, [blockerOf('me/app', 150, 'external')])],
      ['me/app'],
    );
    expect(out?.openBlockers[0]?.place).toBe('external');
  });

  it('大文字小文字だけ違うリポジトリは offBoard にならない', () => {
    const [out] = markOffBoardBlockers(
      [withBlockers(base, [blockerOf('Me/App', 150, 'external')])],
      ['me/app'],
    );
    expect(out?.openBlockers[0]?.place).toBe('external');
  });

  it('external 以外（ステージ・unknown・closed）は変えない', () => {
    const blockers = [
      blockerOf('other/x', 1, 'ready'),
      blockerOf('other/x', 2, 'unknown'),
      blockerOf('other/x', 3, 'closed'),
    ];
    const [out] = markOffBoardBlockers([withBlockers(base, blockers)], ['me/app']);
    expect(out?.openBlockers.map((b) => b.place)).toEqual(['ready', 'unknown', 'closed']);
  });

  it('入力のカードを書き換えない', () => {
    const input = withBlockers(base, [blockerOf('other/x', 5, 'external')]);
    markOffBoardBlockers([input], ['me/app']);
    expect(input.openBlockers[0]?.place).toBe('external');
  });
});

// ADR-0030
describe('countOffBoardBlockerCards', () => {
  const base = card('me/app#1', 'me/app', 'waiting');

  it('offBoard のブロッカーを持つカードの枚数を数える（1 枚に複数あっても 1）', () => {
    const cards = [
      withBlockers(base, [blockerOf('o/x', 1, 'offBoard'), blockerOf('o/x', 2, 'offBoard')]),
      withBlockers(base, [blockerOf('o/x', 3, 'external')]),
      base,
      withBlockers(base, [blockerOf('o/x', 4, 'offBoard')]),
    ];
    expect(countOffBoardBlockerCards(cards)).toBe(2);
  });

  it('0 枚なら 0', () => {
    expect(countOffBoardBlockerCards([])).toBe(0);
  });
});

// ADR-0030
describe('buildProjectErrors', () => {
  const input = { statusError: null, fetchErrors: [], conflictCount: 0, lookupOverflow: 0 };
  const offCard = withBlockers(card('me/app#1', 'me/app', 'waiting'), [
    blockerOf('o/x', 1, 'offBoard'),
  ]);

  it('ボード外のブロッカーのあるカードの件数をエラー欄に足す', () => {
    expect(buildProjectErrors(input, [offCard, offCard])).toEqual([
      { repo: null, message: 'ボード外のブロッカーがあるカードが 2 件あります。' },
    ]);
  });

  it('既存のエラーの後ろに足す', () => {
    const errors = buildProjectErrors({ ...input, conflictCount: 1 }, [offCard]);
    expect(errors).toHaveLength(2);
    expect(errors[1]?.message).toContain('1 件');
  });

  it('ボード外のブロッカーが無ければ足さない', () => {
    expect(buildProjectErrors(input, [card('me/app#1', 'me/app', 'ready')])).toEqual([]);
  });

  it('致命的エラーの回は件数を足さず、そのエラーだけを返す', () => {
    const statusError = { repo: null, message: 'gh が未ログイン' };
    expect(buildProjectErrors({ ...input, statusError }, [offCard])).toEqual([statusError]);
  });
});

// ADR-0029, ADR-0030
describe('shouldShowProjectsTrayAlert（ボード外のブロッカー）', () => {
  it('GitHub のカードがあっても、ボード外のブロッカーのカードがあれば真', () => {
    const off = withBlockers(card('me/app#1', 'me/app', 'waiting'), [
      blockerOf('o/x', 1, 'offBoard'),
    ]);
    expect(shouldShowProjectsTrayAlert([{ errorCount: 1, cards: [off] }], 0)).toBe(true);
  });

  it('external のブロッカーだけなら偽', () => {
    const ext = withBlockers(card('me/app#1', 'me/app', 'waiting'), [
      blockerOf('me/app', 150, 'external'),
    ]);
    expect(shouldShowProjectsTrayAlert([{ errorCount: 1, cards: [ext] }], 0)).toBe(false);
  });
});
