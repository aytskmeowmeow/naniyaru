import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type NaniyaruApi } from '../shared/ipc';
import type {
  BoardSnapshot,
  ImportIssuesInput,
  ImportIssuesResult,
  IssueKey,
  LinkResult,
  ProjectDeleteResult,
  ProjectOpResult,
  ProjectView,
  Stage,
  TaskDependency,
  WindowContext,
} from '../shared/types';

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
  addTaskUrl(id: number, url: string, label: string): Promise<LinkResult> {
    return ipcRenderer.invoke(IPC.tasksAddUrl, id, url, label);
  },
  updateTaskUrl(id: number, urlId: number, url: string, label: string): Promise<LinkResult> {
    return ipcRenderer.invoke(IPC.tasksUpdateUrl, id, urlId, url, label);
  },
  removeTaskUrl(id: number, urlId: number): Promise<LinkResult> {
    return ipcRenderer.invoke(IPC.tasksRemoveUrl, id, urlId);
  },
  addTaskDependency(id: number, dependsOnId: number): Promise<LinkResult> {
    return ipcRenderer.invoke(IPC.tasksAddDependency, id, dependsOnId);
  },
  removeTaskDependency(id: number, dependsOnId: number): Promise<LinkResult> {
    return ipcRenderer.invoke(IPC.tasksRemoveDependency, id, dependsOnId);
  },
  listDependencyCandidates(): Promise<TaskDependency[]> {
    return ipcRenderer.invoke(IPC.tasksListDependencyCandidates);
  },
  completeTask(id: number): Promise<void> {
    return ipcRenderer.invoke(IPC.tasksComplete, id);
  },
  importIssues(input: ImportIssuesInput): Promise<ImportIssuesResult> {
    return ipcRenderer.invoke(IPC.tasksImportIssues, input);
  },
  getWindowContext(): Promise<WindowContext> {
    return ipcRenderer.invoke(IPC.windowGetContext);
  },
  onWindowContext(listener: (context: WindowContext) => void): () => void {
    const handler = (_e: IpcRendererEvent, context: WindowContext): void => listener(context);
    ipcRenderer.on(IPC.windowContext, handler);
    return () => ipcRenderer.removeListener(IPC.windowContext, handler);
  },
  takePendingFocus(): Promise<IssueKey | null> {
    return ipcRenderer.invoke(IPC.windowTakePendingFocus);
  },
  onOpenSettings(listener: () => void): () => void {
    const handler = (): void => listener();
    ipcRenderer.on(IPC.uiOpenSettings, handler);
    return () => ipcRenderer.removeListener(IPC.uiOpenSettings, handler);
  },
  getProject(): Promise<ProjectView> {
    return ipcRenderer.invoke(IPC.projectsGetSelf);
  },
  createProject(name: string, repoTexts: string[]): Promise<ProjectOpResult> {
    return ipcRenderer.invoke(IPC.projectsCreate, name, repoTexts);
  },
  renameProject(name: string): Promise<ProjectOpResult> {
    return ipcRenderer.invoke(IPC.projectsRename, name);
  },
  addProjectRepo(text: string): Promise<ProjectOpResult> {
    return ipcRenderer.invoke(IPC.projectsAddRepo, text);
  },
  removeProjectRepo(repo: string): Promise<ProjectOpResult> {
    return ipcRenderer.invoke(IPC.projectsRemoveRepo, repo);
  },
  deleteProject(): Promise<ProjectDeleteResult> {
    return ipcRenderer.invoke(IPC.projectsDelete);
  },
};

contextBridge.exposeInMainWorld('naniyaru', api);
