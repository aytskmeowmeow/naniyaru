# ADR-0067. タスクは手動で「完了」にしたときだけ完了し、リリースは検知せずカードの文言で完了を促す

- 状態: 有効
- 決定日: 2026-12-28
- 出典: docs/local-tasks「完了」（Q4・R6）、docs/release-wait-stage D3（design.md の決定事項）
- 置き換え元: ADR-0009
- テスト: 未作成（一部）。`tests/acceptance/shared/releaseWaitStage.acceptance.test.ts` の `it('AC-6: 「リリース待ち」のカードだけ、完了の文言が変わる')`、`src/shared/task.test.ts` の `describe('completionNotice')`（列ごとの文言）・`describe('isCompletable')`（Issue が closed、PR が merged / closed のとき完了にできる）・`describe('buildBoard')`（完了にできるかをカードが持つ）が確かめている。`src/main/db.test.ts` の `describe('完了は手動だけ（ADR-0067）')`（完了にしたタスクが未完了の一覧から消え行は残る、自動の上書きの書き込みでは完了にならない）が DB の読み書きを確かめている。取得の流れ全体（`src/main/index.ts`）で Issue / PR の状態が変わっても完了にならないこと、カードに文言が出る画面は未作成

## 決定

- タスクは手動で「完了」にしたときだけ完了し、ボードから消える。Issue / PR の状態が変わっても、自動では完了にしない
- リリースは検知しない。リリースしたら手動で完了にする
- カードには、完了について次の文言を出す
  - 「リリース待ち」の列にあるカード: 「リリースしたら完了にしてください」。「完了にできます」は出さない
  - それ以外の列で、紐づけた Issue が closed、または紐づけた PR が merged / closed のカード: 「完了にできます」

## 理由

- 自動で完了にしないのは、PR の出し直しや、Issue を閉じても作業が残る場合に、勝手に消えないようにするため
- 「リリース待ち」で文言を変えるのは、リリース前なのに完了を促さないため
- リリースを検知しないのは、GitHub の Release の取得は範囲が大きいため
