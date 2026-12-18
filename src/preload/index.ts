import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type NaniyaruApi } from '../shared/ipc';
import type { BoardSnapshot, IssueKey } from '../shared/types';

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
};

contextBridge.exposeInMainWorld('naniyaru', api);
