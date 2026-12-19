import { app, BrowserWindow, shell, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { isAllowedExternalUrl } from '../shared/parse';
import type { IssueKey } from '../shared/types';

/** IPC の送り元の文脈（main の内部だけで使う。名前・エラーは持たず、送るときに WindowContext を作る） */
export type SenderContext = { kind: 'board'; projectId: number } | { kind: 'create' };

const CREATE_WINDOW_TITLE = '新しいプロジェクト';

export interface WindowManagerDeps {
  isDev: boolean;
  /** 終了処理中か（閉じるのを妨げない・表示中の集合を保存しない） */
  isQuitting: () => boolean;
  /** 表示中のプロジェクトのウィンドウが変わったとき（openProjectIds の保存） */
  onShownProjectsChange: (projectIds: number[]) => void;
  /** 表示中のウィンドウ（作成画面を含む）が 1 → 0 になったとき（自動更新の入れ替え） */
  onAllHidden: () => void;
  /** プロジェクトのウィンドウが前面になったとき（lastOpenedProjectId の保存） */
  onBoardFocused: (projectId: number) => void;
}

/** 表示中か。最小化したウィンドウも開いたままとして数える */
export function isWindowShown(win: BrowserWindow): boolean {
  return !win.isDestroyed() && (win.isVisible() || win.isMinimized());
}

/**
 * ウィンドウ管理。projectId ↔ ウィンドウ、作成画面のウィンドウ 1 枚、送り元の特定、
 * 表示中の集合の再計算（Dock・openProjectIds・自動更新）を持つ。
 */
export class WindowManager {
  private readonly boards = new Map<number, BrowserWindow>();
  private createWin: BrowserWindow | null = null;
  /** webContents.id → 文脈 */
  private readonly senders = new Map<number, SenderContext>();
  /** webContents.id → 保留中のジャンプ先（読み込み前のウィンドウへの board:focus の代わり） */
  private readonly pendingFocus = new Map<number, IssueKey>();
  private shownCount = 0;

  constructor(private readonly deps: WindowManagerDeps) {}

  boardWindow(projectId: number): BrowserWindow | null {
    return this.boards.get(projectId) ?? null;
  }

  createWindow(): BrowserWindow | null {
    return this.createWin;
  }

  /** 送り元の文脈。知らない送り元なら null */
  senderContext(event: IpcMainInvokeEvent): SenderContext | null {
    return this.senders.get(event.sender.id) ?? null;
  }

  /** プロジェクトのウィンドウからの IPC だけを通し、その projectId を返す */
  requireBoardSender(event: IpcMainInvokeEvent): number {
    const ctx = this.senderContext(event);
    if (ctx?.kind !== 'board') throw new Error('forbidden');
    return ctx.projectId;
  }

  /** 作成画面のウィンドウからの IPC だけを通し、そのウィンドウを返す */
  requireCreateSender(event: IpcMainInvokeEvent): BrowserWindow {
    const ctx = this.senderContext(event);
    const win = this.createWin;
    if (ctx?.kind !== 'create' || !win || win.webContents !== event.sender) {
      throw new Error('forbidden');
    }
    return win;
  }

  /** 自アプリのウィンドウ（文脈によらない）からの IPC だけを通す */
  requireKnownSender(event: IpcMainInvokeEvent): SenderContext {
    const ctx = this.senderContext(event);
    if (!ctx) throw new Error('forbidden');
    return ctx;
  }

  /** 前面のウィンドウの文脈。無ければ null */
  focusedContext(): SenderContext | null {
    const win = BrowserWindow.getFocusedWindow();
    if (!win || win.isDestroyed()) return null;
    return this.senders.get(win.webContents.id) ?? null;
  }

  /** プロジェクトのウィンドウを取得する。無ければ作る（表示はしない） */
  ensureBoardWindow(projectId: number, name: string): BrowserWindow {
    const existing = this.boards.get(projectId);
    if (existing && !existing.isDestroyed()) return existing;
    const win = this.newWindow(name);
    this.boards.set(projectId, win);
    this.senders.set(win.webContents.id, { kind: 'board', projectId });
    return win;
  }

  /** 作成画面のウィンドウを取得する。無ければ作る（表示はしない） */
  ensureCreateWindow(): BrowserWindow {
    if (this.createWin && !this.createWin.isDestroyed()) return this.createWin;
    const win = this.newWindow(CREATE_WINDOW_TITLE);
    this.createWin = win;
    this.senders.set(win.webContents.id, { kind: 'create' });
    return win;
  }

  /** 作成画面のウィンドウを、作成したプロジェクトのボードに付け替える（リロードしない） */
  attachCreateToProject(win: BrowserWindow, projectId: number, name: string): void {
    if (this.createWin === win) this.createWin = null;
    this.boards.set(projectId, win);
    this.senders.set(win.webContents.id, { kind: 'board', projectId });
    win.setTitle(name);
    this.recompute();
  }

  setProjectTitle(projectId: number, name: string): void {
    const win = this.boards.get(projectId);
    if (win && !win.isDestroyed()) win.setTitle(name);
  }

  /** プロジェクトの削除後にそのウィンドウを破棄する（IPC の応答を返した後に呼ぶ） */
  destroyProjectWindow(projectId: number): void {
    const win = this.boards.get(projectId);
    if (win && !win.isDestroyed()) win.destroy();
  }

  setPendingFocus(win: BrowserWindow, key: IssueKey): void {
    if (!win.isDestroyed()) this.pendingFocus.set(win.webContents.id, key);
  }

  takePendingFocus(event: IpcMainInvokeEvent): IssueKey | null {
    const key = this.pendingFocus.get(event.sender.id) ?? null;
    this.pendingFocus.delete(event.sender.id);
    return key;
  }

  /** 表示中のウィンドウ（作成画面を含む）があるか */
  isAnyShown(): boolean {
    return this.shownWindows().length > 0;
  }

  /**
   * ウィンドウを出す。表示中のウィンドウが 0 枚なら Dock を出してから出す。
   * background なら前面に出さない（showInactive）
   */
  async present(win: BrowserWindow, options: { background: boolean }): Promise<void> {
    if (win.isDestroyed()) return;
    if (!this.isAnyShown()) await app.dock?.show();
    if (win.isDestroyed()) return;
    if (options.background) {
      win.showInactive();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    app.focus({ steal: true });
  }

  private shownWindows(): BrowserWindow[] {
    const all = [...this.boards.values()];
    if (this.createWin) all.push(this.createWin);
    return all.filter(isWindowShown);
  }

  /** 表示中の集合を数え直し、Dock・openProjectIds・自動更新に反映する */
  private recompute(): void {
    if (this.deps.isQuitting()) return;
    const prev = this.shownCount;
    this.shownCount = this.shownWindows().length;
    const shownProjects = [...this.boards.entries()]
      .filter(([, win]) => isWindowShown(win))
      .map(([id]) => id);
    this.deps.onShownProjectsChange(shownProjects);
    if (prev > 0 && this.shownCount === 0) {
      app.dock?.hide();
      this.deps.onAllHidden();
    }
  }

  private newWindow(title: string): BrowserWindow {
    const win = new BrowserWindow({
      width: 1400,
      height: 860,
      show: false,
      title,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    const wcId = win.webContents.id;

    // ウィンドウ内での遷移・新規ウィンドウは禁止。https のリンクだけ既定ブラウザで開く
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (url !== win.webContents.getURL()) event.preventDefault();
    });
    // タイトルはプロジェクト名（HTML の <title> で上書きさせない）
    win.on('page-title-updated', (event) => event.preventDefault());

    // 閉じる時点の文脈で決める（作成画面からボードへ付け替えた後も正しく扱うため）。
    // 終了処理中は閉じる。ボードは hide（renderer の状態を残す）、作成画面・不明は破棄
    win.on('close', (event) => {
      if (this.deps.isQuitting()) return;
      if (this.senders.get(wcId)?.kind === 'board') {
        event.preventDefault();
        win.hide();
      }
    });
    win.on('closed', () => {
      const ctx = this.senders.get(wcId);
      this.senders.delete(wcId);
      this.pendingFocus.delete(wcId);
      if (ctx?.kind === 'board' && this.boards.get(ctx.projectId) === win) {
        this.boards.delete(ctx.projectId);
      }
      if (this.createWin === win) this.createWin = null;
      this.recompute();
    });
    win.on('show', () => this.recompute());
    win.on('hide', () => this.recompute());
    win.on('minimize', () => this.recompute());
    win.on('restore', () => this.recompute());
    win.on('focus', () => {
      const ctx = this.senders.get(wcId);
      if (ctx?.kind === 'board') this.deps.onBoardFocused(ctx.projectId);
    });

    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (this.deps.isDev && devUrl) void win.loadURL(devUrl);
    else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
    return win;
  }
}
