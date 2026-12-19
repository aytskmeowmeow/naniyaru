# ADR-0006. 計算ステージは Issue と同じルールで決め、open の紐づけ PR は「PR あり」として数える

- 状態: 有効
- 決定日: 2026-12-18
- 出典: docs/local-tasks「ステージ」（Q3・R3・R5）
- 置き換え元: なし
- テスト: 未作成（一部）。`src/shared/task.test.ts` の `describe('computeTaskStage')`（Issue のルール、ブロッカーあり、紐づけ PR が open ならマージ待ち、closing PR との二重計上なし、Issue が closed の場合）と、`src/shared/stage.test.ts` の `describe('computeCards: ステージ判定')`（既存の Issue のルール）が確かめている。依存関係を GitHub から取れず本文の「Blocked by」行で代用した場合も同じ計算になること（状態不明にならないこと）を、タスクの計算ステージとして確かめるテストは無い

## 決定

- 計算ステージは既存の Issue と同じルールで決める（待機 > マージ待ち > 作業中 > 担当者あり > 着手可能）
- タスクに紐づけた PR が open なら、その PR が Issue を `Closes #n` で参照していなくても「PR あり」として数える（リポジトリをまたぐ構成では、PR が Issue を閉じないことが多いため）
- Issue なし、または紐づけた Issue が closed で、紐づけた PR が open ならマージ待ち
- 依存関係（blocked by）を GitHub から取れず、本文の「Blocked by」行で代用した場合は、Issue のカードと同じく代用した結果で計算する。状態不明にはしない

## 理由

- リポジトリをまたぐ構成では PR が Issue を閉じる参照を持たないことが多く、紐づけた open の PR を「PR あり」と見ないとマージ待ちにならないため
