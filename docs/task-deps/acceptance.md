# 受け入れ要件: タスク間の依存関係テーブルを追加する

- 状態: 承認済み（2026-12-21）

出典の R・N・D は `design.md` の要件・決定事項。① の要件は `openDatabase` / `openProjectStore` / `openTaskStore` と SQLite の標準クエリ・PRAGMA を使って自動テストにする。本文中の `(P, T, D)` は `(project_id = P, task_id = T, depends_on_task_id = D)` の組を表す。

## DB 移行とスキーマ

### AC-1. 新規 DB（版 0）の移行で依存関係テーブルとインデックスが作られる

- 種別: 機能
- 出典: R1、D2、D3、D4、D5
- 確認方法: ① 自動テスト
- Given 空のデータディレクトリ
- When `openDatabase` で新規 DB を開く
- Then `PRAGMA user_version` が `2` かつ `PRAGMA foreign_keys` が `1` であり、次が作成されている（`PRAGMA table_info` / `PRAGMA index_list` / `PRAGMA index_info` で観測可能）:
  - `task_dependencies`・`archived_task_dependencies` テーブルが存在し、いずれも列 `project_id INTEGER NOT NULL`, `task_id INTEGER NOT NULL`, `depends_on_task_id INTEGER NOT NULL`, `created_at TEXT NOT NULL` を持つ
  - `tasks_project_id_id`: `tasks(project_id, id)` の UNIQUE インデックス
  - `archived_tasks_project_id_id`: `archived_tasks(project_id, id)` の UNIQUE インデックス
  - `task_dependencies_depends_on`: `task_dependencies(depends_on_task_id)` のインデックス

### AC-2. 既存の版 1 の DB から版 2 へ移行でき、既存データがすべて保持される

- 種別: 機能
- 出典: R1、D5
- 確認方法: ① 自動テスト
- Given 版 1 のスキーマと既存データ（プロジェクト・リポジトリ・未完了タスク・完了済みタスク・`task_github_links`・`task_urls`・`archived_projects`・`archived_tasks`・`archived_task_github_links`・`archived_task_urls`・`app_state`）を持つ DB（`PRAGMA user_version = 1`）
- When `openDatabase` でその DB を開く
- Then `PRAGMA user_version` が `2` になり、`task_dependencies`・`archived_task_dependencies` とインデックス（`tasks_project_id_id`・`archived_tasks_project_id_id`・`task_dependencies_depends_on`）が作成され、版 1 に入っていた既存データがすべて変更なく保持されている

### AC-3. 版 2 の移行の冪等性と失敗時のロールバック

- 種別: 非機能
- 出典: N1、D5
- 確認方法: ① 自動テスト
- Given (a) 版 2 に移行済みでプロジェクト・タスク・`task_dependencies` のデータが入った DB、および (b) 版 1 だが移行途中で失敗する状態の DB（例: 版 2 で作る `task_dependencies` と同名のテーブルが既に存在する）
- When それぞれの DB を `openDatabase` で開く
- Then (a) は例外なく開き、`PRAGMA user_version` は `2` のままで既存データと `task_dependencies` の中身が変わらない。(b) は例外を投げて失敗し、移行がロールバックされて `PRAGMA user_version` は `1` のまま残り、版 1 の既存データも保持され、失敗前から存在していたものを除いて版 2 で作成されるはずだったオブジェクト（`tasks_project_id_id`・`archived_tasks_project_id_id`・`task_dependencies_depends_on`・`archived_task_dependencies`）が残っていない

## `task_dependencies` の制約と振る舞い

### AC-4. 多対多の依存関係を保存でき、重複と自己参照を拒否する

- 種別: 機能
- 出典: R2、D2
- 確認方法: ① 自動テスト
- Given 版 2 の DB に同一プロジェクト P1 のタスク A・B・C・D がある
- When `task_dependencies` に「A が B と C に依存する（`(P1, A, B)`・`(P1, A, C)`）」「D も B に依存する（`(P1, D, B)`）」を登録し、さらに同じペア `(P1, A, B)` の重複登録、および自己参照 `(P1, A, A)` の登録を試みる
- Then `(P1, A, B)`・`(P1, A, C)`・`(P1, D, B)` はすべて保存され、重複登録は主キー制約違反（`SQLITE_CONSTRAINT_PRIMARYKEY`）、自己参照は CHECK 制約違反（`SQLITE_CONSTRAINT_CHECK`）で拒否される

### AC-5. 同一プロジェクト内の実在タスク同士だけを許し、タスク削除時にカスケード削除される

- 種別: 機能
- 出典: R3、D3
- 確認方法: ① 自動テスト
- Given 版 2 の DB にプロジェクト P1（タスク A1, B1, C1）とプロジェクト P2（タスク A2）がある
- When 以下の操作を順に行う:
  1. 存在しないタスク ID を `task_id` に指定した登録と、`depends_on_task_id` に指定した登録のそれぞれ
  2. 別プロジェクトのタスク同士の登録（`(P1, A1, A2)` および `(P2, A1, A2)`）
  3. `project_id` が両タスクの所属と一致しない登録（`(P2, A1, B1)`）
  4. 同一プロジェクト P1 内で `(P1, A1, B1)` と `(P1, B1, C1)` を登録したうえで、`tasks` から B1 を削除する
- Then 1〜3 はいずれも外部キー制約違反（`SQLITE_CONSTRAINT_FOREIGNKEY`）で拒否され、4 では B1 の削除によって `task_id = B1` の行と `depends_on_task_id = B1` の行の両方が `ON DELETE CASCADE` で `task_dependencies` から削除される

### AC-6. 依存先タスクを完了しても依存レコードが残る

- 種別: 機能
- 出典: R2、仕様「`task_dependencies`」、D6
- 確認方法: ① 自動テスト
- Given 版 2 の DB に同一プロジェクト P1 の未完了タスク A・B があり、`task_dependencies` に `(P1, A, B)` が登録されている
- When `TaskStore.complete` でタスク B を完了にする
- Then タスク B の `done_at` が設定される一方、`task_dependencies` の `(P1, A, B)` の行は削除されずに残る

## `archived_task_dependencies` とアーカイブ移送

### AC-7. `archived_task_dependencies` の制約とカスケード削除

- 種別: 機能
- 出典: R4、D4
- 確認方法: ① 自動テスト
- Given 版 2 の DB にアーカイブ済みプロジェクト AP1（アーカイブ済みタスク AT1, AT2, AT3）と AP2（アーカイブ済みタスク AT4）がある
- When `archived_task_dependencies` に対し、以下の操作を行う:
  1. 同一プロジェクト内の `(AP1, AT1, AT2)` と `(AP1, AT2, AT3)` を登録する
  2. 同一ペア `(AP1, AT1, AT2)` の重複登録を試みる
  3. 自己参照 `(AP1, AT1, AT1)` の登録を試みる
  4. 存在しない `archived_tasks` ID を `task_id` に指定した登録と、`depends_on_task_id` に指定した登録のそれぞれを試みる
  5. 別プロジェクト参照 `(AP1, AT1, AT4)`・`(AP2, AT1, AT4)`、および `project_id` 不一致 `(AP2, AT1, AT3)`（未登録ペア）の登録を試みる
  6. `archived_tasks` から AT2 を削除する
- Then 1 は保存され、2 は主キー制約違反（`SQLITE_CONSTRAINT_PRIMARYKEY`）、3 は CHECK 制約違反（`SQLITE_CONSTRAINT_CHECK`）、4・5 はいずれも外部キー制約違反（`SQLITE_CONSTRAINT_FOREIGNKEY`）で拒否され、6 では AT2 の削除によって `task_id = AT2` と `depends_on_task_id = AT2` の両行が `ON DELETE CASCADE` で `archived_task_dependencies` から削除される

### AC-8. プロジェクト削除（アーカイブ）時に完了済みタスク間の依存関係がアーカイブへ移される

- 種別: 機能
- 出典: R5、D4
- 確認方法: ① 自動テスト
- Given 版 2 の DB にプロジェクト P1（完了済みタスク T1, T2, T3 と依存関係 `(P1, T1, T2)`, `(P1, T1, T3)`）とプロジェクト P2（未完了タスク U1, U2 の依存関係 `(P2, U1, U2)` と、完了済みタスク D1, D2 の依存関係 `(P2, D1, D2)`）がある
- When `ProjectStore.archive(P1)` でプロジェクト P1 を削除（アーカイブ）する
- Then 削除が `{ ok: true }` で成功し、`archived_task_dependencies` に P1 の 2 件の依存関係（`project_id`, `task_id`, `depends_on_task_id`, `created_at` が一致）だけが移され、`task_dependencies` から P1 の行が削除される。プロジェクト P2 の 2 件の依存関係（`(P2, U1, U2)`・`(P2, D1, D2)`）は `task_dependencies` にそのまま残り、`archived_task_dependencies` には含まれない
