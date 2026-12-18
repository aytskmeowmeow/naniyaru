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
import { isAllowedExternalUrl, REPO_NAME_RE } from '../shared/parse';
import { computeCards, newlyReady } from '../shared/stage';
import type { BoardSnapshot, IssueKey, RepoError } from '../shared/types';
import { loadConfig, type AppConfig } from './config';
import { MAX_MEMO_LENGTH, openNotesStore, type NotesStore } from './db';
import { fetchAll } from './fetcher';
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
let notes: NotesStore | null = null;
let config: AppConfig | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let refreshing: Promise<void> | null = null;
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
  const hasError = snapshot.errors.length > 0 && snapshot.cards.length === 0;
  tray.setTitle(hasError ? '着手 !' : `着手 ${ready}`);
  tray.setToolTip(`着手可能: ${ready} 件`);
}

async function refresh(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = doRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function doRefresh(): Promise<void> {
  if (!config) return;
  setSnapshot({ ...snapshot, loading: true });
  const result = await fetchAll(config.repos);
  if (result.fatal) {
    setSnapshot({
      cards: snapshot.cards,
      errors: [{ repo: null, message: result.fatal.message }],
      fetchedAt: snapshot.fetchedAt,
      loading: false,
    });
    return;
  }
  const cards = computeCards({
    issues: result.issues,
    prs: result.prs,
    inProgressLabel: config.labels.inProgress,
  });
  notifyNewlyReady(newlyReady(prevReadyKeys, cards));
  prevReadyKeys = new Set(cards.filter((c) => c.stage === 'ready').map((c) => c.key));
  setSnapshot({
    cards,
    errors: result.errors,
    fetchedAt: new Date().toISOString(),
    loading: false,
  });
}

function notifyNewlyReady(cards: BoardSnapshot['cards']): void {
  if (cards.length === 0 || !Notification.isSupported()) return;
  const first = cards[0];
  if (!first) return;
  const body =
    cards.length === 1
      ? `${first.repo}#${first.number} ${first.title}`
      : `${first.repo}#${first.number} ${first.title} ほか ${cards.length - 1} 件`;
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
  notes?.close();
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
    notes = openNotesStore(userData);
    registerIpc();
    tray = createTray();
    mainWindow = createWindow();

    const loaded = loadConfig(userData, isDev ? app.getAppPath() : null);
    if (!loaded.ok) {
      setSnapshot({
        cards: [],
        errors: [{ repo: null, message: loaded.message }],
        fetchedAt: null,
        loading: false,
      });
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
