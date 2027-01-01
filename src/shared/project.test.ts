import { describe, expect, it } from 'vitest';
import {
  dedupeRepos,
  filterByRepos,
  findRepoOwner,
  parseOpenProjectIds,
  parseProjectName,
  parseStoredProjectId,
  pickStartupWindows,
  planConfigImport,
  projectDeleteBlockedReason,
  projectDeleteConfirmText,
  repoRemovalBlockedReason,
  resolveLastOpenedProject,
  shouldShowProjectsTrayAlert,
  sumReady,
} from './project';
import type { Card, Stage } from './types';

function card(key: string, repo: string | null, stage: Stage): Card {
  return {
    key,
    aliasKeys: [],
    repo,
    number: repo === null ? null : 1,
    title: key,
    url: null,
    task: {
      id: 1,
      memo: '',
      urls: [],
      dependencies: [],
      issueRef: null,
      issue: null,
      prRef: null,
      pr: null,
      unknown: false,
      computedStage: null,
      conflict: false,
      completable: false,
    },
    stage,
    blocked: false,
    labels: [],
    assignees: [],
    prs: [],
    goal: null,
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

// ADR-0023
describe('sumReady', () => {
  it('全プロジェクトの着手前を合計する（バックログは含めない）', () => {
    expect(
      sumReady([
        { cards: [card('a#1', 'a/a', 'ready'), card('a#2', 'a/a', 'backlog')] },
        { cards: [card('b#1', 'b/b', 'ready'), card('task:1', null, 'ready')] },
      ]),
    ).toBe(3);
  });

  it('プロジェクトが無ければ 0', () => {
    expect(sumReady([])).toBe(0);
  });

  it('ブロック中の着手前は数えない', () => {
    const cards = [card('task:1', null, 'ready'), { stage: 'ready', blocked: true } as const];
    expect(sumReady([{ cards }])).toBe(1);
  });
});

// ADR-0071
describe('shouldShowProjectsTrayAlert', () => {
  it('gh での取得が失敗したプロジェクトが 1 つでもあれば真', () => {
    expect(shouldShowProjectsTrayAlert([{ fetchFailed: false }, { fetchFailed: true }], 0)).toBe(
      true,
    );
  });

  it('取得の失敗が無ければ偽（警告だけでは出さない）', () => {
    expect(shouldShowProjectsTrayAlert([{ fetchFailed: false }, { fetchFailed: false }], 0)).toBe(
      false,
    );
  });

  it('1 件以上あるときは、全体のエラー件数だけでは真にならない', () => {
    expect(shouldShowProjectsTrayAlert([{ fetchFailed: false }], 2)).toBe(false);
  });

  it('プロジェクト 0 件で全体のエラーがあれば真、無ければ偽（ADR-0071）', () => {
    expect(shouldShowProjectsTrayAlert([], 1)).toBe(true);
    expect(shouldShowProjectsTrayAlert([], 0)).toBe(false);
  });
});
