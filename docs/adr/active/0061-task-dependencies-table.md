# ADR-0061. タスク間の依存関係は同一プロジェクト内に限定し、task_dependencies と archived_task_dependencies で持つ

- 状態: 有効
- 決定日: 2026-12-20
- 出典: docs/task-deps D2・D3・D4・D5・D6・D7（design.md の決定事項）
- 置き換え元: なし
- テスト: 既存。`tests/acceptance/main/taskDeps.acceptance.test.ts` の `describe('タスク間の依存関係テーブル（受け入れ）')`（版 0・版 1 から最新の版への移行とデータ保持、冪等性と失敗時のロールバック、列・インデックス定義、多対多保存、重複・自己参照拒否、存在しないタスク・別プロジェクト・`project_id` 不一致の複合外部キー拒否、`ON DELETE CASCADE`、タスク完了時の依存レコード保持、`archived_task_dependencies` の同制約とカスケード削除、プロジェクト削除時のアーカイブ移送と他プロジェクト非影響）。`src/main/db.test.ts` の `describe('タスク間の依存関係テーブル')`、`it('版 1 の DB を開くと既存データを保持したまま最新の版へ移行する')`、`it('版 2 の移行途中で失敗したら、版 1 のままロールバックされる')`、`it('削除で完了済みタスク間の依存関係が archived_task_dependencies へ移り、他プロジェクトには影響しない')`

## 決定

- タスク間の多対多の依存関係は、`task_dependencies (project_id, task_id, depends_on_task_id, created_at)` テーブルで持つ。`task_id` が `depends_on_task_id` に依存する向きとする
  - 主キーは `(task_id, depends_on_task_id)` とし、同じ依存関係の重複を禁止する
  - `CHECK (task_id != depends_on_task_id)` で自己参照を禁止する
  - 逆引き用に `(depends_on_task_id)` のインデックスを張る
- 依存関係は同一プロジェクト内のタスク同士に限定し、DB の複合外部キーで強制する
  - `tasks` に `(project_id, id)` の一意インデックスを張り、`task_dependencies` の `(project_id, task_id)` と `(project_id, depends_on_task_id)` から `ON DELETE CASCADE` で参照する
- アーカイブ側にも `archived_task_dependencies (project_id, task_id, depends_on_task_id, created_at)` テーブルを作り、プロジェクト削除（アーカイブ）時に完了済みタスク間の依存関係を移す（ADR-0020）
  - 主キー・自己参照禁止・`archived_tasks(project_id, id)` への複合外部キー（`ON DELETE CASCADE`）を `task_dependencies` と同じ形で持つ
- これらのスキーマ変更は DB の版 2（`PRAGMA user_version = 2`）として移行の段を追加する（ADR-0039）。既存の版 1 の DB からデータを保持したまま移行する
- 依存先のタスクが完了しても依存レコードは削除せず、依存先が未完了のものをブロックとみなす。循環依存は禁止する（DB では自己参照を禁止する）
- GitHub Issue 側の依存関係（`blockedBy` / `blocking`）のローカル DB への取り込み・統合は行わない

## 理由

- 先頭列が `task_id` で既存の子テーブル（`task_github_links` / `task_urls`）と揃い、依存の向きが誤読しにくい。複合主キーで一意に識別できるためサロゲートキーは不要
- 同一プロジェクト内への限定を複合外部キーで強制すると、プロジェクト単位のボード設計（ADR-0030）・アーカイブ（ADR-0020）と整合し、アプリ・CLI・手操作のいずれでも別プロジェクト参照を DB レベルで防げる（ADR-0035）
- `archived_task_github_links` / `archived_task_urls` と設計を一貫させ、プロジェクト削除時に依存関係が失われないようにする
- SQLite の一意インデックス追加で `tasks` テーブルを作り直さずに複合外部キーの親キーを用意でき、版 2 の移行として既存 DB を保持できる
- 依存レコードを残すことで履歴を保て、アーカイブにもそのまま移せる

## 影響・制約

- この決定では DB 構造とプロジェクト削除（アーカイブ）時の移送の振る舞いだけを決めている。2 ホップ以上の循環依存チェック、未完了の依存先をブロックとみなす判定は未実装
- `tasks`（および `archived_tasks`）テーブルの行を直接削除した場合、`ON DELETE CASCADE` により該当タスクを参照する依存関係も削除される
