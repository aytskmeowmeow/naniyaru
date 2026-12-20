import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, openProjectStore, openTaskStore, type Db, type TaskStore } from './db';
import type { TaskUrlRecord } from '../shared/types';

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-task-url-store-'));
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  db: Db;
  tasks: TaskStore;
  projectId: number;
  otherProjectId: number;
}

function openFixture(): Fixture {
  const db = openDatabase(dir);
  const projects = openProjectStore(db);
  const a = projects.create('alpha', ['me/api']);
  const b = projects.create('beta', ['me/web']);
  if (!a.ok || !b.ok) throw new Error('setup failed');
  return { db, tasks: openTaskStore(db), projectId: a.id, otherProjectId: b.id };
}

function urlsOf(f: Fixture, taskId: number): TaskUrlRecord[] {
  const task = f.tasks.list(f.projectId).find((t) => t.id === taskId);
  if (!task) throw new Error('task not found');
  return task.urls;
}

function firstUrl(f: Fixture, taskId: number): TaskUrlRecord {
  const first = urlsOf(f, taskId)[0];
  if (!first) throw new Error('no url');
  return first;
}

// ADR-0048
describe('TaskStore: 関連リンク', () => {
  // ADR-0049・ADR-0050
  describe('addUrl と list の urls', () => {
    it('追加順に並べ、前後の空白を除いて保存する', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      expect(f.tasks.addUrl(f.projectId, id, ' https://a.example/x ', ' A ')).toEqual({ ok: true });
      expect(f.tasks.addUrl(f.projectId, id, 'https://b.example/', '')).toEqual({ ok: true });
      expect(urlsOf(f, id).map((u) => [u.url, u.label])).toEqual([
        ['https://a.example/x', 'A'],
        ['https://b.example/', ''],
      ]);
      f.db.close();
    });

    it('リンクが無いタスクの urls は空', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      expect(urlsOf(f, id)).toEqual([]);
      f.db.close();
    });

    it('同じ URL の重複も受け付ける', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      expect(f.tasks.addUrl(f.projectId, id, 'https://a.example/', '').ok).toBe(true);
      expect(f.tasks.addUrl(f.projectId, id, 'https://a.example/', '').ok).toBe(true);
      expect(urlsOf(f, id)).toHaveLength(2);
      f.db.close();
    });

    it('受け付けない入力は保存せず失敗にする', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      expect(f.tasks.addUrl(f.projectId, id, 'http://a.example/', '').ok).toBe(false);
      expect(f.tasks.addUrl(f.projectId, id, 'https://a.example/', 'x'.repeat(101)).ok).toBe(false);
      expect(urlsOf(f, id)).toEqual([]);
      f.db.close();
    });

    it('6 件目は拒否する', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      for (let i = 0; i < 5; i++) {
        expect(f.tasks.addUrl(f.projectId, id, `https://a.example/${i}`, '').ok).toBe(true);
      }
      expect(f.tasks.addUrl(f.projectId, id, 'https://a.example/6', '')).toEqual({
        ok: false,
        reason: '関連リンクは 5 件までです',
      });
      expect(urlsOf(f, id)).toHaveLength(5);
      f.db.close();
    });

    it('上限は 1 タスクごとに数える', () => {
      const f = openFixture();
      const a = f.tasks.create(f.projectId, 'a');
      const b = f.tasks.create(f.projectId, 'b');
      for (let i = 0; i < 5; i++) f.tasks.addUrl(f.projectId, a, `https://a.example/${i}`, '');
      expect(f.tasks.addUrl(f.projectId, b, 'https://b.example/', '').ok).toBe(true);
      f.db.close();
    });

    it('見つからない・別プロジェクト・完了済みのタスクには例外を投げず失敗を返す', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      expect(f.tasks.addUrl(f.projectId, 9999, 'https://a.example/', '').ok).toBe(false);
      expect(f.tasks.addUrl(f.otherProjectId, id, 'https://a.example/', '').ok).toBe(false);
      f.tasks.complete(f.projectId, id);
      expect(f.tasks.addUrl(f.projectId, id, 'https://a.example/', '').ok).toBe(false);
      f.db.close();
    });

    it('DB を開き直しても残る', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      f.tasks.addUrl(f.projectId, id, 'https://a.example/', 'A');
      f.db.close();
      const db = openDatabase(dir);
      const tasks = openTaskStore(db);
      const urls = tasks.list(f.projectId).find((t) => t.id === id)?.urls ?? [];
      expect(urls.map((u) => [u.url, u.label])).toEqual([['https://a.example/', 'A']]);
      db.close();
    });
  });

  // ADR-0052
  describe('updateUrl', () => {
    it('URL とラベルを置き換え、並びは変わらない', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      f.tasks.addUrl(f.projectId, id, 'https://a.example/', 'A');
      f.tasks.addUrl(f.projectId, id, 'https://b.example/', 'B');
      const first = firstUrl(f, id);
      expect(f.tasks.updateUrl(f.projectId, id, first.id, ' https://c.example/ ', ' C ')).toEqual({
        ok: true,
      });
      expect(urlsOf(f, id).map((u) => [u.url, u.label])).toEqual([
        ['https://c.example/', 'C'],
        ['https://b.example/', 'B'],
      ]);
      f.db.close();
    });

    it('5 件あっても編集できる', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      for (let i = 0; i < 5; i++) f.tasks.addUrl(f.projectId, id, `https://a.example/${i}`, '');
      const first = firstUrl(f, id);
      expect(f.tasks.updateUrl(f.projectId, id, first.id, 'https://z.example/', '').ok).toBe(true);
      f.db.close();
    });

    it('受け付けない入力は何も変えず失敗にする', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      f.tasks.addUrl(f.projectId, id, 'https://a.example/', 'A');
      const first = firstUrl(f, id);
      expect(f.tasks.updateUrl(f.projectId, id, first.id, 'http://a.example/', 'A').ok).toBe(false);
      expect(urlsOf(f, id)).toEqual([first]);
      f.db.close();
    });

    it('そのタスクのリンクでない id は失敗にし、別のタスクのリンクを変えない', () => {
      const f = openFixture();
      const a = f.tasks.create(f.projectId, 'a');
      const b = f.tasks.create(f.projectId, 'b');
      f.tasks.addUrl(f.projectId, a, 'https://a.example/', 'A');
      const link = firstUrl(f, a);
      expect(f.tasks.updateUrl(f.projectId, b, link.id, 'https://z.example/', '').ok).toBe(false);
      expect(f.tasks.updateUrl(f.projectId, a, 9999, 'https://z.example/', '').ok).toBe(false);
      expect(urlsOf(f, a)).toEqual([link]);
      f.db.close();
    });

    it('見つからないタスクは例外を投げず失敗を返す', () => {
      const f = openFixture();
      expect(f.tasks.updateUrl(f.projectId, 9999, 1, 'https://a.example/', '').ok).toBe(false);
      f.db.close();
    });
  });

  // ADR-0049・ADR-0052
  describe('removeUrl', () => {
    it('そのリンクだけを消す', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      f.tasks.addUrl(f.projectId, id, 'https://a.example/', 'A');
      f.tasks.addUrl(f.projectId, id, 'https://b.example/', 'B');
      const first = firstUrl(f, id);
      expect(f.tasks.removeUrl(f.projectId, id, first.id)).toEqual({ ok: true });
      expect(urlsOf(f, id).map((u) => u.label)).toEqual(['B']);
      f.db.close();
    });

    it('消した後は件数の上限に空きができる', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      for (let i = 0; i < 5; i++) f.tasks.addUrl(f.projectId, id, `https://a.example/${i}`, '');
      f.tasks.removeUrl(f.projectId, id, firstUrl(f, id).id);
      expect(f.tasks.addUrl(f.projectId, id, 'https://n.example/', '').ok).toBe(true);
      f.db.close();
    });

    it('そのタスクのリンクでない id は何も消さずに成功を返す', () => {
      const f = openFixture();
      const a = f.tasks.create(f.projectId, 'a');
      const b = f.tasks.create(f.projectId, 'b');
      f.tasks.addUrl(f.projectId, a, 'https://a.example/', 'A');
      const link = firstUrl(f, a);
      expect(f.tasks.removeUrl(f.projectId, b, link.id)).toEqual({ ok: true });
      expect(f.tasks.removeUrl(f.projectId, a, 9999)).toEqual({ ok: true });
      expect(urlsOf(f, a)).toEqual([link]);
      f.db.close();
    });

    it('見つからない・別プロジェクト・完了済みのタスクは失敗を返す', () => {
      const f = openFixture();
      const id = f.tasks.create(f.projectId, 'task');
      f.tasks.addUrl(f.projectId, id, 'https://a.example/', 'A');
      const link = firstUrl(f, id);
      expect(f.tasks.removeUrl(f.projectId, 9999, link.id).ok).toBe(false);
      expect(f.tasks.removeUrl(f.otherProjectId, id, link.id).ok).toBe(false);
      f.tasks.complete(f.projectId, id);
      expect(f.tasks.removeUrl(f.projectId, id, link.id).ok).toBe(false);
      f.db.close();
    });
  });

  describe('list', () => {
    it('別プロジェクト・完了済みのタスクのリンクは混ざらない', () => {
      const f = openFixture();
      const open = f.tasks.create(f.projectId, 'open');
      const done = f.tasks.create(f.projectId, 'done');
      const other = f.tasks.create(f.otherProjectId, 'other');
      f.tasks.addUrl(f.projectId, open, 'https://open.example/', '');
      f.tasks.addUrl(f.projectId, done, 'https://done.example/', '');
      f.tasks.addUrl(f.otherProjectId, other, 'https://other.example/', '');
      f.tasks.complete(f.projectId, done);
      const listed = f.tasks.list(f.projectId);
      expect(listed.map((t) => t.id)).toEqual([open]);
      expect(listed[0]?.urls.map((u) => u.url)).toEqual(['https://open.example/']);
      f.db.close();
    });
  });
});
