import {
  app,
  BrowserWindow,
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
import path from 'node:path';
import { IPC } from '../shared/ipc';
import { isAllowedExternalUrl, issueKey, REPO_NAME_RE } from '../shared/parse';
import { computeCards, newlyReady } from '../shared/stage';
import {
  buildBoard,
  computeTaskStage,
  isConflict,
  isStage,
  reconcileStage,
  stageOf,
  validateLinkInput,
  type ComputedStage,
  type TaskRecord,
} from '../shared/task';
import {
  buildBoardErrors,
  isTaskId,
  parseTitle,
  readyKeysToSuppress,
  selectBoardComputed,
  shouldShowTrayAlert,
  type ReadyNoticeOp,
} from '../shared/taskOps';
import type {
  BoardSnapshot,
  Card,
  IssueKey,
  IssueRef,
  LinkResult,
  RepoError,
} from '../shared/types';
import { loadConfig, type AppConfig } from './config';
import {
  MAX_MEMO_LENGTH,
  openDatabase,
  openNotesStore,
  openTaskStore,
  type Db,
  type NotesStore,
  type TaskStore,
} from './db';
import { fetchAll, type FetchResult } from './fetcher';
import { UpdateController } from './autoUpdate';

/** 更新後の再起動で付ける引数。付いていたら起動時にウィンドウを出さず、通知だけ出す */
const UPDATED_ARG = '--naniyaru-updated=';
/** 更新後の再起動で、終了を待つ古いプロセスの pid を渡す引数 */
const WAIT_PID_ARG = '--naniyaru-wait-pid=';
const WAIT_PID_TIMEOUT_MS = 15_000;
const OPEN = '/usr/bin/open';
const UPDATE_FIRST_CHECK_MS = 10_000;
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let trayMenu: Menu | null = null;
let updater: UpdateController | null = null;
let db: Db | null = null;
let notes: NotesStore | null = null;
let taskStore: TaskStore | null = null;
let config: AppConfig | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let refreshing: Promise<void> | null = null;
/** 取得中に紐付けが変わったとき、今の取得が終わった後にもう 1 回取得する */
let refreshQueued = false;
/** 最後に成功した取得結果。一度も成功していなければ null（紐づけは全部状態不明になる） */
let lastFetch: FetchResult | null = null;
/** 致命的な gh エラー・設定の読み込み失敗。あればエラー欄にこれだけを出す */
let statusError: RepoError | null = null;
let quitting = false;
/** 前回の「着手可能」集合。初回は null（初回は通知しない） */
let prevReadyKeys: Set<IssueKey> | null = null;

let snapshot: BoardSnapshot = { cards: [], errors: [], fetchedAt: null, loading: true };
/** 取得のたびに消えない種類のエラー（ショートカット登録失敗など） */
const persistentErrors: RepoError[] = [];

const isDev = !app.isPackaged;

function setSnapshot(next: BoardSnapshot): void {
  const rest = next.errors.filter((e) => !persistentErrors.includes(e));
  snapshot = { ...next, errors: [...persistentErrors, ...rest] };
  updateTrayTitle();
  mainWindow?.webContents.send(IPC.boardUpdated, snapshot);
}

function updateTrayTitle(): void {
  if (!tray) return;
  const ready = snapshot.cards.filter((c) => c.stage === 'ready').length;
  const hasError = shouldShowTrayAlert(snapshot.errors.length, snapshot.cards);
  tray.setTitle(hasError ? '着手 !' : `着手 ${ready}`);
  tray.setToolTip(`着手可能: ${ready} 件`);
}

async function refresh(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = doRefresh().finally(() => {
    refreshing = null;
    if (refreshQueued) {
      refreshQueued = false;
      void refresh();
    }
  });
  return refreshing;
}

/** 紐付けを変えた操作のあとの取得。取得中なら、終わった後にもう 1 回取得する */
function refreshAfterLinkChange(): void {
  if (refreshing) refreshQueued = true;
  else void refresh();
}

/** 各タスクの計算ステージ。取得結果が無ければ、紐づけがあるタスクは 'unknown' */
function computeStages(
  records: readonly TaskRecord[],
  result: FetchResult | null,
): { issueCards: Card[]; computed: Map<number, ComputedStage> } {
  const inProgressLabel = config?.labels.inProgress ?? '';
  const issueCards = result
    ? computeCards({ issues: result.issues, prs: result.prs, inProgressLabel })
    : [];
  const cardByKey = new Map<IssueKey, Card>(issueCards.map((c) => [c.key, c]));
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
        issueCard: issueK ? (cardByKey.get(issueK) ?? null) : null,
        prListFailed: result?.prListFailed ?? false,
        inProgressLabel,
      }),
    );
  }
  return { issueCards, computed };
}

/** 最後に成功した取得結果と DB の最新のタスクから、カードとエラー欄を組み立てる（reconcile はしない） */
function composeBoard(): { cards: Card[]; errors: RepoError[] } {
  const records = taskStore?.list() ?? [];
  const result = lastFetch;
  // 致命的エラーの回は、Issue カードは前回の結果のまま、タスクの紐づけは全部状態不明にする
  const { issueCards, computed: fetchedComputed } = computeStages(records, result);
  const fatalRound = statusError !== null;
  const computed = selectBoardComputed(fatalRound, records, fetchedComputed);
  const cards = buildBoard({
    issueCards,
    tasks: records,
    linkedIssues: fatalRound ? new Map() : (result?.linkedIssues ?? new Map()),
    linkedPrs: fatalRound ? new Map() : (result?.linkedPrs ?? new Map()),
    computed,
  });
  const errors = buildBoardErrors({
    statusError,
    fetchErrors: result?.errors ?? [],
    conflictCount: records.filter((t) => isConflict(t.stage, stageOf(computed, t.id))).length,
    lookupOverflow: result?.lookupOverflow ?? 0,
  });
  return { cards, errors };
}

/** 操作のあとにボードを組み直して送る（reconcile・通知の判定はしない） */
function publishBoard(loading: boolean = snapshot.loading): void {
  const { cards, errors } = composeBoard();
  setSnapshot({ cards, errors, fetchedAt: snapshot.fetchedAt, loading });
}

/** 計算ステージが前回と変わったタスクだけ、保存済みステージを上書きする */
function reconcileTasks(result: FetchResult): void {
  if (!taskStore) return;
  const records = taskStore.list();
  const { computed } = computeStages(records, result);
  for (const t of records) {
    const r = reconcileStage(t, stageOf(computed, t.id));
    if (r.changed) taskStore.applyReconcile(t.id, r.stage, r.lastComputedStage);
  }
}

async function doRefresh(): Promise<void> {
  if (!config || !taskStore) return;
  setSnapshot({ ...snapshot, loading: true });
  const result = await fetchAll(config.repos, taskStore.list());
  if (result.fatal) {
    // 致命的エラーの回は reconcile・通知の判定・結果の保存をしない
    statusError = { repo: null, message: result.fatal.message };
    publishBoard(false);
    return;
  }
  statusError = null;
  lastFetch = result;
  // await の後は同期処理だけで、DB から読み直して reconcile する（取得中の手動変更を上書きしない）
  reconcileTasks(result);
  const { cards, errors } = composeBoard();
  notifyNewlyReady(newlyReady(prevReadyKeys, cards));
  prevReadyKeys = new Set(cards.filter((c) => c.stage === 'ready').map((c) => c.key));
  setSnapshot({ cards, errors, fetchedAt: new Date().toISOString(), loading: false });
}

/** 自分の操作で「着手可能」になったカードを、通知しないように前回の集合へ足す */
function suppressReadyNotice(op: ReadyNoticeOp): void {
  for (const key of readyKeysToSuppress(op)) prevReadyKeys?.add(key);
}

function cardLabel(c: Card): string {
  return c.repo !== null ? `${c.repo}#${c.number} ${c.title}` : c.title;
}

function notifyNewlyReady(cards: BoardSnapshot['cards']): void {
  if (cards.length === 0 || !Notification.isSupported()) return;
  const first = cards[0];
  if (!first) return;
  const body =
    cards.length === 1 ? cardLabel(first) : `${cardLabel(first)} ほか ${cards.length - 1} 件`;
  const n = new Notification({ title: '着手可能になりました', body, silent: false });
  n.on('click', () => {
    showWindow();
    mainWindow?.webContents.send(IPC.boardFocus, first.key);
  });
  n.show();
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 860,
    show: false,
    title: 'naniyaru',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  // ウィンドウ内での遷移・新規ウィンドウは禁止。https のリンクだけ既定ブラウザで開く
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });

  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  // 自動更新の準備ができていれば、ウィンドウを閉じたタイミングで入れ替える
  win.on('hide', () => void updater?.onWindowHidden());

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (isDev && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  return win;
}

function showWindow(): void {
  if (!mainWindow) mainWindow = createWindow();
  mainWindow.show();
  mainWindow.focus();
  app.focus({ steal: true });
}

function toggleWindow(): void {
  if (mainWindow?.isVisible() && mainWindow.isFocused()) mainWindow.hide();
  else showWindow();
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
  trayMenu = Menu.buildFromTemplate([
    { label: 'ウィンドウを開く', click: showWindow },
    { label: '今すぐ更新', click: () => void refresh() },
    { type: 'separator' },
    { label: `naniyaru v${app.getVersion()}`, enabled: false },
    ...updateMenuItems(),
    { type: 'separator' },
    { label: '終了', role: 'quit' },
  ]);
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
    isWindowVisible: () => mainWindow?.isVisible() ?? false,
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

/** IPC の送り元が自アプリのメインウィンドウか */
function fromMainWindow(event: IpcMainInvokeEvent): boolean {
  return mainWindow !== null && event.sender === mainWindow.webContents;
}

function registerIpc(): void {
  ipcMain.handle(IPC.boardGet, (event) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    return snapshot;
  });
  ipcMain.handle(IPC.boardRefresh, async (event) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    await refresh();
  });
  ipcMain.handle(IPC.notesGetAll, (event) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    return notes?.getAll() ?? {};
  });
  ipcMain.handle(IPC.notesSet, (event, repo: unknown, issueNumber: unknown, memo: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    if (
      typeof repo !== 'string' ||
      !REPO_NAME_RE.test(repo) ||
      typeof issueNumber !== 'number' ||
      !Number.isSafeInteger(issueNumber) ||
      issueNumber <= 0 ||
      typeof memo !== 'string' ||
      memo.length > MAX_MEMO_LENGTH
    ) {
      throw new Error('invalid note');
    }
    notes?.set(repo, issueNumber, memo);
  });
  ipcMain.handle(IPC.linkOpen, async (event, url: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    if (typeof url !== 'string' || !isAllowedExternalUrl(url)) throw new Error('https only');
    await shell.openExternal(url);
  });
  registerTaskIpc();
}

const MAX_LINK_INPUT_LENGTH = 500;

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

function currentTask(id: number): TaskRecord | undefined {
  return requireTaskStore()
    .list()
    .find((t) => t.id === id);
}

/** 紐付けの入力を検証して保存する。text が null なら外す */
function linkTask(kind: 'issue' | 'pr', id: unknown, text: unknown): LinkResult {
  if (!isTaskId(id)) throw new Error('invalid id');
  if (text !== null && (typeof text !== 'string' || text.length > MAX_LINK_INPUT_LENGTH)) {
    throw new Error('invalid link');
  }
  const store = requireTaskStore();
  const task = currentTask(id);
  if (!task) throw new Error('task not found');
  let ref: IssueRef | null = null;
  if (text !== null) {
    if (!config) throw new Error('config not loaded');
    const checked = validateLinkInput(text, kind, config.repos);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    ref = checked.ref;
  }
  // Issue の紐付けを外すとき、その Issue のカードが「着手可能」で戻っても通知しない
  if (kind === 'issue' && ref === null) {
    suppressReadyNotice({ kind: 'unlinkIssue', issue: task.issue });
  }
  const result = kind === 'issue' ? store.linkIssue(id, ref) : store.linkPr(id, ref);
  if (result.ok) {
    publishBoard();
    refreshAfterLinkChange();
  }
  return result;
}

function registerTaskIpc(): void {
  ipcMain.handle(IPC.tasksCreate, (event, title: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    const id = requireTaskStore().create(requireTitle(title));
    // 新しいタスクは「着手可能」で作られるが、通知はしない
    suppressReadyNotice({ kind: 'create', id });
    publishBoard();
  });
  ipcMain.handle(IPC.tasksRename, (event, id: unknown, title: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    if (!isTaskId(id)) throw new Error('invalid id');
    requireTaskStore().rename(id, requireTitle(title));
    publishBoard();
  });
  ipcMain.handle(IPC.tasksSetStage, (event, id: unknown, stage: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    if (!isTaskId(id) || !isStage(stage)) throw new Error('invalid stage');
    requireTaskStore().setStage(id, stage);
    suppressReadyNotice({ kind: 'setStage', id, stage });
    publishBoard();
  });
  ipcMain.handle(IPC.tasksLinkIssue, (event, id: unknown, text: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    return linkTask('issue', id, text);
  });
  ipcMain.handle(IPC.tasksLinkPr, (event, id: unknown, text: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    return linkTask('pr', id, text);
  });
  ipcMain.handle(IPC.tasksSetMemo, (event, id: unknown, memo: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    if (!isTaskId(id) || typeof memo !== 'string' || memo.length > MAX_MEMO_LENGTH) {
      throw new Error('invalid memo');
    }
    requireTaskStore().setMemo(id, memo);
    publishBoard();
  });
  ipcMain.handle(IPC.tasksComplete, (event, id: unknown) => {
    if (!fromMainWindow(event)) throw new Error('forbidden');
    if (!isTaskId(id)) throw new Error('invalid id');
    const task = currentTask(id);
    if (!task) throw new Error('task not found');
    // 完了で Issue のカードが「着手可能」で戻っても通知しない
    suppressReadyNotice({ kind: 'complete', issue: task.issue });
    requireTaskStore().complete(id);
    publishBoard();
  });
}

function startPolling(intervalSec: number): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => void refresh(), intervalSec * 1000);
}

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (pollTimer) clearInterval(pollTimer);
  db?.close();
});

// 全ウィンドウを閉じても常駐し続ける
app.on('window-all-closed', () => undefined);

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
  app.on('second-instance', showWindow);
  // 起動中に Finder / Launchpad から再度開かれたとき
  app.on('activate', showWindow);

  void app.whenReady().then(() => {
    if (process.platform === 'darwin') app.dock?.hide();
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));

    const userData = app.getPath('userData');
    db = openDatabase(userData);
    notes = openNotesStore(db);
    taskStore = openTaskStore(db);
    registerIpc();
    tray = createTray();
    mainWindow = createWindow();

    const loaded = loadConfig(userData, isDev ? app.getAppPath() : null);
    if (!loaded.ok) {
      statusError = { repo: null, message: loaded.message };
      publishBoard(false);
      showWindow();
      return;
    }
    config = loaded.config;

    try {
      if (!globalShortcut.register(config.shortcut, showWindow)) {
        persistentErrors.push({
          repo: null,
          message: `グローバルショートカット ${config.shortcut} を登録できませんでした（他のアプリが使用中の可能性）。`,
        });
      }
    } catch {
      persistentErrors.push({
        repo: null,
        message: `shortcut の値 ${config.shortcut} を解釈できません（例: CommandOrControl+Shift+T）。`,
      });
    }

    void refresh();
    startPolling(config.pollIntervalSec);
    setupUpdater(config.autoUpdate);

    const updatedTo = process.argv
      .find((a) => a.startsWith(UPDATED_ARG))
      ?.slice(UPDATED_ARG.length);
    if (updatedTo) {
      // 自動更新後の再起動では、作業の邪魔をしないようウィンドウを出さない
      notify(
        `naniyaru を v${app.getVersion()} に更新しました`,
        'クリックでウィンドウを開きます。',
        showWindow,
      );
    } else {
      showWindow();
    }
  });
});
