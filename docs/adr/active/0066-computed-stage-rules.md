# ADR-0066. 計算ステージは Issue と PR の状態だけで決め、紐づけた PR がマージ済みで Issue が開いていなければ「リリース待ち」にする

- 状態: 有効
- 決定日: 2026-12-28
- 出典: docs/local-tasks「ステージ」（Q3・R3・R5）、docs/release-wait-stage D1・D5・D7（design.md の決定事項）
- 置き換え元: ADR-0006
- テスト: 未作成（一部）。`tests/acceptance/shared/releaseWaitStage.acceptance.test.ts` の `it('AC-2: PR が merged で Issue が closed または無いときだけ「リリース待ち」になる')`・`it('AC-4: 担当者がいても、計算ステージはブロッカー・ラベルだけで決まる')`・`it('AC-5: 担当者のいるタスクも「着手 N」と通知の対象になる')`、`tests/acceptance/main/releaseWaitStage.acceptance.test.ts` の `it('AC-4: 担当者のいる Issue をインポートすると「着手可能」で作られる')`、`src/shared/task.test.ts` の `describe('computeTaskStage')`（Issue のルール、ブロッカーあり、紐づけ PR が open ならマージ待ち、closing PR との二重計上なし、Issue が closed の場合、紐づけ PR が merged の場合）と、`src/shared/stage.test.ts` の `describe('computeIssues: ステージ判定')`（Issue のルール）が確かめている。依存関係を GitHub から取れず本文の「Blocked by」行で代用した場合も同じ計算になること（状態不明にならないこと）を、タスクの計算ステージとして確かめるテストは無い

## 決定

- 紐づけた Issue が open なら、待機（open のブロッカーあり）> マージ待ち（open の PR あり）> 作業中（作業中ラベルあり）> 着手可能 の順に見て、最初に当てはまったものにする。紐づけた PR が merged でも、Issue が open の間はこの順で決める
- タスクに紐づけた PR が open なら、その PR が Issue を `Closes #n` で参照していなくても「PR あり」として数える
- Issue なし、または紐づけた Issue が closed なら、紐づけた PR の状態で決める
  - open ならマージ待ち
  - merged ならリリース待ち
- それ以外（マージせずに閉じた PR、PR を紐づけずに Issue が closed、Issue も PR も紐づいていない）は、計算ステージを持たない。タスクに紐づけず `Closes #n` だけで Issue とつながっている PR は、マージされてもリリース待ちにしない
- 担当者の有無は計算に使わない。担当者のいるタスクも、着手可能なら「着手 N」（ADR-0023）と「着手可能になりました」通知（ADR-0045）の対象になる
- 依存関係（blocked by）を GitHub から取れず、本文の「Blocked by」行で代用した場合は、代用した結果で計算する。状態不明にはしない

## 理由

- リポジトリをまたぐ構成では PR が Issue を閉じる参照を持たないことが多く、紐づけた open の PR を「PR あり」と見ないとマージ待ちにならないため
- Issue が open のうちはリリース待ちにしないので、複数の PR で進める Issue が途中の PR で移ることが少ない
- 担当者を見ないのは、個人のタスク管理ボードなので、他人のタスクが着手可能に入ることはないため
