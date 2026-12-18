import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type NaniyaruApi } from '../shared/ipc';
import type { BoardSnapshot, IssueKey, LinkResult, Stage } from '../shared/types';

const api: NaniyaruApi = {
  getBoard(): Promise<BoardSnapshot> {
    return ipcRenderer.invoke(IPC.boardGet);
  },
  refresh(): Promise<void> {
    return ipcRenderer.invoke(IPC.boardRefresh);
  },
  onBoardUpdated(listener: (snapshot: BoardSnapshot) => void): () => void {
    const handler = (_e: IpcRendererEvent, snapshot: BoardSnapshot): void => listener(snapshot);
    ipcRenderer.on(IPC.boardUpdated, handler);
    return () => ipcRenderer.removeListener(IPC.boardUpdated, handler);
  },
  onFocusCard(listener: (key: IssueKey) => void): () => void {
    const handler = (_e: IpcRendererEvent, key: IssueKey): void => listener(key);
    ipcRenderer.on(IPC.boardFocus, handler);
    return () => ipcRenderer.removeListener(IPC.boardFocus, handler);
  },
  getNotes(): Promise<Record<IssueKey, string>> {
    return ipcRenderer.invoke(IPC.notesGetAll);
  },
  setNote(repo: string, issueNumber: number, memo: string): Promise<void> {
    return ipcRenderer.invoke(IPC.notesSet, repo, issueNumber, memo);
  },
  openExternal(url: string): Promise<void> {
    return ipcRenderer.invoke(IPC.linkOpen, url);
  },
  createTask(title: string): Promise<void> {
    return ipcRenderer.invoke(IPC.tasksCreate, title);
  },
  renameTask(id: number, title: string): Promise<void> {
    return ipcRenderer.invoke(IPC.tasksRename, id, title);
  },
  setTaskStage(id: number, stage: Stage): Promise<void> {
    return ipcRenderer.invoke(IPC.tasksSetStage, id, stage);
  },
  linkTaskIssue(id: number, text: string | null): Promise<LinkResult> {
    return ipcRenderer.invoke(IPC.tasksLinkIssue, id, text);
  },
  linkTaskPr(id: number, text: string | null): Promise<LinkResult> {
    return ipcRenderer.invoke(IPC.tasksLinkPr, id, text);
  },
  setTaskMemo(id: number, memo: string): Promise<void> {
    return ipcRenderer.invoke(IPC.tasksSetMemo, id, memo);
  },
  completeTask(id: number): Promise<void> {
    return ipcRenderer.invoke(IPC.tasksComplete, id);
  },
};

contextBridge.exposeInMainWorld('naniyaru', api);
