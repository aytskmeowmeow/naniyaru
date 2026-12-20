# ADR-0037. タスクのリンクは、GitHub のリンクと表示するだけのリンクを別のテーブルで持つ

- 状態: 有効
- 決定日: 2026-12-19
- 出典: docs/db-review「リンク用のテーブル」
- 置き換え元: なし
- テスト: 既存。`src/main/db.test.ts` の `describe('リンク用のテーブル（ADR-0037）')`（版 1 の `tasks` / `archived_tasks` の Issue / PR の 4 列の中身が移行でリンク用のテーブルに写り 4 列が残らない、移行後のタスクの一覧で Issue / PR が `repo` と `number` で取れる、`(task_id, kind)` の重複が拒否され `task_urls` は 1 タスクに複数入る、アーカイブ側にも同じ形のテーブルがある）。`describe('1 タスクの Issue・PR は種類ごとに 0〜1 件（ADR-0002）')` も、紐づけたリンクがタスクの一覧で取れることを確かめている

## 決定

- `tasks` の `issue_repo` / `issue_number` / `pr_repo` / `pr_number` をやめ、リンクを 2 つのテーブルで持つ
  - `task_github_links(task_id, kind 'issue' / 'pr', repo, number)`: ステージの計算・カードの統合・メモの移動・「完了にできます」に使う GitHub の Issue / PR
  - `task_urls(task_id, url, 表示名)`: Notion など、表示するだけのリンク
- アーカイブ用に、リンクを保管するテーブルも作る
- 既存の 4 列の中身は `task_github_links` へ移し、アプリはこれまでどおり動く
- 件数の制約（1 タスクに Issue / PR はそれぞれ 0〜1 件、1 つの Issue / PR に未完了のタスクは 1 件まで）は ADR-0002・ADR-0003 に従う

## 理由

- 1 タスクに複数のリンクや GitHub 以外のリンクを足しやすくなる
- GitHub のリンクには制約があり、表示するだけのリンクには無い。テーブルを分けて、役割ごとに制約をかける
- GitHub のリンクは状態の取得と比較に repo と番号を使うので、URL 文字列ではなく分けて持つ

## 影響・制約

- Notion などのリンクを追加・表示する画面は、この決定の範囲に含まれない（DB の構造だけを決めている）
