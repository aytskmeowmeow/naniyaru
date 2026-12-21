# タスク間の依存関係テーブルを追加する — 実装詳細

design.md: `docs/task-deps/design.md`

## 実装状況

| 項目                                                                                                    | 状態 | メモ                                                                 |
| ------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------- |
| 1. 版 2 マイグレーション（`migrateV2` と `MIGRATIONS` 登録、`src/main/db.ts`）                          | 完了 | 検証済み                                                             |
| 2. プロジェクト削除時の依存関係アーカイブ移送（`openProjectStore` の `archiveTx`、`src/main/db.ts`）    | 完了 | 検証済み                                                             |
| 3. 既存単体テストの版 2 対応と依存関係スキーマ・アーカイブ移送の単体テスト追加（`src/main/db.test.ts`） | 完了 | 46 件通過                                                            |
| 4. 後続 issue `#7` への引き継ぎ事項追記（PR 作成前・ユーザー承認後）                                    | 完了 | コメント済み（ADR 番号振り直しに伴う参照更新は PR マージ前後に反映） |

## 構成

| ファイル              | 変更内容                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `src/main/db.ts`      | `migrateV2` を追加して `MIGRATIONS` の 2 段目に登録。`openProjectStore` の `archiveTx` に依存関係のアーカイブ移送を追加 |
| `src/main/db.test.ts` | `LATEST_VERSION` を `2` に更新し、依存関係テーブル・制約・版 1→2 移行・アーカイブ移送の単体テストを追加                 |

## 技術的判断

### 版 2 マイグレーション（`src/main/db.ts`）

- 既存の `createV1` は変更せず、新規関数 `migrateV2(db: Db): void` を追加して `MIGRATIONS` を `[{ run: createV1 }, { run: migrateV2 }]` とする。
- 既存の `migrate` は段ごとに 1 トランザクションへ包み、成功時のみ `PRAGMA user_version` を更新する。そのため新規 DB（版 0）は 0→1→2、既存の版 1 DB は 1→2 へ既存データを保ったまま移行し、版 2 の移行途中で失敗した場合はロールバックされて版 1 のまま残る（失敗した段の直前の版のまま残る）。
- `migrateV2` は既存テーブルを作り直さず、次の順でインデックスとテーブルを追加する（各テーブルの列・制約の詳細は `design.md` の「仕様」>「テーブル・インデックス・制約」を参照）:
  1. `CREATE UNIQUE INDEX tasks_project_id_id ON tasks (project_id, id)`
  2. `task_dependencies` テーブル作成
  3. `CREATE INDEX task_dependencies_depends_on ON task_dependencies (depends_on_task_id)`
  4. `CREATE UNIQUE INDEX archived_tasks_project_id_id ON archived_tasks (project_id, id)`
  5. `archived_task_dependencies` テーブル作成
- `openDatabase` はすでに移行完了後に `PRAGMA foreign_keys = ON` を実行しているため、複合外部キーと `ON DELETE CASCADE` はそのまま有効になる。
- `TaskStore` / `CliTaskStore` への読み書き API 追加、2 ホップ以上の循環依存チェック、未完了の依存先をブロックとみなす判定、ステージ計算、UI、CLI はスコープ外（`#7` へ引き継ぎ）。GitHub Issue 側の `blockedBy` / `blocking` の取り込み・統合は一旦行わない（D7）。

### プロジェクト削除時のアーカイブ移送（`src/main/db.ts`）

- `openProjectStore` に次の prepared statement `archiveDependencies` を追加する:
  ```sql
  INSERT INTO archived_task_dependencies (project_id, task_id, depends_on_task_id, created_at)
  SELECT d.project_id, d.task_id, d.depends_on_task_id, d.created_at
  FROM task_dependencies d
  WHERE d.project_id = ?
  ```
- `archiveTx` は直前に `countOpen.get(id) === 0` を確認済みであり、同一プロジェクト内にしか依存関係を張れない（複合外部キー）ため、`d.project_id = ?` の全行の両端タスクは必ず `archived_tasks` に移送済みの完了タスクになる。
- 実行順は `archiveTasks.run(now, id)` → `archiveLinks.run(id)` → `archiveUrls.run(id)` → `archiveDependencies.run(id)` → `deleteDoneTasks.run(id)` とする。`deleteDoneTasks` の削除で、元の `task_dependencies` の該当行は `ON DELETE CASCADE` により消える。他プロジェクトの行には触れない。
- `openProjectStore` 内の既存コメント `// tasks / task_github_links / task_urls に列を足すときは archived_* とこの 3 本にも足す（SELECT * にしない）` を `task_dependencies` と「この 4 本」に更新し、`// リンクは ON DELETE CASCADE で一緒に消える` も依存関係を含む表現（例: `// リンク・依存関係は ON DELETE CASCADE で一緒に消える`）に合わせる。

### 単体テスト（`src/main/db.test.ts`）

- `LATEST_VERSION` を `2` に更新する（新規 DB の版 0→2 移行は既存テストが担保する）。
- 版 1 DB からの移行と既存データ保持、冪等性、版 2 移行失敗時のロールバック、`task_dependencies` / `archived_task_dependencies` の列・インデックス・主キー・CHECK・複合外部キー・`ON DELETE CASCADE`・多対多の保存、タスク完了時の依存レコード保持、`ProjectStore.archive` によるアーカイブ移送・元の `task_dependencies` 行削除・他プロジェクト非影響を確認するテストを追加する。

## 既知の制約・未解決の疑問

なし

## レビュー指摘と対応

### レビュー第 1 回（2026-12-20、ドキュメント）

- 対象: 受け入れ要件文書（詳細の引用は省略）
- 結果: 記述漏れ・網羅漏れ 7 件（仕様乖離なし）を反映済み

### レビュー第 2 回（2026-12-21、ドキュメント: `impl.md`）

- **指摘 1（仕様乖離・中）:** 「GitHub 依存関係の取り込み」を `#7` 引き継ぎに含めていた
  - **対応:** `#7` 引き継ぎと「一旦行わない（D7）」を分けて記述した
  - **状態:** 対応済み
- **指摘 2（記述漏れ・中）:** スコープ外（`#7` 引き継ぎ）の列挙から「ステージ計算」「未完了の依存先をブロックとみなす判定」が抜けていた
  - **対応:** 両方を追記した
  - **状態:** 対応済み
- **指摘 3（記述漏れ・中）:** `openProjectStore` 内のコメント更新で「この 3 本」→「この 4 本」と `deleteDoneTasks` 直前のコメント更新が未記載だった
  - **対応:** 両コメントの更新内容を明記した
  - **状態:** 対応済み
- **指摘 4（記述漏れ・低）:** 単体テスト方針に版 0→2 の担保・版 1→2 での既存データ保持・多対多保存・アーカイブ後の元行削除が明記されていなかった
  - **対応:** すべて追記した
  - **状態:** 対応済み
- **指摘 5（記述漏れ・低）:** PR 作成前の `#7` への追記作業が「実装状況」に無かった
  - **対応:** 項目 4 として追加した
  - **状態:** 対応済み
- **指摘 6（記述過剰・低）:** DDL の全列・全制約が `design.md` と重複していた
  - **対応:** `impl.md` は実行順・インデックス名・設計根拠に絞り、列・制約の詳細は `design.md` を参照する形にした
  - **状態:** 対応済み
- **指摘 7（記述漏れ・低）:** 失敗時のロールバックで残る版が「版 1」とだけ書かれており版 0→1 失敗時が曖昧だった
  - **対応:** 「版 2 の移行途中で失敗した場合は版 1 のまま残る（失敗した段の直前の版のまま残る）」に修正した
  - **状態:** 対応済み

### レビュー第 3 回（2026-12-21、コード）

- **指摘 1（外部仕様遵守・ADR・高）:** `src/main/db.test.ts` の ADR-0061 関連テスト 4 箇所に `// ADR-0061` コメントが無い
  - **対応:** 該当 4 箇所（`it('版 1 の DB を開くと…')`、`it('版 2 の移行途中で失敗したら…')`、`describe('タスク間の依存関係テーブル')`、`it('削除で完了済みタスク間の依存関係が…')`）の直前に `// ADR-0061` を追記した
  - **状態:** 対応済み
- **指摘 2（外部仕様遵守・ADR・中）:** ADR-0061「影響・制約」の「`tasks` テーブルを直接削除した場合」がテーブル DROP とも読める
  - **対応:** 「`tasks`（および `archived_tasks`）テーブルの行を直接削除した場合」に修正した
  - **状態:** 対応済み
- **指摘 3（外部仕様遵守・ADR・低）:** ADR-0061「影響・制約」が「DB 構造だけ」と書いておりアーカイブ移送を含めておらず、出典 D2〜D7 外の語も含まれていた
  - **対応:** 「DB 構造とプロジェクト削除（アーカイブ）時の移送の振る舞いだけ」と改め、未実装項目を出典 D2〜D7 の範囲に揃えた
  - **状態:** 対応済み
- **指摘 4（テスト網羅性・低）:** `src/main/db.test.ts` の版 1→2 移行テストに完了済みタスク・全列一致・失敗時の既存データ保持が無い
  - **対応:** 受け入れテスト（`src/main/taskDeps.acceptance.test.ts`）側で検証済みのため変更しない
  - **状態:** 対応見送り（受け入れテストで担保済み）
- **指摘 5（テスト網羅性・低）:** `src/main/db.test.ts` のスキーマテストで UNIQUE 属性・列型・NOT NULL・`archived_task_dependencies` の一部ケースが未検証
  - **対応:** 受け入れテスト側で検証済みのため変更しない
  - **状態:** 対応見送り（受け入れテストで担保済み）
- **指摘 6（保守性・低）:** 受け入れテスト内でモジュール変数 `dir` を一時的に書き換えている
  - **対応:** 受け入れテストへの不要なリファクタリングを避けるため変更しない
  - **状態:** 対応見送り（動作問題なく、受け入れテストの差分を最小に保つため）
- **指摘 7（保守性・低）:** 受け入れテスト内 `allDependencies` の `table` 引数が `string` 型
  - **対応:** テスト専用ヘルパーで固定値しか渡らないため、受け入れテストの差分を最小に保つ目的で変更しない
  - **状態:** 対応見送り（受け入れテストの差分を最小に保つため）
- **補足確認（メイン実施）:** `git diff edd4473 -- src/main/taskDeps.acceptance.test.ts` は `// ADR-0061` 追記と AC-7 の未登録ペア修正（`12 → 13`）の 2 行のみ。`src/` 全体の `user_version` 参照も問題なし。
- lint 化の候補: `ts-type-safety` / `better-sqlite3` の `db.prepare<Params, Row>(sql)` の第 2 型引数 / DOM クエリと同様に実行時検証なしで型が付くため禁止または境界許容の方針を lint 化検討できる
- lint 化の候補: `ny-adr` / テスト欄言及ファイルの `// ADR-xxxx` コメント有無 / ADR 無効化時の検索漏れ防止のため自動検査の検討候補

### レビュー第 4 回（2026-12-21、コード第 2 回）

- **指摘 1（外部仕様遵守・ADR / impl.md との整合・低）:** ADR-0061「影響・制約」の「依存関係の読み書き API」が出典 D2〜D7 の範囲外（D1 由来）で、`impl.md` の記録とわずかに食い違っていた
  - **対応:** ADR-0061 から「依存関係の読み書き API、」を削除し、D2〜D7 の範囲（2 ホップ以上の循環依存チェック、未完了の依存先をブロックとみなす判定）に厳密に合わせた
  - **状態:** 対応済み
- lint 化の候補: なし（第 3 回と同じ 2 件）

### レビュー第 5 回（2026-12-21、コード第 3 回）

- 結果: 指摘なし
- lint 化の候補: なし
