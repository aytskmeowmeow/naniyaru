# ADR-0068. ステージの値は `stages` マスタテーブルで持ち、`tasks` から外部キーで参照する

- 状態: 有効
- 決定日: 2026-12-28
- 出典: docs/db-review「ステージのマスタテーブル」、docs/release-wait-stage D1（design.md の決定事項）、docs/release-wait-stage「DB」
- 置き換え元: ADR-0033
- テスト: 既存。`src/main/db.test.ts` の `describe('stages マスタ（ADR-0068）')`（新しい空の DB に 5 つのステージが入る、`tasks.stage` / `last_computed_stage` に `stages` に無い値を入れると外部キー違反になる、使用中のステージの削除が拒否される、`archived_tasks` の `stage` / `last_computed_stage` には外部キーが付かない）と `it('版 3 の移行で assigned が ready に移り、stages は新しい 5 つになる（archived_tasks は変えない）')`・`it('版 4 の移行で waiting が ready に移り、backlog が増える（archived_tasks は変えない）')`、`tests/acceptance/main/backlogStage.acceptance.test.ts` の `it('AC-10 (a): 新しい DB は版 4 で作られ、ステージは新しい 5 つになる')`、`tests/acceptance/main/releaseWaitStage.acceptance.test.ts` の `it('AC-7: 版 2 の DB の assigned が ready に移り、ほかのデータは変わらない')`（ステージを消す移行でも `archived_tasks` は変わらない）・`it('AC-8 (a): 新しい DB は最新の版で作られ、ステージは新しい 5 つになる')`

## 決定

- ステージの値を `stages` マスタテーブルで持ち、`tasks.stage` から外部キーで参照する
- `stages` の主キーはステージ名（TEXT）そのものにする
- `tasks.last_computed_stage` も `stages` を参照する。NULL は許す
  - NULL は「前回計算したときに計算ステージが無かった（ADR-0070）、またはまだ計算していない」を表す。段階ではない
  - 計算できなかった状態（`'unknown'`）を記録するエラー用の列は足さない
- `archived_tasks` の `stage` / `last_computed_stage` には外部キーを付けない。ステージを無くすときも、保管データの値は書き換えない

## 理由

- マスタテーブルにすると、ステージの追加は `stages` への INSERT だけで済み、名前の変更は `ON UPDATE CASCADE` で `tasks` が追従し、使用中のステージの削除は `ON DELETE RESTRICT` で DB が拒否する。CHECK 制約はステージを変えるたびに `tasks` の作り直しが要る。アプリ側だけで直す案は不正な値の混入を防げない
- 主キーを名前にするのは、数値 id にするとコード側で id と名前の対応づけが増えるため
- エラー用の列を足さないのは、取得のたびにメモリ上で計算し直していて、再起動後は次の取得で計算し直されるので、保存しても読む場面がなく、取得のたびに DB への書き込みが増えるため
- アーカイブ側に外部キーを付けないのは、付けると保管データがステージの削除を止めたり、名前の変更で保管データまで書き換わったりするため

## 影響・制約

- 起動時にコードのステージ一覧と `stages` の中身を突き合わせる（ADR-0034）
