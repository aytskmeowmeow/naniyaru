# ADR-0036. `tasks.project_id` は必須（NOT NULL）にする

- 状態: 有効
- 決定日: 2026-12-20
- 出典: docs/db-review「タスクの所属」、docs/tasks-only-board D10（design.md の決定事項）
- 置き換え元: なし
- テスト: 既存。`src/main/db.test.ts` の `describe('tasks.project_id は必須（ADR-0036）')`（新しい DB で列が NOT NULL、NULL を入れると失敗する）

## 決定

- `tasks.project_id` は必須（NOT NULL）にする。すべてのタスクがいずれかのプロジェクトに属する

## 理由

- 出典の決定に理由は書かれていない
