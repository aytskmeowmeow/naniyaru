import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import { spawn } from 'node:child_process';
import { IPC } from '../shared/ipc';
import { parseImportInput } from '../shared/issueImport';
import { isAllowedExternalUrl, issueKey, parseRepoInput, REPO_NAME_RE } from '../shared/parse';
import {
  dedupeRepos,
  filterByRepos,
  findRepoOwner,
  parseOpenProjectIds,
  parseProjectName,
  parseStoredProjectId,
  pickStartupWindows,
  projectDeleteBlockedReason,
  projectDeleteConfirmText,
  resolveLastOpenedProject,
  shouldShowProjectsTrayAlert,
  sumReady,
} from '../shared/project';
import { computeIssues, newlyReady } from '../shared/stage';
import {
  buildBoard,
  computeTaskStage,
  isConflict,
  isStage,
  reconcileStage,
  stageMismatchMessage,
  stageOf,
  taskKey,
  validateLinkInput,
  type ComputedStage,
  type TaskRecord,
} from '../shared/task';
import {
  buildBoardErrors,
  isTaskId,
  parseTitle,
  readyKeys,
  readyKeysToSuppress,
  remainingLinkSuppressed,
  selectBoardComputed,
  type ReadyNoticeOp,
} from '../shared/taskOps';
import type {
  BoardSnapshot,
  Card,
  ComputedIssue,
  ImportIssuesResult,
  IssueKey,
  IssueRef,
  LinkResult,
  ProjectDeleteResult,
  ProjectOpResult,
  ProjectView,
  RepoError,
  WindowContext,
} from '../shared/types';
import { STAGES } from '../shared/types';
import { loadConfig, type AppConfig } from './config';
import {
  APP_STATE_KEYS,
  MAX_MEMO_LENGTH,
  openAppStateStore,
  openDatabase,
  openProjectStore,
  openTaskStore,
  readStageNames,
  type AppStateStore,
  type Db,
  type ProjectRecord,
  type ProjectStore,
  type TaskStore,
} from './db';
import { fetchAll, type FetchResult } from './fetcher';
import { checkRepoExists } from './gh';
import { importProjectIssues } from './issueImporter';
import { UpdateController } from './autoUpdate';
import { buildAppMenu, MENU_ID_PROJECT_SETTINGS, MENU_ID_REFRESH_FRONT } from './appMenu';
import { applyReload } from './reloadHandler';
import {
  reloadSocketPath,
  startReloadServer,
  type ReloadRequest,
  type ReloadServer,
} from './reloadServer';
import { WindowManager, type SenderContext } from './windows';

/** 更新後の再起動で付ける引数。付いていたら更新完了の通知を出し、ウィンドウを背面に開く（ADR-0026） */
const UPDATED_ARG = '--naniyaru-updated=';
/** 更新後の再起動で、終了を待つ古いプロセスの pid を渡す引数 */
const WAIT_PID_ARG = '--naniyaru-wait-pid=';
const WAIT_PID_TIMEOUT_MS = 15_000;
const OPEN = '/usr/bin/open';
const UPDATE_FIRST_CHECK_MS = 10_000;
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** プロジェクトごとに持つ取得・表示の状態 */
interface ProjectRuntime {
  /** 最後に成功した取得結果。一度も成功していなければ null（紐づけは全部状態不明になる） */
  lastFetch: FetchResult | null;
  /** 前回の「着手前」にあってブロック中でないカードの key の集合。初回は null（初回は通知しない） */
  prevReadyKeys: Set<IssueKey> | null;
  snapshot: BoardSnapshot;
  refreshing: Promise<RefreshOutcome> | null;
  /** 取得中に紐付けが変わったとき、今の取得が終わった後にもう 1 回取得する */
  refreshQueued: boolean;
  /** Issue を紐づけたタスクのうち、計算ステージが決まるまで「着手前」に入っても通知しないもの（ADR-0045） */
  linkSuppressKeys: Set<IssueKey>;
}

/** 1 プロジェクトの取得の結果。fatal なら全体の取得をそこで止める */
type RefreshOutcome = 'ok' | 'fatal' | 'skipped';

let tray: Tray | null = null;
let trayMenu: Menu | null = null;
let updater: UpdateController | null = null;
let db: Db | null = null;
let taskStore: TaskStore | null = null;
let projectStore: ProjectStore | null = null;
let appState: AppStateStore | null = null;
let config: AppConfig | null = null;
/** config.json の読み込みに失敗した理由。失敗している間はプロジェクトの作成・変更を拒否する */
let configErrorMessage: string | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let refreshingAll: Promise<void> | null = null;
/** 致命的な gh エラー・設定の読み込み失敗。あれば全ウィンドウのエラー欄にこれだけを出す */
let globalError: RepoError | null = null;
let reloadServer: ReloadServer | null = null;
let quitting = false;

const runtimes = new Map<number, ProjectRuntime>();
/** 取得のたびに消えない種類のエラー（ショートカット登録失敗など）。全ウィンドウに出す */
const persistentErrors: RepoError[] = [];

const isDev = !app.isPackaged;

const windows = new WindowManager({
  isDev,
  isQuitting: () => quitting,
  onShownProjectsChange: (ids) => appState?.set(APP_STATE_KEYS.openProjectIds, JSON.stringify(ids)),
  onAllHidden: () => void updater?.onWindowHidden(),
  onBoardFocused: (projectId) => saveLastOpened(projectId),
});

function newRuntime(initialLoading: boolean = true): ProjectRuntime {
  return {
    lastFetch: null,
    prevReadyKeys: null,
    snapshot: { cards: [], errors: [], fetchedAt: null, loading: initialLoading },
    refreshing: null,
    refreshQueued: false,
    linkSuppressKeys: new Set(),
  };
}

function listProjects(): ProjectRecord[] {
  return projectStore?.list() ?? [];
}

function requireProjectStore(): ProjectStore {
  if (!projectStore) throw new Error('not ready');
  return projectStore;
}

function saveLastOpened(projectId: number): void {
  appState?.set(APP_STATE_KEYS.lastOpenedProjectId, String(projectId));
}

/** 全体のエラー（作成画面に出す分。ADR-0021） */
function globalErrors(): RepoError[] {
  return globalError ? [...persistentErrors, globalError] : [...persistentErrors];
}

function windowContextFor(ctx: SenderContext): WindowContext {
  if (ctx.kind === 'create') return { kind: 'create', errors: globalErrors() };
  const project = projectStore?.get(ctx.projectId);
  return {
    kind: 'board',
    projectId: ctx.projectId,
    name: project?.name ?? '',
    repos: project ? [...project.repos] : [],
  };
}

/** 全体のエラーが変わったら、作成画面のウィンドウへ文脈を送り直す */
function sendCreateContext(): void {
  const win = windows.createWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send(IPC.windowContext, windowContextFor({ kind: 'create' }));
  }
}

function setGlobalError(next: RepoError | null): void {
  if (globalError === next) return;
  globalError = next;
  sendCreateContext();
}

function setProjectSnapshot(projectId: number, next: BoardSnapshot): void {
  const rt = runtimes.get(projectId);
  if (!rt) return;
  const rest = next.errors.filter((e) => !persistentErrors.includes(e));
  rt.snapshot = { ...next, errors: [...persistentErrors, ...rest] };
  updateTrayTitle();
  const win = windows.boardWindow(projectId);
  if (win && !win.isDestroyed()) win.webContents.send(IPC.boardUpdated, rt.snapshot);
}

function updateTrayTitle(): void {
  if (!tray) return;
  const snapshots = [...runtimes.values()].map((rt) => rt.snapshot);
  const ready = sumReady(snapshots);
  // 致命的な gh エラーと config.json の読み込みエラーは globalError に入り、取得の失敗として数える
  const hasError = shouldShowProjectsTrayAlert(
    [...runtimes.values()].map((rt) => ({
      fetchFailed: globalError !== null || (rt.lastFetch?.fetchFailed ?? false),
    })),
    (globalError ? 1 : 0) + persistentErrors.length,
  );
  tray.setTitle(hasError ? '着手 !' : `着手 ${ready}`);
  tray.setToolTip(`着手可能: ${ready} 件`);
}

/** 取得結果のうち、今のプロジェクトのリポジトリの Issue / PR だけを残す（外したリポジトリを次の取得を待たずに消す） */
function filterFetch(result: FetchResult, repos: readonly string[]): FetchResult {
  return {
    ...result,
    issues: filterByRepos(result.issues, repos),
    prs: filterByRepos(result.prs, repos),
  };
}

function viewFetch(result: FetchResult | null, repos: readonly string[]): FetchResult | null {
  return result ? filterFetch(result, repos) : null;
}

/** 各タスクの計算ステージ。取得結果が無ければ、紐づけがあるタスクは 'unknown' */
function computeStages(
  records: readonly TaskRecord[],
  result: FetchResult | null,
): { issues: ComputedIssue[]; computed: Map<number, ComputedStage> } {
  const inProgressLabel = config?.labels.inProgress ?? '';
  const issues = result
    ? computeIssues({ issues: result.issues, prs: result.prs, inProgressLabel })
    : [];
  const issueByKey = new Map<IssueKey, ComputedIssue>(issues.map((i) => [i.key, i]));
  const computed = new Map<number, ComputedStage>();
  for (const t of records) {
    const issueK = t.issue ? issueKey(t.issue.repo, t.issue.number) : null;
    const prK = t.pr ? issueKey(t.pr.repo, t.pr.number) : null;
    computed.set(
      t.id,
      computeTaskStage({
        issue: t.issue,
        pr: t.pr,
        linkedIssue: issueK ? (result?.linkedIssues.get(issueK) ?? null) : null,
        linkedPr: prK ? (result?.linkedPrs.get(prK) ?? null) : null,
        issueCard: issueK ? (issueByKey.get(issueK) ?? null) : null,
        prListFailed: result?.prListFailed ?? false,
        inProgressLabel,
      }),
    );
  }
  return { issues, computed };
}

/** 最後に成功した取得結果と DB の最新のタスクから、カードとエラー欄を組み立てる（reconcile はしない） */
function composeBoard(projectId: number): { cards: Card[]; errors: RepoError[] } {
  const rt = runtimes.get(projectId);
  const project = projectStore?.get(projectId);
  if (!rt || !project) return { cards: [], errors: [] };
  const records = taskStore?.list(projectId) ?? [];
  const result = viewFetch(rt.lastFetch, project.repos);
  // 致命的エラーの回は、Issue の情報は前回の結果のまま、タスクの紐づけは全部状態不明にする
  const { issues, computed: fetchedComputed } = computeStages(records, result);
  const fatalRound = globalError !== null;
  const computed = selectBoardComputed(fatalRound, records, fetchedComputed);
  const cards = buildBoard({
    issues,
    tasks: records,
    linkedIssues: fatalRound ? new Map() : (result?.linkedIssues ?? new Map()),
    linkedPrs: fatalRound ? new Map() : (result?.linkedPrs ?? new Map()),
    computed,
    dependencies: taskStore?.listDependencies(projectId),
  });
  const errors = buildBoardErrors({
    statusError: globalError,
    fetchErrors: result?.errors ?? [],
    conflictCount: records.filter((t) => isConflict(t.stage, stageOf(computed, t.id))).length,
    lookupOverflow: result?.lookupOverflow ?? 0,
  });
  return { cards, errors };
}

/**
 * 操作のあとにボードを組み直して送る（reconcile・通知の判定はしない）。
 * 通知の「前回の集合」は今の着手できるカードに置き換えて、自分の操作で着手できるようになったカードを通知しない。
 * 集合がまだ無い（最初の取得の前）間は触らない
 */
function publishProject(
  projectId: number,
  loading?: boolean,
  options: { keepReadyKeys?: boolean } = {},
): void {
  const rt = runtimes.get(projectId);
  if (!rt) return;
  const { cards, errors } = composeBoard(projectId);
  if (rt.prevReadyKeys !== null && !options.keepReadyKeys) rt.prevReadyKeys = readyKeys(cards);
  setProjectSnapshot(projectId, {
    cards,
    errors,
    fetchedAt: rt.snapshot.fetchedAt,
    loading: loading ?? rt.snapshot.loading,
  });
}

/** 計算ステージが前回と変わったタスクだけ、保存済みステージを上書きする */
function reconcileTasks(projectId: number, result: FetchResult): void {
  if (!taskStore) return;
  const records = taskStore.list(projectId);
  const { computed } = computeStages(records, result);
  for (const t of records) {
    const r = reconcileStage(t, stageOf(computed, t.id));
    if (r.changed) taskStore.applyReconcile(projectId, t.id, r.stage, r.lastComputedStage);
  }
}

/** 1 プロジェクトを取得する。取得中なら今の取得に合流する */
function refreshProject(projectId: number): Promise<RefreshOutcome> {
  const rt = runtimes.get(projectId);
  if (!rt) return Promise.resolve('skipped');
  if (rt.refreshing) return rt.refreshing;
  rt.refreshing = doRefreshProject(projectId, rt)
    .catch((e: unknown): RefreshOutcome => {
      // 想定外の例外でも「更新中…」を残さない
      console.error('refresh failed', e);
      // 自動の上書きだけ済んで通知していないことがあるので、「前回の集合」は置き換えない
      if (runtimes.get(projectId) === rt) {
        publishProject(projectId, false, { keepReadyKeys: true });
      }
      return 'skipped';
    })
    .finally(() => {
      rt.refreshing = null;
      if (rt.refreshQueued) {
        rt.refreshQueued = false;
        // 削除（アーカイブ）されたプロジェクトの予約は捨てる
        if (runtimes.get(projectId) === rt) void refreshProject(projectId);
      }
    });
  return rt.refreshing;
}

/** 紐付け・リポジトリを変えた操作のあとの取得。取得中なら、終わった後にもう 1 回取得する */
function requestRefresh(projectId: number): void {
  const rt = runtimes.get(projectId);
  if (!rt) return;
  if (rt.refreshing) rt.refreshQueued = true;
  else void refreshProject(projectId);
}

/** 全プロジェクトを id 順に 1 つずつ取得する（gh の同時実行数をプロジェクト数に比例させない） */
function refreshAll(): Promise<void> {
  if (refreshingAll) return refreshingAll;
  refreshingAll = (async (): Promise<void> => {
    for (const p of listProjects()) {
      // 致命的エラーなら残りも同じエラーになるので取得しない
      if ((await refreshProject(p.id)) === 'fatal') {
        // 取得しなかったプロジェクトの読み込み中も戻す
        for (const id of runtimes.keys()) publishProject(id, false, { keepReadyKeys: true });
        break;
      }
    }
  })().finally(() => {
    refreshingAll = null;
  });
  return refreshingAll;
}

async function doRefreshProject(projectId: number, rt: ProjectRuntime): Promise<RefreshOutcome> {
  const project = projectStore?.get(projectId);
  if (!config || !taskStore || !project) return 'skipped';
  const repos = project.repos;
  setProjectSnapshot(projectId, { ...rt.snapshot, loading: true });
  const result = await fetchAll(repos, taskStore.list(projectId));
  // 取得中に削除（アーカイブ）されたら結果を捨てる
  if (runtimes.get(projectId) !== rt) return 'skipped';
  if (result.fatal) {
    // 致命的エラーの回は reconcile・通知の判定・結果の保存をしない。全プロジェクトを組み直す
    setGlobalError({ repo: null, message: result.fatal.message });
    for (const id of runtimes.keys()) {
      publishProject(id, id === projectId ? false : undefined, { keepReadyKeys: true });
    }
    return 'fatal';
  }
  // リポジトリ 0 件のプロジェクトは gh を呼ばないので、致命的エラーを消す根拠にしない
  if (repos.length > 0 && globalError !== null) {
    setGlobalError(null);
    for (const id of runtimes.keys()) {
      if (id !== projectId) publishProject(id, undefined, { keepReadyKeys: true });
    }
  }
  rt.lastFetch = result;
  // await の後は同期処理だけで、DB から読み直して reconcile する（取得中の手動変更を上書きしない）
  reconcileTasks(projectId, filterFetch(result, projectStore?.get(projectId)?.repos ?? repos));
  const { cards, errors } = composeBoard(projectId);
  // Issue を紐づけたタスクは、計算ステージが決まるまで通知しない（ADR-0045）。
  // 次の prevReadyKeys は全カードのうち「着手前」にあってブロック中でないものから作る
  const notified =
    rt.prevReadyKeys === null ? null : new Set([...rt.prevReadyKeys, ...rt.linkSuppressKeys]);
  notifyNewlyReady(projectId, newlyReady(notified, cards));
  rt.prevReadyKeys = readyKeys(cards);
  rt.linkSuppressKeys = remainingLinkSuppressed(rt.linkSuppressKeys, cards);
  setProjectSnapshot(projectId, {
    cards,
    errors,
    fetchedAt: new Date().toISOString(),
    loading: false,
  });
  return 'ok';
}

/**
 * 自分の操作で「着手前」に入ったカードを、通知しないように前回の集合へ足す。
 * 直後の publishProject が集合を置き換えるので結果には影響しないが、CLI との要求の形を変えないために残している
 */
function suppressReadyNotice(projectId: number, op: ReadyNoticeOp): void {
  const prev = runtimes.get(projectId)?.prevReadyKeys;
  for (const key of readyKeysToSuppress(op)) prev?.add(key);
}

function cardLabel(c: Card): string {
  return c.repo !== null ? `${c.repo}#${c.number} ${c.title}` : c.title;
}

/** プロジェクトごとに 1 件通知する。クリックでそのプロジェクトのウィンドウを開いてカードへジャンプする */
function notifyNewlyReady(projectId: number, cards: BoardSnapshot['cards']): void {
  if (cards.length === 0 || !Notification.isSupported()) return;
  const first = cards[0];
  if (!first) return;
  const body =
    cards.length === 1 ? cardLabel(first) : `${cardLabel(first)} ほか ${cards.length - 1} 件`;
  const n = new Notification({ title: '着手可能になりました', body, silent: false });
  n.on('click', () => void openProjectWindow(projectId, { focusKey: first.key }));
  n.show();
}

/**
 * プロジェクトのウィンドウを開く（あれば前面に出す）。存在しない id なら何もしない
 * （削除前に出した通知を後でクリックした場合）
 */
async function openProjectWindow(
  projectId: number,
  options: { focusKey?: IssueKey; background?: boolean } = {},
): Promise<void> {
  const project = projectStore?.get(projectId);
  if (!project) return;
  const existing = windows.boardWindow(projectId);
  const win = windows.ensureBoardWindow(projectId, project.name);
  if (options.focusKey !== undefined) {
    // 読み込み前のウィンドウは board:focus を取りこぼすので、renderer が取りに来るまで保留する
    if (existing && !existing.webContents.isLoading()) {
      existing.webContents.send(IPC.boardFocus, options.focusKey);
    } else {
      windows.setPendingFocus(win, options.focusKey);
    }
  }
  await windows.present(win, { background: options.background ?? false });
}

/** 作成画面のウィンドウを開く（あれば前面に出す） */
async function openCreateWindow(options: { background?: boolean } = {}): Promise<void> {
  await windows.present(windows.ensureCreateWindow(), {
    background: options.background ?? false,
  });
}

/** 最後に開いたプロジェクトの解決（削除されていればいちばん古いもの）。0 件なら null */
function lastOpenedProjectId(): number | null {
  return resolveLastOpenedProject(
    listProjects().map((p) => p.id),
    parseStoredProjectId(appState?.get(APP_STATE_KEYS.lastOpenedProjectId) ?? null),
  );
}

/** メニューバーの左クリック・ショートカットなど: 最後に開いたウィンドウ（0 件なら作成画面）を出す */
function showLastOpened(): void {
  const id = lastOpenedProjectId();
  if (id === null) void openCreateWindow();
  else void openProjectWindow(id);
}

/** メニューバーの左クリック。表示中かつ前面なら閉じる（ボードは hide、作成画面は破棄） */
function toggleWindow(): void {
  const id = lastOpenedProjectId();
  const win = id === null ? windows.createWindow() : windows.boardWindow(id);
  if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) win.close();
  else showLastOpened();
}

function updateMenuItems(): MenuItemConstructorOptions[] {
  const s = updater?.current;
  if (!updater || !s) return [{ label: '自動更新は .app 版のみ', enabled: false }];
  const u = updater;
  switch (s.kind) {
    case 'checking':
      return [{ label: 'アップデートを確認中…', enabled: false }];
    case 'available':
      return [
        {
          label: `v${s.release.version} をダウンロードして更新`,
          click: () => void u.download(true),
        },
      ];
    case 'downloading':
      return [{ label: `v${s.release.version} をダウンロード中…`, enabled: false }];
    case 'ready':
      return [{ label: `v${s.release.version} に更新して再起動`, click: () => void u.install() }];
    case 'installing':
      return [{ label: `v${s.release.version} に更新中…`, enabled: false }];
    case 'error':
      return [
        { label: `更新エラー: ${s.message}`.slice(0, 80), enabled: false },
        { label: 'アップデートを確認', click: () => void u.check() },
      ];
    case 'upToDate':
      return [{ label: '最新版です（再確認）', click: () => void u.check() }];
    case 'idle':
      return [{ label: 'アップデートを確認', click: () => void u.check() }];
  }
}

function rebuildTrayMenu(): void {
  const projectItems: MenuItemConstructorOptions[] = listProjects().map((p) => ({
    label: p.name,
    click: () => void openProjectWindow(p.id),
  }));
  trayMenu = Menu.buildFromTemplate([
    ...projectItems,
    { label: '新しいプロジェクト…', click: () => void openCreateWindow() },
    { type: 'separator' },
    { label: '今すぐ更新', click: () => void refreshAll() },
    { type: 'separator' },
    { label: `naniyaru v${app.getVersion()}`, enabled: false },
    ...updateMenuItems(),
    { type: 'separator' },
    { label: '終了', role: 'quit' },
  ]);
}

function rebuildAppMenu(): void {
  Menu.setApplicationMenu(
    buildAppMenu({
      projects: listProjects(),
      openSettings: () => {
        const ctx = windows.focusedContext();
        if (ctx?.kind !== 'board') return;
        windows.boardWindow(ctx.projectId)?.webContents.send(IPC.uiOpenSettings);
      },
      openCreate: () => void openCreateWindow(),
      refreshFront: () => {
        const ctx = windows.focusedContext();
        if (ctx?.kind === 'board') void refreshProject(ctx.projectId);
      },
      openProject: (id) => void openProjectWindow(id),
    }),
  );
  updateFrontProjectMenuItems();
}

/** 前面がプロジェクトのウィンドウでないとき（作成画面・前面なし）は、対象が無い 2 項目を押せなくする */
function updateFrontProjectMenuItems(): void {
  const menu = Menu.getApplicationMenu();
  const enabled = windows.focusedContext()?.kind === 'board';
  for (const id of [MENU_ID_PROJECT_SETTINGS, MENU_ID_REFRESH_FRONT]) {
    const item = menu?.getMenuItemById(id);
    if (item) item.enabled = enabled;
  }
}

/** プロジェクトの作成・改名・削除のあとに、トレイとアプリメニューを組み直す */
function rebuildMenus(): void {
  rebuildTrayMenu();
  rebuildAppMenu();
}

function createTray(): Tray {
  const t = new Tray(nativeImage.createEmpty());
  t.setTitle('着手 …');
  rebuildTrayMenu();
  t.on('click', toggleWindow);
  t.on('right-click', () => {
    if (trayMenu) t.popUpContextMenu(trayMenu);
  });
  return t;
}

function notify(title: string, body: string, onClick?: () => void): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  if (onClick) n.on('click', onClick);
  n.show();
}

function setupUpdater(autoUpdate: boolean): void {
  // 開発版（npm run dev）では更新しない
  if (isDev) return;
  updater = new UpdateController({
    currentVersion: app.getVersion(),
    exePath: app.getPath('exe'),
    autoUpdate,
    isWindowVisible: () => windows.isAnyShown(),
    onChange: rebuildTrayMenu,
    onAvailable: (release) =>
      notify(
        `naniyaru v${release.version} があります`,
        'メニューバーの右クリックメニューから更新できます。',
      ),
    relaunch: (release, bundlePath) => {
      // app.relaunch() は実行中の .app を入れ替えた後だと再起動しないため、open で新しい .app を起動する。
      // 新しいプロセスは --naniyaru-wait-pid で、このプロセスの終了を待ってからロックを取る。
      const child = spawn(
        OPEN,
        [
          '-n',
          '-g',
          bundlePath,
          '--args',
          `${WAIT_PID_ARG}${process.pid}`,
          `${UPDATED_ARG}${release.version}`,
        ],
        { detached: true, stdio: 'ignore', shell: false },
      );
      child.unref();
      quitting = true;
      app.quit();
    },
  });
  rebuildTrayMenu();
  const u = updater;
  setTimeout(() => void u.check(), UPDATE_FIRST_CHECK_MS);
  setInterval(() => void u.check(), UPDATE_INTERVAL_MS);
}

function requireRuntime(projectId: number): ProjectRuntime {
  const rt = runtimes.get(projectId);
  if (!rt) throw new Error('project not found');
  return rt;
}

function registerIpc(): void {
  ipcMain.handle(IPC.boardGet, (event) => {
    return requireRuntime(windows.requireBoardSender(event)).snapshot;
  });
  ipcMain.handle(IPC.boardRefresh, async (event) => {
    await refreshProject(windows.requireBoardSender(event));
  });
  ipcMain.handle(IPC.linkOpen, async (event, url: unknown) => {
    windows.requireKnownSender(event);
    if (typeof url !== 'string' || !isAllowedExternalUrl(url)) throw new Error('https only');
    await shell.openExternal(url);
  });
  ipcMain.handle(IPC.windowGetContext, (event) => {
    return windowContextFor(windows.requireKnownSender(event));
  });
  ipcMain.handle(IPC.windowTakePendingFocus, (event) => {
    windows.requireBoardSender(event);
    return windows.takePendingFocus(event);
  });
  registerTaskIpc();
  registerProjectIpc();
}

const MAX_LINK_INPUT_LENGTH = 500;
const MAX_REPO_INPUT_LENGTH = 500;
const MAX_REPO_INPUTS = 50;
/** 名前の入力の上限（検証前の生の長さ。1〜50 文字の判定は parseProjectName） */
const MAX_NAME_INPUT_LENGTH = 500;
const INVALID_PROJECT_NAME = 'プロジェクト名は前後の空白を除いて 1〜50 文字で入力してください';

/** trim 後 1〜200 文字のタイトルを返す。不正なら例外 */
function requireTitle(v: unknown): string {
  const title = parseTitle(v);
  if (title === null) throw new Error('invalid title');
  return title;
}

function requireTaskStore(): TaskStore {
  if (!taskStore) throw new Error('not ready');
  return taskStore;
}

function currentTask(projectId: number, id: number): TaskRecord | undefined {
  return requireTaskStore()
    .list(projectId)
    .find((t) => t.id === id);
}

/** 紐付けの入力を検証して保存する。text が null なら外す */
function linkTask(projectId: number, kind: 'issue' | 'pr', id: unknown, text: unknown): LinkResult {
  if (!isTaskId(id)) throw new Error('invalid id');
  if (text !== null && (typeof text !== 'string' || text.length > MAX_LINK_INPUT_LENGTH)) {
    throw new Error('invalid link');
  }
  const store = requireTaskStore();
  const task = currentTask(projectId, id);
  if (!task) throw new Error('task not found');
  let ref: IssueRef | null = null;
  if (text !== null) {
    const project = requireProjectStore().get(projectId);
    if (!project) throw new Error('project not found');
    const checked = validateLinkInput(text, kind, project.repos);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    ref = checked.ref;
  }
  const result =
    kind === 'issue' ? store.linkIssue(projectId, id, ref) : store.linkPr(projectId, id, ref);
  if (result.ok) {
    // Issue を付ける・付け替えるときは、自分の操作で「着手前」に入っても通知しない（ADR-0045）
    if (kind === 'issue' && ref !== null)
      runtimes.get(projectId)?.linkSuppressKeys.add(taskKey(id));
    publishProject(projectId);
    requestRefresh(projectId);
  }
  return result;
}

/** 空白を除く前の生の入力の上限（URL は 2,000 文字に余裕を足した値）。renderer のバグや異常な入力の防御 */
const MAX_URL_RAW_LENGTH = 4000;
const MAX_URL_LABEL_RAW_LENGTH = 1000;

/** 文字列で、生の長さが上限以内の URL とラベルを返す。不正なら例外 */
function requireUrlInput(url: unknown, label: unknown): { url: string; label: string } {
  if (
    typeof url !== 'string' ||
    url.length > MAX_URL_RAW_LENGTH ||
    typeof label !== 'string' ||
    label.length > MAX_URL_LABEL_RAW_LENGTH
  ) {
    throw new Error('invalid url');
  }
  return { url, label };
}

/** 成功したときだけボードを配り直し、結果をそのまま返す */
function publishIfOk(projectId: number, result: LinkResult): LinkResult {
  if (result.ok) publishProject(projectId);
  return result;
}

function registerTaskIpc(): void {
  ipcMain.handle(IPC.tasksCreate, (event, title: unknown) => {
    const projectId = windows.requireBoardSender(event);
    const id = requireTaskStore().create(projectId, requireTitle(title));
    // 自分で作ったタスクは通知の対象にしない
    suppressReadyNotice(projectId, { kind: 'create', id });
    publishProject(projectId);
  });
  ipcMain.handle(IPC.tasksRename, (event, id: unknown, title: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id)) throw new Error('invalid id');
    requireTaskStore().rename(projectId, id, requireTitle(title));
    publishProject(projectId);
  });
  ipcMain.handle(IPC.tasksSetStage, (event, id: unknown, stage: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id) || !isStage(stage)) throw new Error('invalid stage');
    requireTaskStore().setStage(projectId, id, stage);
    suppressReadyNotice(projectId, { kind: 'setStage', id, stage });
    publishProject(projectId);
  });
  ipcMain.handle(IPC.tasksLinkIssue, (event, id: unknown, text: unknown) => {
    return linkTask(windows.requireBoardSender(event), 'issue', id, text);
  });
  ipcMain.handle(IPC.tasksLinkPr, (event, id: unknown, text: unknown) => {
    return linkTask(windows.requireBoardSender(event), 'pr', id, text);
  });
  ipcMain.handle(IPC.tasksSetMemo, (event, id: unknown, memo: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id) || typeof memo !== 'string' || memo.length > MAX_MEMO_LENGTH) {
      throw new Error('invalid memo');
    }
    requireTaskStore().setMemo(projectId, id, memo);
    publishProject(projectId);
  });
  ipcMain.handle(IPC.tasksAddUrl, (event, id: unknown, url: unknown, label: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id)) throw new Error('invalid id');
    const input = requireUrlInput(url, label);
    return publishIfOk(projectId, requireTaskStore().addUrl(projectId, id, input.url, input.label));
  });
  ipcMain.handle(
    IPC.tasksUpdateUrl,
    (event, id: unknown, urlId: unknown, url: unknown, label: unknown) => {
      const projectId = windows.requireBoardSender(event);
      if (!isTaskId(id) || !isTaskId(urlId)) throw new Error('invalid id');
      const input = requireUrlInput(url, label);
      return publishIfOk(
        projectId,
        requireTaskStore().updateUrl(projectId, id, urlId, input.url, input.label),
      );
    },
  );
  ipcMain.handle(IPC.tasksRemoveUrl, (event, id: unknown, urlId: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id) || !isTaskId(urlId)) throw new Error('invalid id');
    return publishIfOk(projectId, requireTaskStore().removeUrl(projectId, id, urlId));
  });
  ipcMain.handle(IPC.tasksAddDependency, (event, id: unknown, dependsOnId: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id) || !isTaskId(dependsOnId)) throw new Error('invalid id');
    return publishIfOk(projectId, requireTaskStore().addDependency(projectId, id, dependsOnId));
  });
  ipcMain.handle(IPC.tasksRemoveDependency, (event, id: unknown, dependsOnId: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id) || !isTaskId(dependsOnId)) throw new Error('invalid id');
    return publishIfOk(projectId, requireTaskStore().removeDependency(projectId, id, dependsOnId));
  });
  ipcMain.handle(IPC.tasksListDependencyCandidates, (event) => {
    return requireTaskStore().listDependencyCandidates(windows.requireBoardSender(event));
  });
  ipcMain.handle(IPC.tasksComplete, (event, id: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (!isTaskId(id)) throw new Error('invalid id');
    if (!currentTask(projectId, id)) throw new Error('task not found');
    requireTaskStore().complete(projectId, id);
    publishProject(projectId);
  });
  ipcMain.handle(
    IPC.tasksImportIssues,
    async (event, rawInput: unknown): Promise<ImportIssuesResult> => {
      const projectId = windows.requireBoardSender(event);
      const project = requireProjectStore().get(projectId);
      if (!project) return { ok: false, reason: 'プロジェクトが見つかりません' };
      const parsed = parseImportInput(rawInput, project.repos);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      const outcome = await importProjectIssues({
        projectId,
        projectRepos: project.repos,
        mode: parsed.mode,
        repos: parsed.repos,
        inProgressLabel: config?.labels.inProgress ?? '',
        taskStore: requireTaskStore(),
        getCurrentProjectRepos: (): readonly string[] | null =>
          requireProjectStore().get(projectId)?.repos ?? null,
        onCreated: (ids: readonly number[]): void => {
          const op: ReadyNoticeOp = { kind: 'import', ids: [...ids] };
          suppressReadyNotice(projectId, op);
          const linkSuppress = runtimes.get(projectId)?.linkSuppressKeys;
          if (linkSuppress) {
            for (const key of readyKeysToSuppress(op)) linkSuppress.add(key);
          }
        },
      });
      if (outcome.createdIds.length > 0) {
        publishProject(projectId);
        requestRefresh(projectId);
      }
      return outcome.result;
    },
  );
}

/** config.json の読み込みに失敗している間は、プロジェクトの作成・変更を拒否する理由。無ければ null */
function configBlockedReason(): string | null {
  if (configErrorMessage === null) return null;
  return `config.json の読み込みに失敗しているため、プロジェクトを変更できません: ${configErrorMessage}`;
}

/** リポジトリが別の（または同じ）プロジェクトに入っている理由。無ければ null */
function repoTakenReason(repo: string): string | null {
  const owner = findRepoOwner(listProjects(), repo);
  return owner ? `${repo} はプロジェクト『${owner.name}』に入っています` : null;
}

function invalidRepoInputReason(text: string): string {
  return `${text} は owner/name か https://github.com/owner/name の形式で入力してください`;
}

function toProjectView(project: ProjectRecord): ProjectView {
  return { id: project.id, name: project.name, repos: [...project.repos] };
}

/** 作成画面からのプロジェクト作成。リポジトリを全部確認し、1 つでも失敗したら作らない */
async function createProject(
  event: IpcMainInvokeEvent,
  nameInput: unknown,
  repoTextsInput: unknown,
): Promise<ProjectOpResult> {
  const win = windows.requireCreateSender(event);
  if (typeof nameInput !== 'string' || nameInput.length > MAX_NAME_INPUT_LENGTH) {
    throw new Error('invalid name');
  }
  if (
    !Array.isArray(repoTextsInput) ||
    repoTextsInput.length > MAX_REPO_INPUTS ||
    !repoTextsInput.every((t) => typeof t === 'string' && t.length <= MAX_REPO_INPUT_LENGTH)
  ) {
    throw new Error('invalid repos');
  }
  const blocked = configBlockedReason();
  if (blocked) return { ok: false, reason: blocked };
  const name = parseProjectName(nameInput);
  if (name === null) return { ok: false, reason: INVALID_PROJECT_NAME };

  // 空の行は無視する。失敗理由は全部まとめて返すので、形式・DB（他プロジェクトに入っていないか）で
  // 失敗しても、形式が正しい入力は gh でも確認する（同じリポジトリは大文字小文字を区別せず 1 回だけ）
  const texts: string[] = repoTextsInput
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim())
    .filter((t) => t !== '');
  const reasons: string[] = [];
  const parsed: string[] = [];
  for (const text of texts) {
    const repo = parseRepoInput(text);
    if (repo === null) {
      reasons.push(invalidRepoInputReason(text));
      continue;
    }
    parsed.push(repo);
    const taken = repoTakenReason(repo);
    if (taken) reasons.push(taken);
  }

  const checks = await Promise.all(dedupeRepos(parsed).map((repo) => checkRepoExists(repo)));
  const found: string[] = [];
  for (const c of checks) {
    if (c.ok) found.push(c.nameWithOwner);
    else reasons.push(c.reason);
  }
  if (reasons.length > 0) return { ok: false, reason: [...new Set(reasons)].join('\n') };

  // gh の await の間に、このウィンドウが閉じた・別の作成で付け替わった・設定エラーになった場合は作らない
  if (win.isDestroyed() || windows.createWindow() !== win) {
    return { ok: false, reason: 'このウィンドウではプロジェクトを作成できません' };
  }
  const blockedAfter = configBlockedReason();
  if (blockedAfter) return { ok: false, reason: blockedAfter };

  const unique = dedupeRepos(found);
  const created = requireProjectStore().create(name, unique);
  if (!created.ok) return created;

  runtimes.set(created.id, newRuntime());
  windows.attachCreateToProject(win, created.id, name);
  saveLastOpened(created.id);
  win.webContents.send(
    IPC.windowContext,
    windowContextFor({ kind: 'board', projectId: created.id }),
  );
  rebuildMenus();
  publishProject(created.id);
  requestRefresh(created.id);
  return { ok: true };
}

async function addRepo(projectId: number, textInput: unknown): Promise<ProjectOpResult> {
  if (typeof textInput !== 'string' || textInput.length > MAX_REPO_INPUT_LENGTH) {
    throw new Error('invalid repo');
  }
  const blocked = configBlockedReason();
  if (blocked) return { ok: false, reason: blocked };
  const text = textInput.trim();
  const repo = parseRepoInput(text);
  if (repo === null) return { ok: false, reason: invalidRepoInputReason(text) };
  // DB を先に見て、無駄な gh 呼び出しを避ける
  const taken = repoTakenReason(repo);
  if (taken) return { ok: false, reason: taken };
  const check = await checkRepoExists(repo);
  if (!check.ok) return { ok: false, reason: check.reason };
  // gh の await の間に他から入った場合は、ProjectStore のトランザクション内の再確認で拒否される
  const result = requireProjectStore().addRepo(projectId, check.nameWithOwner);
  if (!result.ok) return result;
  windows
    .boardWindow(projectId)
    ?.webContents.send(IPC.windowContext, windowContextFor({ kind: 'board', projectId }));
  publishProject(projectId);
  requestRefresh(projectId);
  return { ok: true };
}

/** 確認ダイアログを出し、削除なら未完了タスクの無いプロジェクトをアーカイブする */
async function deleteProject(event: IpcMainInvokeEvent): Promise<ProjectDeleteResult> {
  const projectId = windows.requireBoardSender(event);
  const blocked = configBlockedReason();
  if (blocked) return { ok: false, reason: blocked };
  const store = requireProjectStore();
  const project = store.get(projectId);
  if (!project) return { ok: false, reason: 'プロジェクトが見つかりません' };
  const counts = store.countTasks(projectId);
  if (counts.open > 0) return { ok: false, reason: projectDeleteBlockedReason(counts.open) };

  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) throw new Error('forbidden');
  const text = projectDeleteConfirmText(project.name, counts.done);
  const answer = await dialog.showMessageBox(win, {
    type: 'warning',
    message: text.message,
    detail: text.detail,
    buttons: ['削除', 'キャンセル'],
    defaultId: 1,
    cancelId: 1,
  });
  if (answer.response !== 0) return { ok: false, cancelled: true };

  // ダイアログ表示中に状況が変わっていれば archive が拒否する
  const result = store.archive(projectId);
  if (!result.ok) return result;
  runtimes.delete(projectId);
  rebuildMenus();
  updateTrayTitle();
  // 応答を返す前に送り元を破棄すると invoke の応答が失われるので、返した後に破棄する。
  // 最後の 1 件でも作成画面は自動では開かない（ADR-0020）
  setImmediate(() => windows.destroyProjectWindow(projectId));
  return { ok: true };
}

function registerProjectIpc(): void {
  ipcMain.handle(IPC.projectsGetSelf, (event) => {
    const project = requireProjectStore().get(windows.requireBoardSender(event));
    if (!project) throw new Error('project not found');
    return toProjectView(project);
  });
  ipcMain.handle(IPC.projectsCreate, (event, name: unknown, repoTexts: unknown) => {
    return createProject(event, name, repoTexts);
  });
  ipcMain.handle(IPC.projectsRename, (event, nameInput: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (typeof nameInput !== 'string' || nameInput.length > MAX_NAME_INPUT_LENGTH) {
      throw new Error('invalid name');
    }
    const blocked = configBlockedReason();
    if (blocked) return { ok: false, reason: blocked };
    const name = parseProjectName(nameInput);
    if (name === null) return { ok: false, reason: INVALID_PROJECT_NAME };
    const result = requireProjectStore().rename(projectId, name);
    if (!result.ok) return result;
    // ウィンドウのタイトルと renderer の見出しを新しい名前に揃える
    windows.setProjectTitle(projectId, name);
    windows
      .boardWindow(projectId)
      ?.webContents.send(IPC.windowContext, windowContextFor({ kind: 'board', projectId }));
    rebuildMenus();
    return { ok: true };
  });
  ipcMain.handle(IPC.projectsAddRepo, (event, text: unknown) => {
    return addRepo(windows.requireBoardSender(event), text);
  });
  ipcMain.handle(IPC.projectsRemoveRepo, (event, repo: unknown) => {
    const projectId = windows.requireBoardSender(event);
    if (typeof repo !== 'string' || !REPO_NAME_RE.test(repo)) throw new Error('invalid repo');
    const blocked = configBlockedReason();
    if (blocked) return { ok: false, reason: blocked };
    const result = requireProjectStore().removeRepo(projectId, repo);
    if (!result.ok) return result;
    windows
      .boardWindow(projectId)
      ?.webContents.send(IPC.windowContext, windowContextFor({ kind: 'board', projectId }));
    // 外したリポジトリのカードは、次の取得を待たずにボードから消す
    publishProject(projectId);
    requestRefresh(projectId);
    return { ok: true };
  });
  ipcMain.handle(IPC.projectsDelete, (event) => deleteProject(event));
}

function startPolling(intervalSec: number): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => void refreshAll(), intervalSec * 1000);
}

/** 起動時のウィンドウを開く（通常の起動・自動更新後・設定エラー時のすべて） */
async function openStartupWindows(background: boolean): Promise<void> {
  const plan = pickStartupWindows({
    projectIds: listProjects().map((p) => p.id),
    openProjectIds: parseOpenProjectIds(appState?.get(APP_STATE_KEYS.openProjectIds) ?? null),
    lastOpenedProjectId: parseStoredProjectId(
      appState?.get(APP_STATE_KEYS.lastOpenedProjectId) ?? null,
    ),
  });
  if (plan.kind === 'create') {
    await openCreateWindow({ background });
    return;
  }
  for (const id of plan.ids) await openProjectWindow(id, { background });
}

function registerShortcut(shortcut: string): void {
  try {
    if (!globalShortcut.register(shortcut, showLastOpened)) {
      persistentErrors.push({
        repo: null,
        message: `グローバルショートカット ${shortcut} を登録できませんでした（他のアプリが使用中の可能性）。`,
      });
    }
  } catch {
    persistentErrors.push({
      repo: null,
      message: `shortcut の値 ${shortcut} を解釈できません（例: CommandOrControl+Shift+T）。`,
    });
  }
}

/** CLI からのリロード要求をアプリ側の状態とウィンドウへ反映する */
function handleReload(req: ReloadRequest): void {
  applyReload(req, {
    listProjects: (): ProjectRecord[] => listProjects(),
    knownProjectIds: (): number[] => [...runtimes.keys()],
    ensureRuntime: (projectId: number): void => {
      if (!runtimes.has(projectId)) runtimes.set(projectId, newRuntime(false));
    },
    removeProject: (projectId: number): void => {
      runtimes.delete(projectId);
      windows.destroyProjectWindow(projectId);
    },
    syncProjectName: (projectId: number, name: string): void => {
      windows.setProjectTitle(projectId, name);
      windows
        .boardWindow(projectId)
        ?.webContents.send(IPC.windowContext, windowContextFor({ kind: 'board', projectId }));
    },
    rebuildMenusAndTray: (): void => {
      rebuildMenus();
      updateTrayTitle();
    },
    suppressReadyNotice: (projectId: number, op: ReadyNoticeOp): void => {
      suppressReadyNotice(projectId, op);
    },
    suppressLinkNotice: (projectId: number, taskId: number): void => {
      runtimes.get(projectId)?.linkSuppressKeys.add(taskKey(taskId));
    },
    publishProject: (projectId: number): void => {
      publishProject(projectId);
    },
    requestRefresh: (projectId: number): void => {
      requestRefresh(projectId);
    },
  });
}

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (pollTimer) clearInterval(pollTimer);
  if (reloadServer) {
    void reloadServer.close();
    reloadServer = null;
  }
  db?.close();
});

// 全ウィンドウを閉じても常駐し続ける
app.on('window-all-closed', () => undefined);

app.on('browser-window-focus', updateFrontProjectMenuItems);
app.on('browser-window-blur', updateFrontProjectMenuItems);

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

/**
 * 更新後の再起動では、古いプロセスが終わるまで待ってから単一インスタンスのロックを取る。
 * 待たないと古いプロセスがロックを持ったままで、新しいプロセスがすぐ終了してしまう。
 */
async function waitForPreviousInstance(): Promise<void> {
  const arg = process.argv.find((a) => a.startsWith(WAIT_PID_ARG));
  const pid = Number(arg?.slice(WAIT_PID_ARG.length));
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
  const deadline = Date.now() + WAIT_PID_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0); // シグナルは送らず、生存確認だけ
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

void waitForPreviousInstance().then(() => {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (projectStore) showLastOpened();
  });
  // 起動中に Finder / Launchpad / Dock から再度開かれたとき
  app.on('activate', () => {
    if (projectStore) showLastOpened();
  });

  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));

    // 起動順序: DB → config → config.repos の取り込み → ショートカット → ウィンドウ → 取得開始
    const userData = app.getPath('userData');
    try {
      db = openDatabase(userData);
    } catch (err) {
      // 失敗した段は巻き戻っているので、DB は失敗した段の前の版のまま残る
      app.focus({ steal: true });
      dialog.showMessageBoxSync({
        type: 'error',
        message: 'DB の更新に失敗しました',
        detail: err instanceof Error ? err.message : String(err),
        buttons: ['OK'],
      });
      app.quit();
      return;
    }
    const mismatch = stageMismatchMessage(STAGES, readStageNames(db));
    if (mismatch !== null) {
      // DB は will-quit で閉じる
      app.focus({ steal: true });
      dialog.showMessageBoxSync({ type: 'error', message: mismatch, buttons: ['OK'] });
      app.quit();
      return;
    }
    taskStore = openTaskStore(db);
    projectStore = openProjectStore(db);
    appState = openAppStateStore(db);

    const loaded = loadConfig(userData, isDev ? app.getAppPath() : null);
    if (loaded.ok) {
      config = loaded.config;
      projectStore.importConfigRepos(config.repos);
    } else {
      configErrorMessage = loaded.message;
      globalError = { repo: null, message: loaded.message };
    }
    for (const p of projectStore.list()) runtimes.set(p.id, newRuntime());

    registerIpc();
    void startReloadServer(reloadSocketPath(userData), handleReload)
      .then((server: ReloadServer): void => {
        if (quitting) {
          void server.close();
          return;
        }
        reloadServer = server;
      })
      .catch((err: unknown): void => {
        console.error('reload server failed', err);
      });
    tray = createTray();
    rebuildAppMenu();
    // ショートカットは今までどおり設定エラー時は登録しない
    if (config) registerShortcut(config.shortcut);
    // 設定エラーは取得しないので、エラー欄だけを出した状態で読み込み中を終える
    if (!config) for (const id of runtimes.keys()) publishProject(id, false);
    updateTrayTitle();

    const updatedTo = process.argv
      .find((a) => a.startsWith(UPDATED_ARG))
      ?.slice(UPDATED_ARG.length);
    // 自動更新後の再起動では、作業中のアプリのフォーカスを奪わないよう背面に開く（ADR-0026）
    void openStartupWindows(updatedTo !== undefined);

    if (config) {
      void refreshAll();
      startPolling(config.pollIntervalSec);
      setupUpdater(config.autoUpdate);
    }

    if (updatedTo) {
      notify(
        `naniyaru を v${app.getVersion()} に更新しました`,
        'クリックでウィンドウを開きます。',
        showLastOpened,
      );
    }
  });
});
