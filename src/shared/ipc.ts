import type { BoardSnapshot, IssueKey } from './types';

export const IPC = {
  boardGet: 'board:get',
  boardRefresh: 'board:refresh',
  boardUpdated: 'board:updated',
  boardFocus: 'board:focus',
  notesGetAll: 'notes:getAll',
  notesSet: 'notes:set',
  linkOpen: 'link:open',
} as const;

/** preload が window.naniyaru として公開する API */
export interface NaniyaruApi {
  getBoard(): Promise<BoardSnapshot>;
  refresh(): Promise<void>;
  onBoardUpdated(listener: (snapshot: BoardSnapshot) => void): () => void;
  /** 通知クリックなどでカードへジャンプする要求 */
  onFocusCard(listener: (key: IssueKey) => void): () => void;
  getNotes(): Promise<Record<IssueKey, string>>;
  setNote(repo: string, issueNumber: number, memo: string): Promise<void>;
  /** https のみ。main 側でも検証する */
  openExternal(url: string): Promise<void>;
}
