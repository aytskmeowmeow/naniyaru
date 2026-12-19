/** 「表示」のフルスクリーンの項目の文言（フルスクリーン中は解除を示す） */
export function fullScreenMenuLabel(isFullScreen: boolean): string {
  return isFullScreen ? 'フルスクリーンを解除' : 'フルスクリーンにする';
}
