# ADR-0035. テーブル間の参照にはすべて外部キーを張り、DB を開くたびに `foreign_keys` を ON にする

- 状態: 有効
- 決定日: 2026-12-19
- 出典: docs/db-review「外部キー」、docs/db-review「Issue のメモ」
- 置き換え元: なし
- テスト: 既存。`src/main/db.test.ts` の `describe('外部キー（ADR-0035）')`（DB を開いた後に `PRAGMA foreign_keys` が 1、`tasks.project_id` / `project_repos` に存在しないプロジェクト・`task_github_links` / `task_urls` に存在しないタスク・`archived_tasks.project_id` に存在しないアーカイブ済みプロジェクト・アーカイブ済みのリンクに存在しないアーカイブ済みタスクを入れると、いずれも外部キー違反になる）

## 決定

- テーブル間の参照には、すべて外部キーを張る
  - `stages` への参照（ADR-0033）
  - `tasks.project_id` → `projects.id`
  - `project_repos.project_id` → `projects.id`
  - リンク用のテーブル → `tasks.id`（ADR-0037）
  - `archived_tasks.project_id` → `archived_projects.id`
  - アーカイブ済みのリンク → `archived_tasks.id`
- 外部キーを効かせるため、DB を開くたびに `PRAGMA foreign_keys = ON` にする

## 理由

- 利用者が本人だけで、まだ運用していない。壊せるうちに DB で守られる形にしておく

## 影響・制約

- `issue_notes` には外部キーを足さない（手を付けない。理由は ADR-0038）
