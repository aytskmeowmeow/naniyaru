# ADR-0070. 計算ステージは PR・作業中ラベル・Issue の状態だけで決め、GitHub のブロッカーは使わない

- 状態: 有効
- 決定日: 2027-01-01
- 出典: docs/local-tasks「ステージ」（Q3・R3・R5）、docs/release-wait-stage D1・D5・D7、docs/backlog-and-block D8（design.md の決定事項）、docs/backlog-and-block「計算ステージ」、docs/task-block D4（design.md の決定事項）
- 置き換え元: ADR-0066
- テスト: 既存。`tests/acceptance/shared/backlogStage.acceptance.test.ts` の `it('AC-2: 計算ステージは PR・作業中ラベル・Issue の状態で決まる')`、`tests/acceptance/main/backlogStage.acceptance.test.ts` の `describe('GitHub のブロッカーを使わない（受け入れ）')`、`tests/acceptance/shared/releaseWaitStage.acceptance.test.ts` の `it('AC-2: PR が merged で Issue が closed または無いときだけ「リリース待ち」になる')`・`it('AC-4: 担当者がいても、計算ステージはラベルだけで決まる')`・`it('AC-5: 担当者のいるタスクも「着手 N」と通知の対象になる')`、`tests/acceptance/main/releaseWaitStage.acceptance.test.ts` の `it('AC-4: 担当者のいる Issue も、担当者のいない Issue と同じく「バックログ」で作られる')`、`src/shared/task.test.ts` の `describe('computeTaskStage')`（Issue のルール、紐づけ PR が open ならマージ待ち、closing PR との二重計上なし、Issue が closed の場合、紐づけ PR が merged の場合）、`src/shared/stage.test.ts` の `describe('decideStage')`・`describe('computeIssues: ステージ判定')`（Issue のルール）

## 決定

- 紐づけた Issue が open なら、マージ待ち（open の PR あり）> 作業中（作業中ラベルあり）> 着手前 の順に見て、最初に当てはまったものにする。紐づけた PR が merged でも、Issue が open の間はこの順で決める
- タスクに紐づけた PR が open なら、その PR が Issue を `Closes #n` で参照していなくても「PR あり」として数える
- Issue なし、または紐づけた Issue が closed なら、紐づけた PR の状態で決める
  - open ならマージ待ち
  - merged ならリリース待ち
- それ以外（マージせずに閉じた PR、PR を紐づけずに Issue が closed、Issue も PR も紐づいていない）は、計算ステージを持たない。タスクに紐づけず `Closes #n` だけで Issue とつながっている PR は、マージされてもリリース待ちにしない
- 計算ステージが「バックログ」になることは無い（ADR-0069）
- GitHub の blocked by と、Issue 本文の「Blocked by」行は計算に使わない（ADR-0072）
- 担当者の有無は計算に使わない。担当者のいるタスクも、「着手前」にあってブロック中（ADR-0074）でなければ「着手 N」（ADR-0023）と「着手可能になりました」通知（ADR-0045）の対象になる

## 理由

- リポジトリをまたぐ構成では PR が Issue を閉じる参照を持たないことが多く、紐づけた open の PR を「PR あり」と見ないとマージ待ちにならないため
- Issue が open のうちはリリース待ちにしないので、複数の PR で進める Issue が途中の PR で移ることが少ない
- ブロッカーを見ないのは、ブロックの有無を進み具合とは別に扱い、naniyaru の中で完結させるため
- 担当者を見ないのは、個人のタスク管理ボードなので、他人のタスクが「着手前」に入ることはないため
