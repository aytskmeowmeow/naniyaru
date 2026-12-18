import Database from 'better-sqlite3';
import path from 'node:path';
import { issueKey, REPO_NAME_RE } from '../shared/parse';
import { isStage, mergeMemo, type TaskRecord } from '../shared/task';
import type { IssueKey, IssueRef, LinkResult, Stage } from '../shared/types';

/**
 * ローカル専用の DB（メモとタスク）。
 * 中身は GitHub へ送らず、ログにも出さない（このモジュールはメモ本文を console に出力しない）。
 */
export type Db = Database.Database;

export interface NotesStore {
  getAll(): Record<IssueKey, string>;
  set(repo: string, issueNumber: number, memo: string): void;
}

export const MAX_MEMO_LENGTH = 20_000;

/** DB を開き、テーブルを用意する。notes と tasks は同じ接続を使う */
export function openDatabase(userDataDir: string): Db {
  const db = new Database(path.join(userDataDir, 'naniyaru.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`CREATE TABLE IF NOT EXISTS issue_notes (
    repo TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    memo TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (repo, issue_number)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    stage TEXT NOT NULL,
    last_computed_stage TEXT,
    memo TEXT NOT NULL DEFAULT '',
    issue_repo TEXT,
    issue_number INTEGER,
    pr_repo TEXT,
    pr_number INTEGER,
    created_at TEXT NOT NULL,
    done_at TEXT
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS tasks_open_issue ON tasks (issue_repo, issue_number)
    WHERE done_at IS NULL AND issue_repo IS NOT NULL`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS tasks_open_pr ON tasks (pr_repo, pr_number)
    WHERE done_at IS NULL AND pr_repo IS NOT NULL`);
  return db;
}

export function openNotesStore(db: Db): NotesStore {
  const selectAll = db.prepare<[], { repo: string; issue_number: number; memo: string }>(
    "SELECT repo, issue_number, memo FROM issue_notes WHERE memo <> ''",
  );
  const upsert = db.prepare<[string, number, string]>(
    `INSERT INTO issue_notes (repo, issue_number, memo) VALUES (?, ?, ?)
     ON CONFLICT (repo, issue_number) DO UPDATE SET memo = excluded.memo`,
  );
  const remove = db.prepare<[string, number]>(
    'DELETE FROM issue_notes WHERE repo = ? AND issue_number = ?',
  );

  return {
    getAll(): Record<IssueKey, string> {
      const out: Record<IssueKey, string> = {};
      for (const row of selectAll.all()) out[issueKey(row.repo, row.issue_number)] = row.memo;
      return out;
    },
    set(repo: string, issueNumber: number, memo: string): void {
      if (!REPO_NAME_RE.test(repo) || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
        throw new Error('invalid issue reference');
      }
      if (memo.length > MAX_MEMO_LENGTH) throw new Error('memo too long');
      if (memo.trim() === '') remove.run(repo, issueNumber);
      else upsert.run(repo, issueNumber, memo);
    },
  };
}

export interface TaskStore {
  /** 未完了のタスクを id 順に返す */
  list(): TaskRecord[];
  /** 新規タスクを「着手可能」で作り、id を返す */
  create(title: string): number;
  rename(id: number, title: string): void;
  /** 手動のステージ変更。stage だけを更新する */
  setStage(id: number, stage: Stage): void;
  setMemo(id: number, memo: string): void;
  /** Issue を紐づける（null で外す）。紐づけ時は Issue のメモをタスクのメモへ移す */
  linkIssue(id: number, ref: IssueRef | null): LinkResult;
  linkPr(id: number, ref: IssueRef | null): LinkResult;
  /** 完了にする（行は消さない） */
  complete(id: number): void;
  /** reconcile の結果を書く。stage と last_computed_stage だけを更新する */
  applyReconcile(id: number, stage: Stage, lastComputedStage: Stage | null): void;
}

interface TaskRow {
  id: number;
  title: string;
  stage: string;
  last_computed_stage: string | null;
  memo: string;
  issue_repo: string | null;
  issue_number: number | null;
  pr_repo: string | null;
  pr_number: number | null;
}

function toRef(repo: string | null, number: number | null): IssueRef | null {
  return repo !== null && number !== null ? { repo, number } : null;
}

function toRecord(row: TaskRow): TaskRecord | null {
  if (!isStage(row.stage)) return null;
  const last = row.last_computed_stage;
  return {
    id: row.id,
    title: row.title,
    stage: row.stage,
    lastComputedStage: isStage(last) ? last : null,
    memo: row.memo,
    issue: toRef(row.issue_repo, row.issue_number),
    pr: toRef(row.pr_repo, row.pr_number),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && 'code' in err && String(err.code).startsWith('SQLITE_CONSTRAINT');
}

const ALREADY_LINKED = 'すでに別のタスクに紐づいています';

export function openTaskStore(db: Db): TaskStore {
  const selectOpen = db.prepare<[], TaskRow>(
    `SELECT id, title, stage, last_computed_stage, memo, issue_repo, issue_number, pr_repo, pr_number
     FROM tasks WHERE done_at IS NULL ORDER BY id`,
  );
  const selectOne = db.prepare<[number], TaskRow>(
    `SELECT id, title, stage, last_computed_stage, memo, issue_repo, issue_number, pr_repo, pr_number
     FROM tasks WHERE id = ? AND done_at IS NULL`,
  );
  const insert = db.prepare<[string, string, string, string]>(
    'INSERT INTO tasks (title, stage, memo, created_at) VALUES (?, ?, ?, ?)',
  );
  const updateTitle = db.prepare<[string, number]>(
    'UPDATE tasks SET title = ? WHERE id = ? AND done_at IS NULL',
  );
  const updateStage = db.prepare<[string, number]>(
    'UPDATE tasks SET stage = ? WHERE id = ? AND done_at IS NULL',
  );
  const updateMemo = db.prepare<[string, number]>(
    'UPDATE tasks SET memo = ? WHERE id = ? AND done_at IS NULL',
  );
  const updateIssue = db.prepare<[string | null, number | null, number]>(
    'UPDATE tasks SET issue_repo = ?, issue_number = ? WHERE id = ? AND done_at IS NULL',
  );
  const updatePr = db.prepare<[string | null, number | null, number]>(
    'UPDATE tasks SET pr_repo = ?, pr_number = ? WHERE id = ? AND done_at IS NULL',
  );
  const updateDone = db.prepare<[string, number]>(
    'UPDATE tasks SET done_at = ? WHERE id = ? AND done_at IS NULL',
  );
  const updateReconcile = db.prepare<[string, string | null, number]>(
    'UPDATE tasks SET stage = ?, last_computed_stage = ? WHERE id = ? AND done_at IS NULL',
  );
  const selectNote = db.prepare<[string, number], { memo: string }>(
    'SELECT memo FROM issue_notes WHERE repo = ? AND issue_number = ?',
  );
  const deleteNote = db.prepare<[string, number]>(
    'DELETE FROM issue_notes WHERE repo = ? AND issue_number = ?',
  );

  function requireTask(id: number): TaskRecord {
    const row = selectOne.get(id);
    const rec = row ? toRecord(row) : null;
    if (!rec) throw new Error('task not found');
    return rec;
  }

  // Issue を紐づけるとき、同じトランザクションで Issue のメモをタスクのメモへ移す
  const linkIssueTx = db.transaction((id: number, ref: IssueRef): void => {
    const note = selectNote.get(ref.repo, ref.number);
    updateIssue.run(ref.repo, ref.number, id);
    if (note) {
      // 合わせたメモが長さ上限を超えても切り詰めずに保存する（メモを失わないため）
      updateMemo.run(mergeMemo(requireTask(id).memo, note.memo), id);
      deleteNote.run(ref.repo, ref.number);
    }
  });

  return {
    list(): TaskRecord[] {
      const out: TaskRecord[] = [];
      for (const row of selectOpen.all()) {
        const rec = toRecord(row);
        if (rec) out.push(rec);
      }
      return out;
    },
    create(title: string): number {
      const res = insert.run(title, 'ready', '', new Date().toISOString());
      return Number(res.lastInsertRowid);
    },
    rename(id: number, title: string): void {
      if (updateTitle.run(title, id).changes === 0) throw new Error('task not found');
    },
    setStage(id: number, stage: Stage): void {
      if (updateStage.run(stage, id).changes === 0) throw new Error('task not found');
    },
    setMemo(id: number, memo: string): void {
      if (memo.length > MAX_MEMO_LENGTH) throw new Error('memo too long');
      if (updateMemo.run(memo, id).changes === 0) throw new Error('task not found');
    },
    linkIssue(id: number, ref: IssueRef | null): LinkResult {
      const task = requireTask(id);
      if (ref === null) {
        updateIssue.run(null, null, id);
        return { ok: true };
      }
      if (task.issue) return { ok: false, reason: '先に今の Issue の紐付けを外してください' };
      try {
        linkIssueTx(id, ref);
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: false, reason: ALREADY_LINKED };
        throw err;
      }
      return { ok: true };
    },
    linkPr(id: number, ref: IssueRef | null): LinkResult {
      const task = requireTask(id);
      if (ref === null) {
        updatePr.run(null, null, id);
        return { ok: true };
      }
      if (task.pr) return { ok: false, reason: '先に今の PR の紐付けを外してください' };
      try {
        updatePr.run(ref.repo, ref.number, id);
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: false, reason: ALREADY_LINKED };
        throw err;
      }
      return { ok: true };
    },
    complete(id: number): void {
      if (updateDone.run(new Date().toISOString(), id).changes === 0) {
        throw new Error('task not found');
      }
    },
    applyReconcile(id: number, stage: Stage, lastComputedStage: Stage | null): void {
      updateReconcile.run(stage, lastComputedStage, id);
    },
  };
}
