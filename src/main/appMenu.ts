import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { fullScreenMenuLabel } from '../shared/menuLabel';

/** 「プロジェクト設定…」の id（前面がプロジェクトのウィンドウでないとき＝作成画面・前面なしは押せなくする） */
export const MENU_ID_PROJECT_SETTINGS = 'project-settings';
/** 「今すぐ更新」の id（押せなくする条件は MENU_ID_PROJECT_SETTINGS と同じ） */
export const MENU_ID_REFRESH_FRONT = 'refresh-front';

export interface AppMenuDeps {
  /** id 順 */
  projects: readonly { id: number; name: string }[];
  /** 前面のプロジェクトのウィンドウに設定パネルを開かせる（前面が作成画面・無しなら何もしない） */
  openSettings: () => void;
  openCreate: () => void;
  /** 前面のプロジェクトだけを取得し直す */
  refreshFront: () => void;
  openProject: (projectId: number) => void;
  /** 前面のウィンドウがフルスクリーンか（「表示」のフルスクリーンの項目の文言に使う） */
  frontIsFullScreen: boolean;
}

/**
 * アプリメニュー（Dock に出ている＝ウィンドウを開いている間だけ画面上部に出る）。
 * 「ウィンドウ」は role: 'windowMenu' だとプロジェクト一覧を足せないので、標準項目を個別の role で並べる
 */
export function buildAppMenu(deps: AppMenuDeps): Menu {
  const projectItems: MenuItemConstructorOptions[] = deps.projects.map((p) => ({
    label: p.name,
    click: () => deps.openProject(p.id),
  }));
  // ⌘W は close を発火するので、閉じるボタンと同じ挙動（ボードは hide、作成画面は破棄）になる
  const windowItems: MenuItemConstructorOptions[] = [
    { role: 'minimize', label: '最小化' },
    { role: 'close', label: '閉じる' },
  ];
  if (projectItems.length > 0) windowItems.push({ type: 'separator' }, ...projectItems);
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: 'バージョン情報' },
        { type: 'separator' },
        {
          id: MENU_ID_PROJECT_SETTINGS,
          label: 'プロジェクト設定…',
          accelerator: 'CommandOrControl+,',
          click: deps.openSettings,
        },
        { label: '新しいプロジェクト…', accelerator: 'CommandOrControl+N', click: deps.openCreate },
        { type: 'separator' },
        { role: 'quit', label: '終了' },
      ],
    },
    {
      label: '編集',
      submenu: [
        { role: 'undo', label: '取り消す' },
        { role: 'redo', label: 'やり直す' },
        { type: 'separator' },
        { role: 'cut', label: 'カット' },
        { role: 'copy', label: 'コピー' },
        { role: 'paste', label: 'ペースト' },
        { role: 'selectAll', label: 'すべてを選択' },
      ],
    },
    {
      label: '表示',
      submenu: [
        {
          id: MENU_ID_REFRESH_FRONT,
          label: '今すぐ更新',
          accelerator: 'CommandOrControl+R',
          click: deps.refreshFront,
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: fullScreenMenuLabel(deps.frontIsFullScreen) },
      ],
    },
    {
      label: 'ウィンドウ',
      submenu: windowItems,
    },
  ];
  return Menu.buildFromTemplate(template);
}
