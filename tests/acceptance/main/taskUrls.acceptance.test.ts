// 受け入れテスト: タスクの関連リンクの保存（docs/task-links/acceptance.md の AC-1〜AC-11・AC-22）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  openDatabase,
  openProjectStore,
  openTaskStore,
  type Db,
  type ProjectStore,
  type TaskStore,
} from '../../../src/main/db';

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-task-urls-test-'));
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  db: Db;
  projects: ProjectStore;
  tasks: TaskStore;
  projectId: number;
}

function openFixture(): Fixture {
  const db = openDatabase(dir);
  const projects = openProjectStore(db);
  const tasks = openTaskStore(db);
  const created = projects.create('alpha', []);
  if (!created.ok) throw new Error(created.reason);
  return { db, projects, tasks, projectId: created.id };
}

interface UrlView {
  id: number;
  url: string;
  label: string;
}

/** list に出る、そのタスクの関連リンク。タスクが出なければ例外 */
function urlsOf(tasks: TaskStore, projectId: number, taskId: number): UrlView[] {
  const task = tasks.list(projectId).find((t) => t.id === taskId);
  if (task === undefined) throw new Error(`task ${taskId} is not listed`);
  return task.urls.map((u) => ({ id: u.id, url: u.url, label: u.label }));
}

/** 中身（url と label）だけを追加順に返す */
function contentsOf(tasks: TaskStore, projectId: number, taskId: number): [string, string][] {
  return urlsOf(tasks, projectId, taskId).map((u) => [u.url, u.label]);
}

/** n 件のリンクを足して返す */
function addMany(tasks: TaskStore, projectId: number, taskId: number, n: number): UrlView[] {
  for (let i = 1; i <= n; i++) {
    const r = tasks.addUrl(projectId, taskId, `https://example.com/${taskId}/${i}`, `L${i}`);
    if (!r.ok) throw new Error(r.reason);
  }
  return urlsOf(tasks, projectId, taskId);
}

/** 配列の i 番目。無ければ例外（noUncheckedIndexedAccess のため） */
function at<T>(items: readonly T[], i: number): T {
  const item = items[i];
  if (item === undefined) throw new Error(`no item at ${i}`);
  return item;
}

/** ちょうど len 文字の https: の URL */
function httpsUrlOfLength(len: number): string {
  const prefix = 'https://example.com/';
  return prefix + 'a'.repeat(len - prefix.length);
}

// ADR-0048
describe('関連リンクの保存（受け入れ）', () => {
  it('AC-1: 関連リンクを追加でき、list の urls に追加順で入る', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    expect(tasks.addUrl(projectId, id, 'https://www.notion.so/page-1', '仕様')).toEqual({
      ok: true,
    });
    expect(tasks.addUrl(projectId, id, 'https://example.com/a', '')).toEqual({ ok: true });
    expect(contentsOf(tasks, projectId, id)).toEqual([
      ['https://www.notion.so/page-1', '仕様'],
      ['https://example.com/a', ''],
    ]);
    db.close();
  });

  // ADR-0050・ADR-0051
  it('AC-2: URL とラベルは前後の空白を除いて保存する', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    expect(tasks.addUrl(projectId, id, '  https://example.com/x  ', '  メモ  ')).toEqual({
      ok: true,
    });
    expect(contentsOf(tasks, projectId, id)).toEqual([['https://example.com/x', 'メモ']]);
    db.close();
  });

  // ADR-0050
  it('AC-3: https 以外・解釈できない URL を拒否する', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    for (const url of [
      'http://example.com',
      'ftp://example.com',
      'example.com',
      'https://',
      '',
      '   ',
    ]) {
      expect(tasks.addUrl(projectId, id, url, '').ok, url).toBe(false);
    }
    expect(urlsOf(tasks, projectId, id)).toEqual([]);
    db.close();
  });

  // ADR-0050
  it('AC-4: URL は前後の空白を除いて 2,000 文字まで', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    const max = httpsUrlOfLength(2000);
    const maxPadded = httpsUrlOfLength(2000).replace('aaaa', 'bbbb');
    expect(max.length).toBe(2000);
    expect(tasks.addUrl(projectId, id, max, '')).toEqual({ ok: true });
    expect(tasks.addUrl(projectId, id, `  ${maxPadded}  `, '')).toEqual({ ok: true });
    expect(tasks.addUrl(projectId, id, httpsUrlOfLength(2001), '').ok).toBe(false);
    expect(contentsOf(tasks, projectId, id)).toEqual([
      [max, ''],
      [maxPadded, ''],
    ]);
    db.close();
  });

  // ADR-0051
  it('AC-5: ラベルは前後の空白を除いて 100 文字まで', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    const label100 = 'a'.repeat(100);
    const label100b = 'b'.repeat(100);
    expect(tasks.addUrl(projectId, id, 'https://example.com/a', label100)).toEqual({ ok: true });
    expect(tasks.addUrl(projectId, id, 'https://example.com/a', `  ${label100b}  `)).toEqual({
      ok: true,
    });
    expect(tasks.addUrl(projectId, id, 'https://example.com/a', 'c'.repeat(101)).ok).toBe(false);
    expect(contentsOf(tasks, projectId, id)).toEqual([
      ['https://example.com/a', label100],
      ['https://example.com/a', label100b],
    ]);
    db.close();
  });

  // ADR-0050
  it('AC-6: GitHub の URL と同じ URL の重複を受け付け、紐づけ Issue は変わらない', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    const url = 'https://github.com/owner/repo/issues/1';
    expect(tasks.addUrl(projectId, id, url, '')).toEqual({ ok: true });
    expect(tasks.addUrl(projectId, id, url, '')).toEqual({ ok: true });
    expect(contentsOf(tasks, projectId, id)).toEqual([
      [url, ''],
      [url, ''],
    ]);
    expect(tasks.list(projectId).find((t) => t.id === id)?.issue).toBeNull();
    db.close();
  });

  // ADR-0049
  it('AC-7: 1 タスクに 5 件までで、上限はタスクごと', () => {
    const { db, tasks, projectId } = openFixture();
    const full = tasks.create(projectId, 'full');
    const empty = tasks.create(projectId, 'empty');
    addMany(tasks, projectId, full, 5);
    expect(tasks.addUrl(projectId, full, 'https://example.com/6', '').ok).toBe(false);
    expect(urlsOf(tasks, projectId, full)).toHaveLength(5);
    expect(tasks.addUrl(projectId, empty, 'https://example.com/1', '')).toEqual({ ok: true });
    expect(urlsOf(tasks, projectId, empty)).toHaveLength(1);
    db.close();
  });

  // ADR-0050
  it('AC-8: 関連リンクを編集でき、受け付け条件は追加と同じ', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    const before = addMany(tasks, projectId, id, 5);
    const target = at(before, 2).id;

    expect(tasks.updateUrl(projectId, id, target, '  https://example.com/new  ', '')).toEqual({
      ok: true,
    });
    const expected = before.map((u) =>
      u.id === target ? { id: u.id, url: 'https://example.com/new', label: '' } : u,
    );
    expect(urlsOf(tasks, projectId, id)).toEqual(expected);

    expect(tasks.updateUrl(projectId, id, target, 'http://example.com', '').ok).toBe(false);
    expect(
      tasks.updateUrl(projectId, id, target, 'https://example.com/new', 'x'.repeat(101)).ok,
    ).toBe(false);
    expect(tasks.updateUrl(projectId, id, target, httpsUrlOfLength(2001), '').ok).toBe(false);
    expect(urlsOf(tasks, projectId, id)).toEqual(expected);
    db.close();
  });

  it('AC-9: 関連リンクを削除でき、残りは追加順のまま', () => {
    const { db, tasks, projectId } = openFixture();
    const id = tasks.create(projectId, 't');
    const added = addMany(tasks, projectId, id, 3);
    expect(tasks.removeUrl(projectId, id, at(added, 1).id)).toEqual({ ok: true });
    expect(urlsOf(tasks, projectId, id)).toEqual([at(added, 0), at(added, 2)]);
    db.close();
  });

  // ADR-0048
  it('AC-10: 完了済み・別プロジェクトのタスクは操作できない', () => {
    const { db, projects, tasks, projectId: p } = openFixture();
    const other = projects.create('beta', []);
    if (!other.ok) throw new Error(other.reason);
    const q = other.id;

    const a = tasks.create(p, 'done');
    const aLink = at(addMany(tasks, p, a, 1), 0);
    tasks.complete(p, a);
    const b = tasks.create(p, 'open');
    const bBefore = addMany(tasks, p, b, 1);
    const c = tasks.create(q, 'other project');
    const cBefore = addMany(tasks, q, c, 1);

    const targets: [number, number][] = [
      [a, aLink.id],
      [c, at(cBefore, 0).id],
    ];
    for (const [taskId, linkId] of targets) {
      expect(tasks.addUrl(p, taskId, 'https://example.com/z', '').ok).toBe(false);
      expect(tasks.updateUrl(p, taskId, linkId, 'https://example.com/z', '').ok).toBe(false);
      expect(tasks.removeUrl(p, taskId, linkId).ok).toBe(false);
    }
    expect(urlsOf(tasks, p, b)).toEqual(bBefore);
    expect(urlsOf(tasks, q, c)).toEqual(cBefore);
    db.close();
  });

  // ADR-0052
  it('AC-22: そのタスクに無いリンクの編集は失敗し、削除は成功扱いで何も消さない', () => {
    const { db, tasks, projectId } = openFixture();
    const b = tasks.create(projectId, 'b');
    const d = tasks.create(projectId, 'd');
    const bBefore = addMany(tasks, projectId, b, 2);
    const dBefore = addMany(tasks, projectId, d, 2);
    const missing = Math.max(...[...bBefore, ...dBefore].map((u) => u.id)) + 1000;

    for (const linkId of [at(dBefore, 0).id, missing]) {
      expect(tasks.updateUrl(projectId, b, linkId, 'https://example.com/z', '').ok).toBe(false);
      expect(tasks.removeUrl(projectId, b, linkId)).toEqual({ ok: true });
    }
    expect(urlsOf(tasks, projectId, b)).toEqual(bBefore);
    expect(urlsOf(tasks, projectId, d)).toEqual(dBefore);
    db.close();
  });

  it('AC-11: DB を開き直しても関連リンクが残る', () => {
    const first = openFixture();
    const id = first.tasks.create(first.projectId, 't');
    first.tasks.addUrl(first.projectId, id, 'https://www.notion.so/page-1', '仕様');
    first.tasks.addUrl(first.projectId, id, 'https://example.com/a', '');
    const before = contentsOf(first.tasks, first.projectId, id);
    first.db.close();

    const db = openDatabase(dir);
    const tasks = openTaskStore(db);
    expect(contentsOf(tasks, first.projectId, id)).toEqual(before);
    expect(before).toEqual([
      ['https://www.notion.so/page-1', '仕様'],
      ['https://example.com/a', ''],
    ]);
    db.close();
  });
});
