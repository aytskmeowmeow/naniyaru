# ADR-0073. 新しいタスクは「バックログ」で作り、インポートで進んでいるものだけ計算ステージの列に入れる

- 状態: 有効
- 決定日: 2026-12-29
- 出典: docs/backlog-and-block D4（design.md の決定事項）、docs/backlog-and-block「新しいタスク」
- 置き換え元: なし
- テスト: 既存。`tests/acceptance/main/backlogStage.acceptance.test.ts` の `describe('新しいタスクの初期ステージ（受け入れ）')`、`tests/acceptance/cli/backlogStage.acceptance.test.ts` の `it('AC-8 (b)(c): --stage なしは「バックログ」、--stage ready は「着手前」で作る')`、`src/shared/task.test.ts` の `describe('importInitialStage')`

## 決定

- 画面で作るタスクと、CLI でステージを指定せずに作るタスクは「バックログ」で作る。CLI でステージを指定したときは、その列で作る
- Issue のインポート（ADR-0064）では、計算ステージ（ADR-0070）が「作業中」「マージ待ち」ならその列に、「着手前」または計算できないときは「バックログ」に入れる。前回の計算ステージには計算した値を保存し、計算できなければ持たない

## 理由

- 作った直後は要件が決まっていないことが多く、「着手 N」（ADR-0023）にまだ始められないタスクを混ぜないため
