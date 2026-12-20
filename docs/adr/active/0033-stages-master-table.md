# ADR-0033. ステージの値は `stages` マスタテーブルで持ち、`tasks` から外部キーで参照する

- 状態: 有効
- 決定日: 2026-12-19
- 出典: docs/db-review「ステージのマスタテーブル」
- 置き換え元: なし
- テスト: 既存。`src/main/db.test.ts` の `describe('stages マスタ（ADR-0033）')`（新しい空の DB に 5 つのステージが入る、`tasks.stage` / `last_computed_stage` に `stages` に無い値を入れると外部キー違反になる、使用中のステージの削除が拒否される、`archived_tasks` の `stage` / `last_computed_stage` には外部キーが付かない）

## 決定

- ステージの値を `stages` マスタテーブルで持ち、`tasks.stage` から外部キーで参照する
- `stages` の主キーはステージ名（TEXT）そのものにする
- `tasks.last_computed_stage` も `stages` を参照する。NULL は許す
  - NULL は「前回計算したときにステージを決める材料が無かった（Issue なし、または Issue が closed で open の PR もなし）、またはまだ計算していない」を表す。段階ではない
  - 計算できなかった状態（`'unknown'`）を記録するエラー用の列は足さない
- `archived_tasks` の `stage` / `last_computed_stage` には外部キーを付けない

## 理由

- マスタテーブルにすると、ステージの追加は `stages` への INSERT だけで済み、名前の変更は `ON UPDATE CASCADE` で `tasks` が追従し、使用中のステージの削除は `ON DELETE RESTRICT` で DB が拒否する。CHECK 制約はステージを変えるたびに `tasks` の作り直しが要る。アプリ側だけで直す案は不正な値の混入を防げない
- 主キーを名前にするのは、数値 id にするとコード側で id と名前の対応づけが増えるため
- エラー用の列を足さないのは、取得のたびにメモリ上で計算し直していて、再起動後は次の取得で計算し直されるので、保存しても読む場面がなく、取得のたびに DB への書き込みが増えるため
- アーカイブ側に外部キーを付けないのは、付けると保管データがステージの削除を止めたり、名前の変更で保管データまで書き換わったりするため

## 影響・制約

- 起動時にコードのステージ一覧と `stages` の中身を突き合わせる（ADR-0034）
