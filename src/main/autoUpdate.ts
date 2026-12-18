import {
  checkForUpdate,
  currentBundlePath,
  downloadAndVerify,
  replaceBundle,
  type LatestRelease,
} from './updater';

export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'upToDate' }
  | { kind: 'available'; release: LatestRelease }
  | { kind: 'downloading'; release: LatestRelease }
  | { kind: 'ready'; release: LatestRelease; appPath: string }
  | { kind: 'installing'; release: LatestRelease }
  | { kind: 'error'; message: string };

export interface UpdateControllerDeps {
  currentVersion: string;
  exePath: string;
  autoUpdate: boolean;
  isWindowVisible: () => boolean;
  onChange: (state: UpdateState) => void;
  /** 新しい版が見つかった（手動モード）ときの通知 */
  onAvailable: (release: LatestRelease) => void;
  /** 入れ替え完了後に呼ぶ。呼び出し側で新しい .app（bundlePath）の起動と終了を行う */
  relaunch: (release: LatestRelease, bundlePath: string) => void;
}

/**
 * 更新の状態遷移。
 * 自動モード: 確認 → ダウンロード・検証 → ウィンドウが閉じているときに入れ替えて再起動
 * 手動モード: 確認 → 通知 → メニューから「ダウンロードして更新」
 */
export class UpdateController {
  private state: UpdateState = { kind: 'idle' };

  constructor(private readonly deps: UpdateControllerDeps) {}

  get current(): UpdateState {
    return this.state;
  }

  private set(next: UpdateState): void {
    this.state = next;
    this.deps.onChange(next);
  }

  private busy(): boolean {
    const k = this.state.kind;
    return k === 'checking' || k === 'downloading' || k === 'installing' || k === 'ready';
  }

  async check(): Promise<void> {
    if (this.busy()) return;
    this.set({ kind: 'checking' });
    const res = await checkForUpdate(this.deps.currentVersion);
    if (!res.ok) {
      this.set({ kind: 'error', message: res.message });
      return;
    }
    if (!res.value) {
      this.set({ kind: 'upToDate' });
      return;
    }
    this.set({ kind: 'available', release: res.value });
    if (this.deps.autoUpdate) await this.download(false);
    else this.deps.onAvailable(res.value);
  }

  /** ダウンロードと検証。installNow なら完了後すぐ入れ替える */
  async download(installNow: boolean): Promise<void> {
    if (this.state.kind !== 'available') return;
    const release = this.state.release;
    this.set({ kind: 'downloading', release });
    const res = await downloadAndVerify(release);
    if (!res.ok) {
      this.set({ kind: 'error', message: res.message });
      return;
    }
    this.set({ kind: 'ready', release, appPath: res.value });
    if (installNow || !this.deps.isWindowVisible()) await this.install();
  }

  /** ウィンドウが閉じられたとき。自動モードで準備済みなら入れ替える */
  async onWindowHidden(): Promise<void> {
    if (this.deps.autoUpdate && this.state.kind === 'ready') await this.install();
  }

  async install(): Promise<void> {
    if (this.state.kind !== 'ready') return;
    const { release, appPath } = this.state;
    const bundle = currentBundlePath(this.deps.exePath);
    if (!bundle) {
      this.set({ kind: 'error', message: '.app として起動していないため更新できません。' });
      return;
    }
    this.set({ kind: 'installing', release });
    const res = await replaceBundle(bundle, appPath);
    if (!res.ok) {
      this.set({ kind: 'error', message: res.message });
      return;
    }
    this.deps.relaunch(release, bundle);
  }
}
