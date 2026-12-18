import Database from 'better-sqlite3';
import path from 'node:path';
import { issueKey, REPO_NAME_RE } from '../shared/parse';
import type { IssueKey } from '../shared/types';

/**
 * ローカル専用のメモ DB。
 * 中身は GitHub へ送らず、ログにも出さない（このモジュールはメモ本文を console に出力しない）。
 */
export interface NotesStore {
  getAll(): Record<IssueKey, string>;
  set(repo: string, issueNumber: number, memo: string): void;
  close(): void;
}

export const MAX_MEMO_LENGTH = 20_000;

export function openNotesStore(userDataDir: string): NotesStore {
  const db = new Database(path.join(userDataDir, 'naniyaru.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`CREATE TABLE IF NOT EXISTS issue_notes (
    repo TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    memo TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (repo, issue_number)
  )`);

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
    close(): void {
      db.close();
    },
  };
}
