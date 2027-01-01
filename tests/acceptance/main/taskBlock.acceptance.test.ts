// 受け入れテスト: タスクの依存関係の登録・解除（docs/task-block/acceptance.md の AC-1〜AC-6・AC-8・AC-16）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  openDatabase,
  openProjectStore,
  openTaskStore,
  type Db,
  type TaskStore,
} from '../../../src/main/db';
import { buildBoard } from '../../../src/shared/task';

const SKILL_PATH = path.resolve(__dirname, '../../../resources/skills/naniyaru/SKILL.md');

let dir: string;
let db: Db;
let extraDbs: Db[];
let tasks: TaskStore;
let p1: number;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-task-block-ac-'));
  extraDbs = [];
  db = openDatabase(dir);
  tasks = openTaskStore(db);
  p1 = createProject('alpha');
});

afterEach((): void => {
  for (const d of extraDbs) d.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function createProject(name: string): number {
  const res = openProjectStore(db).create(name, ['acme/' + name]);
  if (!res.ok) throw new Error(res.reason);
  return res.id;
}

function reopen(): void {
  db.close();
  db = openDatabase(dir);
  tasks = openTaskStore(db);
}

function dependencyIds(taskId: number, store: TaskStore = tasks): number[] {
  return (store.listDependencies(p1).get(taskId) ?? []).map((d) => d.id);
}

/** DB に残っている依存関係の行（完了済みのタスクの分も含む） */
function rows(target: Db = db): number[][] {
  return target
    .prepare<[], { a: number; b: number }>(
      'SELECT task_id AS a, depends_on_task_id AS b FROM task_dependencies ORDER BY a, b',
    )
    .all()
    .map((r) => [r.a, r.b]);
}

function expectRejected(res: { ok: true } | { ok: false; reason: string }): void {
  expect(res).toEqual({ ok: false, reason: expect.stringMatching(/\S/) });
}

describe('タスクの依存関係の登録・解除（受け入れ）', () => {
  // ADR-0075
  it('AC-1: 何件でも登録・解除でき、開き直しても残る', () => {
    const a = tasks.create(p1, 'A');
    const b = tasks.create(p1, 'B');
    const c = tasks.create(p1, 'C');
    const x = tasks.create(createProject('beta'), 'X');
    tasks.setStage(p1, c, 'releaseWait');

    expect(tasks.addDependency(p1, a, c)).toEqual({ ok: true });
    expect(tasks.addDependency(p1, a, b)).toEqual({ ok: true });
    reopen();
    expect([...tasks.listDependencies(p1)]).toEqual([
      [
        a,
        [
          { id: b, title: 'B', stage: 'backlog', doneAt: null },
          { id: c, title: 'C', stage: 'releaseWait', doneAt: null },
        ],
      ],
    ]);

    expect(tasks.removeDependency(p1, a, b)).toEqual({ ok: true });
    expect(dependencyIds(a)).toEqual([c]);
    for (const other of [b, a, x, 9999]) {
      expect(tasks.removeDependency(p1, a, other)).toEqual({ ok: true });
    }
    expect(rows()).toEqual([[a, c]]);
  });

  // ADR-0075
  it('AC-2: 自分自身・別プロジェクト・登録済み・存在しない相手は拒否する', () => {
    const a = tasks.create(p1, 'A');
    const b = tasks.create(p1, 'B');
    const x = tasks.create(createProject('beta'), 'X');
    expect(tasks.addDependency(p1, a, b)).toEqual({ ok: true });

    for (const other of [a, x, b, 9999]) expectRejected(tasks.addDependency(p1, a, other));
    expect(rows()).toEqual([[a, b]]);
  });

  // ADR-0075
  it('AC-3: 循環は何段先でも、完了済みのタスクを通っても拒否する', () => {
    const a = tasks.create(p1, 'A');
    const b = tasks.create(p1, 'B');
    const c = tasks.create(p1, 'C');
    const d = tasks.create(p1, 'D');
    expect(tasks.addDependency(p1, a, b)).toEqual({ ok: true });
    expect(tasks.addDependency(p1, b, c)).toEqual({ ok: true });
    expect(tasks.addDependency(p1, c, d)).toEqual({ ok: true });
    const before = rows();

    expectRejected(tasks.addDependency(p1, b, a));
    expectRejected(tasks.addDependency(p1, d, a));
    tasks.complete(p1, b);
    expectRejected(tasks.addDependency(p1, d, a));
    expect(rows()).toEqual(before);

    expect(tasks.addDependency(p1, a, d)).toEqual({ ok: true });
  });

  // ADR-0075
  it('AC-4: 別の接続で登録された依存関係も見て、循環を拒否する', () => {
    const a = tasks.create(p1, 'A');
    const b = tasks.create(p1, 'B');
    const otherDb = openDatabase(dir);
    extraDbs.push(otherDb);
    const otherTasks = openTaskStore(otherDb);
    expect(otherTasks.listDependencies(p1).size).toBe(0);

    expect(tasks.addDependency(p1, a, b)).toEqual({ ok: true });
    expectRejected(otherTasks.addDependency(p1, b, a));
    expect(rows()).toEqual([[a, b]]);
    expect(rows(otherDb)).toEqual([[a, b]]);
  });

  // ADR-0075
  it('AC-5: 完了済みのタスクは相手にできるが、自身の依存関係は変えられない', () => {
    const a = tasks.create(p1, 'A');
    const b = tasks.create(p1, 'B');
    const e = tasks.create(p1, 'E');
    const f = tasks.create(p1, 'F');
    expect(tasks.addDependency(p1, e, b)).toEqual({ ok: true });
    tasks.complete(p1, e);

    // (a)
    expect(tasks.addDependency(p1, a, e)).toEqual({ ok: true });
    expect(tasks.listDependencies(p1).get(a)).toEqual([
      { id: e, title: 'E', stage: 'backlog', doneAt: expect.stringMatching(/^\d{4}-/) },
    ]);

    // (b)
    expect(tasks.addDependency(p1, a, b)).toEqual({ ok: true });
    tasks.complete(p1, b);
    expect(dependencyIds(a)).toEqual([b, e]);
    expect(tasks.removeDependency(p1, a, b)).toEqual({ ok: true });
    expect(dependencyIds(a)).toEqual([e]);

    // (c)
    expectRejected(tasks.addDependency(p1, e, f));
    expectRejected(tasks.removeDependency(p1, e, b));
    expect(rows()).toEqual([
      [a, e],
      [e, b],
    ]);
  });

  it('AC-6: 版 4 の DB をそのまま使え、タスクのほかのデータは変わらない', () => {
    const a = tasks.create(p1, 'A');
    const b = tasks.create(p1, 'B');
    tasks.setMemo(p1, a, 'メモ');
    expect(tasks.addUrl(p1, a, 'https://example.com/spec', '仕様')).toEqual({ ok: true });
    expect(tasks.linkIssue(p1, a, { repo: 'acme/alpha', number: 1 })).toEqual({ ok: true });
    const before = tasks.list(p1);
    expect(before[0]).toMatchObject({ memo: 'メモ', issue: { number: 1 }, urls: [{}] });

    reopen();
    expect(tasks.addDependency(p1, a, b)).toEqual({ ok: true });
    expect(tasks.list(p1)).toEqual(before);
    expect(tasks.removeDependency(p1, a, b)).toEqual({ ok: true });
    expect(tasks.list(p1)).toEqual(before);
    expect(db.pragma('user_version', { simple: true })).toBe(4);
  });

  // ADR-0074
  it('AC-8: 相手が「リリース待ち」に入ると外れ、前の列に戻るとまたブロック中になる', () => {
    const a = tasks.create(p1, 'A');
    const b = tasks.create(p1, 'B');
    tasks.setStage(p1, b, 'inProgress');
    expect(tasks.addDependency(p1, a, b)).toEqual({ ok: true });

    const cardA = (): { blocked: boolean; stage: string } | undefined => {
      const card = buildBoard({
        issues: [],
        tasks: tasks.list(p1),
        linkedIssues: new Map(),
        linkedPrs: new Map(),
        computed: new Map([
          [a, null],
          [b, null],
        ]),
        dependencies: tasks.listDependencies(p1),
      }).find((c) => c.task.id === a);
      return card && { blocked: card.blocked, stage: card.stage };
    };

    expect(cardA()).toEqual({ blocked: true, stage: 'backlog' });
    tasks.setStage(p1, b, 'releaseWait');
    expect(cardA()).toEqual({ blocked: false, stage: 'backlog' });
    tasks.setStage(p1, b, 'inProgress');
    expect(cardA()).toEqual({ blocked: true, stage: 'backlog' });
    expect(rows()).toEqual([[a, b]]);
  });

  it('AC-16: 同梱スキルに 2 つのコマンドが載っていて、150 行以内に収まる', () => {
    const content = fs.readFileSync(SKILL_PATH, 'utf8');
    expect(content).toContain('task add-dependency');
    expect(content).toContain('task remove-dependency');
    expect(content.trimEnd().split('\n').length).toBeLessThanOrEqual(150);
  });
});
