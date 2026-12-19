/** リポジトリ入力欄の値から、空行（空白だけを含む）を除いた入力を返す */
export function nonEmptyRepoTexts(inputs: readonly string[]): string[] {
  return inputs.map((t) => t.trim()).filter((t) => t !== '');
}

/** 改行区切りの拒否理由を、空行を除いて 1 行ずつに分ける */
export function splitReasonLines(reason: string): string[] {
  return reason
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
}
