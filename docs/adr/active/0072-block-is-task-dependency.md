# ADR-0072. ブロックは naniyaru のタスク間の依存関係だけで表し、GitHub の blocked by は取得も表示もしない

- 状態: 有効
- 決定日: 2026-12-29
- 出典: docs/backlog-and-block D1・D8・D9（design.md の決定事項）
- 置き換え元: ADR-0030
- テスト: 未作成（一部）。既存: `tests/acceptance/main/backlogStage.acceptance.test.ts` の `describe('GitHub のブロッカーを使わない（受け入れ）')`（取得とインポートで問い合わせず、計算ステージ・カード・エラーに出てこない）、`src/main/fetcher.test.ts` の `describe('fetchAll の依存関係')`、`src/main/issueImporter.test.ts` の `it('クエリに依存関係の項目を含めない')`。未作成: カードにブロッカーの欄と警告が出ないこと（画面）

## 決定

- ブロックは「ほかのタスクを待っている」という依存関係で表す。相手を指定しない、手動のブロックの印は作らない
- ブロックの有無は、GitHub の blocked by に頼らず、naniyaru のタスク間の依存関係（ADR-0061）だけで決める
- GitHub の blocked by / blocking の取得・表示・警告と、Issue 本文の「Blocked by」行の読み取りはしない。GitHub に設定済みの関係は naniyaru に取り込まない

## 理由

- ブロッカーは依存関係の一部で、相手はほかのチケットとして表したいため
- ブロックを naniyaru の中で完結させるため

## 影響・制約

- 依存関係の登録と、ブロックの判定・表示・CLI はまだ無い。それまではブロックを表す手段が無く、待っているタスクも「着手前」にあれば「着手 N」（ADR-0023）に入る
