# ADR-0038. DB でもリポジトリ名は大文字小文字を区別しない

- 状態: 有効
- 決定日: 2026-12-19
- 出典: docs/db-review「リポジトリ名の大文字小文字」
- 置き換え元: なし
- テスト: 既存。`src/main/db.test.ts` の `describe('リンクのリポジトリ名は大文字小文字を区別しない（ADR-0038）')`（`me/api` と `ME/API` が検索で同じリポジトリとして扱われる）と、`describe('1 つの Issue / PR に未完了のタスクは 1 件まで（ADR-0003）')` の `リポジトリ名の大文字小文字が違っても同じものとして数える`。アプリ側の表記の揃えは `src/shared/task.test.ts` の `describe('validateLinkInput')`（「大文字小文字が違っても受け、プロジェクト側の表記に揃える」）が確かめている

## 決定

- `task_github_links.repo` を `COLLATE NOCASE` にして、リポジトリ名を大文字小文字を区別しない形に揃える
- ADR-0003 の確認もこれに従う

## 理由

- GitHub のリポジトリ名は大文字小文字を区別しない
- `project_repos` と揃え、アプリ側の表記の揃えだけに頼らない
