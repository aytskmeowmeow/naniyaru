/** タスクの id から、そのカードの「編集」ボタン（CardView が data-edit-task-id を付ける）を引く CSS セレクタ。カードは列を移ると作り直される */
export function editButtonSelector(taskId: number): string {
  return `[data-edit-task-id="${taskId}"]`;
}

/**
 * 編集ビューを閉じた後に「編集」ボタンへフォーカスを戻すか（D20）。
 * このタスクの「完了」で閉じたときは戻さない（カードが消えるため）。
 * タスクがボードから消えて閉じるとき（D14）は、applyBoard が先に編集中の id を null にするので、
 * 閉じる操作（closeEditorRestoringFocus）が冒頭で抜けて、この判定には来ない。
 * 設定のパネルを開くために閉じるとき（D19）も、この判定を通さず戻さない
 */
export function shouldRestoreEditFocus(taskId: number, completingId: number | null): boolean {
  return completingId !== taskId;
}
