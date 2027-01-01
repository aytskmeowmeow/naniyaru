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
} from './types';

export const IPC = {
  boardGet: 'board:get',
  boardRefresh: 'board:refresh',
  boardUpdated: 'board:updated',
  boardFocus: 'board:focus',
  linkOpen: 'link:open',
  tasksCreate: 'tasks:create',
  tasksRename: 'tasks:rename',
  tasksSetStage: 'tasks:setStage',
  tasksLinkIssue: 'tasks:linkIssue',
  tasksLinkPr: 'tasks:linkPr',
  tasksSetMemo: 'tasks:setMemo',
  tasksAddUrl: 'tasks:addUrl',
  tasksUpdateUrl: 'tasks:updateUrl',
  tasksRemoveUrl: 'tasks:removeUrl',
  tasksAddDependency: 'tasks:addDependency',
  tasksRemoveDependency: 'tasks:removeDependency',
  tasksListDependencyCandidates: 'tasks:listDependencyCandidates',
  tasksComplete: 'tasks:complete',
  tasksImportIssues: 'tasks:importIssues',
  windowGetContext: 'window:getContext',
  windowContext: 'window:context',
  windowTakePendingFocus: 'window:takePendingFocus',
  uiOpenSettings: 'ui:openSettings',
  projectsGetSelf: 'projects:getSelf',
  projectsCreate: 'projects:create',
  projectsRename: 'projects:rename',
  projectsAddRepo: 'projects:addRepo',
  projectsRemoveRepo: 'projects:removeRepo',
  projectsDelete: 'projects:delete',
} as const;

/** preload が window.naniyaru として公開する API */
export interface NaniyaruApi {
  getBoard(): Promise<BoardSnapshot>;
  refresh(): Promise<void>;
  onBoardUpdated(listener: (snapshot: BoardSnapshot) => void): () => void;
  /** 通知クリックなどでカードへジャンプする要求 */
  onFocusCard(listener: (key: IssueKey) => void): () => void;
  /** https のみ。main 側でも検証する */
  openExternal(url: string): Promise<void>;
  createTask(title: string): Promise<void>;
  renameTask(id: number, title: string): Promise<void>;
  setTaskStage(id: number, stage: Stage): Promise<void>;
  /** text が null なら紐付けを外す。入力の検証結果は戻り値で返す */
  linkTaskIssue(id: number, text: string | null): Promise<LinkResult>;
  linkTaskPr(id: number, text: string | null): Promise<LinkResult>;
  setTaskMemo(id: number, memo: string): Promise<void>;
  /** 関連リンクの追加・編集・削除。入力の判定や件数の上限の失敗は戻り値で返す */
  addTaskUrl(id: number, url: string, label: string): Promise<LinkResult>;
  updateTaskUrl(id: number, urlId: number, url: string, label: string): Promise<LinkResult>;
  removeTaskUrl(id: number, urlId: number): Promise<LinkResult>;
  /** 依存関係（id のタスクが dependsOnId のタスクを待つ）の登録・解除。拒否の理由は戻り値で返す */
  addTaskDependency(id: number, dependsOnId: number): Promise<LinkResult>;
  removeTaskDependency(id: number, dependsOnId: number): Promise<LinkResult>;
  /** 依存関係の相手の選択肢にする、このプロジェクトの全タスク（完了済みを含む。id 順） */
  listDependencyCandidates(): Promise<TaskDependency[]>;
  completeTask(id: number): Promise<void>;
  /** GitHub の open Issue を一括インポートしてタスクを作成する */
  importIssues(input: ImportIssuesInput): Promise<ImportIssuesResult>;
  /** このウィンドウの文脈（作成画面かボードか） */
  getWindowContext(): Promise<WindowContext>;
  /** 文脈が変わった（作成画面からボードへの付け替え・改名・全体エラーの変化） */
  onWindowContext(listener: (context: WindowContext) => void): () => void;
  /** 新しく開いたウィンドウの「保留中のジャンプ先」を取り出す。最初のボードを受け取った後に呼ぶ */
  takePendingFocus(): Promise<IssueKey | null>;
  /** アプリメニューの「プロジェクト設定…」から設定パネルを開く要求 */
  onOpenSettings(listener: () => void): () => void;
  /** このウィンドウのプロジェクト */
  getProject(): Promise<ProjectView>;
  /** 作成画面のウィンドウから。成功したら同じウィンドウがボードに切り替わる（window:context） */
  createProject(name: string, repoTexts: string[]): Promise<ProjectOpResult>;
  renameProject(name: string): Promise<ProjectOpResult>;
  /** owner/name または https://github.com/owner/name */
  addProjectRepo(text: string): Promise<ProjectOpResult>;
  removeProjectRepo(repo: string): Promise<ProjectOpResult>;
  /** main が確認ダイアログを出す。成功したらこのウィンドウは閉じる */
  deleteProject(): Promise<ProjectDeleteResult>;
}
