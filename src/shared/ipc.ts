import type { BoardSnapshot, IssueKey, LinkResult, Stage } from './types';

export const IPC = {
  boardGet: 'board:get',
  boardRefresh: 'board:refresh',
  boardUpdated: 'board:updated',
  boardFocus: 'board:focus',
  notesGetAll: 'notes:getAll',
  notesSet: 'notes:set',
  linkOpen: 'link:open',
  tasksCreate: 'tasks:create',
  tasksRename: 'tasks:rename',
  tasksSetStage: 'tasks:setStage',
  tasksLinkIssue: 'tasks:linkIssue',
  tasksLinkPr: 'tasks:linkPr',
  tasksSetMemo: 'tasks:setMemo',
  tasksComplete: 'tasks:complete',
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
  createTask(title: string): Promise<void>;
  renameTask(id: number, title: string): Promise<void>;
  setTaskStage(id: number, stage: Stage): Promise<void>;
  /** text が null なら紐付けを外す。入力の検証結果は戻り値で返す */
  linkTaskIssue(id: number, text: string | null): Promise<LinkResult>;
  linkTaskPr(id: number, text: string | null): Promise<LinkResult>;
  setTaskMemo(id: number, memo: string): Promise<void>;
  completeTask(id: number): Promise<void>;
}
