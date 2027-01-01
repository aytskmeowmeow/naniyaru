# ADR-0023. メニューバーの「着手 N」は全プロジェクトの「着手前」にあってブロック中でないタスクのカードの合計にする

- 状態: 有効
- 決定日: 2027-01-01
- 出典: docs/projects「メニューバーと通知」、docs/local-tasks「メニューバーと通知」（R4）、docs/tasks-only-board D7（design.md の決定事項）、docs/backlog-and-block D6・D11（design.md の決定事項）、docs/task-block D4（design.md の決定事項）
- 置き換え元: なし
- テスト: 未作成（一部）。既存: `tests/acceptance/shared/backlogStage.acceptance.test.ts` の `it('AC-6: 「着手 N」と通知の対象は「着手前」のカードだけ')`、`tests/acceptance/shared/taskBlock.acceptance.test.ts` の `it('AC-10: 「着手前」にあってブロック中でないカードだけを対象にする')`、`src/shared/project.test.ts` の `describe('sumReady')`（複数プロジェクトの「着手前」のカードの合計、バックログとブロック中は含めない）。未作成: ツールチップの文言（`src/main/index.ts`）

## 決定

- メニューバーの「着手 N」は、全プロジェクトの「着手前」にあるタスクのカードの合計にする。「バックログ」と、ブロック中（ADR-0074）のカードは数えない。ウィンドウを閉じているプロジェクトも数える
- ボードにはタスクのカードだけが並ぶ（ADR-0043）ので、タスクになっていない Issue は数えない
- メニューバーのツールチップの文言は「着手可能: N 件」にする

## 理由

- 実際に始められるものだけを知らせるため
- ツールチップを「着手可能」と書くのは、数えるのは今着手できるものなので意味が合い、通知の文言（ADR-0045）とも揃うため
