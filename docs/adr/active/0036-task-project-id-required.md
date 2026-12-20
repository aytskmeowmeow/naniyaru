# ADR-0036. `tasks.project_id` は必須（NOT NULL）にする

- 状態: 有効
- 決定日: 2026-12-19
- 出典: docs/db-review「タスクの所属」
- 置き換え元: なし
- テスト: 既存。`src/main/db.test.ts` の `describe('tasks.project_id は必須（ADR-0036）')`（新しい DB・版 1 からの移行後のどちらでも列が NOT NULL、NULL を入れると失敗する）

## 決定

- `tasks.project_id` は必須（NOT NULL）にする。すべてのタスクがいずれかのプロジェクトに属する
- 移行の時点で `project_id` が NULL のタスクをどう扱うか（削除する）は ADR-0040 に従う

## 理由

- 出典の決定に理由は書かれていない
