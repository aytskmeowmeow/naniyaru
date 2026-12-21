# タスク間の依存関係テーブルを追加する

## 目的・背景

GitHub Issue #30「依存関係テーブルの追加」。

現在 naniyaru では、タスク間の依存関係（ブロッカー）をローカル DB に持っていない。依存関係は GitHub Issue 側の `blockedBy` / `blocking`（取得失敗時は本文の `Blocked by #n` パース）をポーリングごとにメモリ上で保持しているだけで、Issue を紐づけていないタスク同士の依存関係や、ローカル DB での依存関係管理ができない。

1 つのタスクが複数のタスクに依存することもあるため、タスク同士の多対多の依存関係を表現するテーブルをローカル DB に追加する。

## 前提

### 関係する active の ADR

- ADR-0005: タスクのステージは手動で 5 列から選べ、計算ステージが変わったときだけ自動で上書きする
- ADR-0006: 計算ステージは Issue と同じルールで決め、open の紐づけ PR は「PR あり」として数える
- ADR-0020: プロジェクトの削除は未完了タスクが無いときだけ確認のうえで行い、データはアーカイブして名前とリポジトリを解放する
- ADR-0030: プロジェクトの外にある open なブロッカーは異常系としてエラーにする
- ADR-0035: テーブル間の参照にはすべて外部キーを張り、DB を開くたびに `foreign_keys` を ON にする
- ADR-0036: `tasks.project_id` は必須（NOT NULL）にする
- ADR-0039: DB の移行は版ごとに段を足す形にする
- ADR-0042: 移行が失敗したら、エラーダイアログを出してアプリを終了する
- ADR-0047: DB は今のスキーマを版 1 として作り直し、それより前の DB からの移行は持たない（版ごとに段を足す仕組みは今後の移行のために残す）
- ADR-0048: タスクの項目はタイトル・Issue・PR・メモ・関連リンクだけ（本タスクは DB スキーマのみで画面・項目は変えないため ADR-0048 は変更しない。画面・操作追加時の #7 で見直す）
- ADR-0056: CLI はローカル SQLite DB を直接読み書きする

### 関係するオープン issue

- #7（`[P2] 依存関係ビューの作成`）: 依存関係の読み書き API・UI（FigJam のように依存関係が線で表示されるビュー）・2 ホップ以上の循環依存チェック・未完了の依存先をブロックとみなす判定・CLI 操作などは #7 に引き継ぐ（PR 時に必要事項を #7 へ追記する）
- #8（`[P1] ブロッキングがあるタスクはdisabledな色にしてわかりやすくする`）
- #16（`[P3] 完了済みタスクを定期バッチで削除する`）

## スコープ

- 対象:
  - ローカル DB の版 2 マイグレーション（`PRAGMA user_version = 2`）
  - `task_dependencies` テーブル、`archived_task_dependencies` テーブル、およびそれらに必要なインデックス・制約（主キー・自己参照禁止・同一プロジェクトを強制する複合外部キー）
  - プロジェクト削除（`ProjectStore.archive`）時の `task_dependencies` → `archived_task_dependencies` へのアーカイブ移送
- 対象外（後続の #7 等へ申し送り）:
  - ストア層（`TaskStore` / `CliTaskStore`）への依存関係読み書きメソッド追加
  - 2 ホップ以上の循環依存検知・拒否のアプリ層ロジック
  - 依存関係ビュー（FigJam 風の線表示）・タスク編集ビュー・カード表示・ステージ計算・CLI コマンド
  - GitHub Issue 側の `blockedBy` / `blocking` のローカル DB への取り込み・統合

## 要件

### 機能要件

- R1. 新規 DB（版 0）および既存の版 1 の DB を `openDatabase` で開くと、版 2（`PRAGMA user_version = 2`）へ移行され、既存のデータをすべて保持したまま `task_dependencies` と `archived_task_dependencies` テーブルおよび関連インデックスが作成される
- R2. `task_dependencies` は 1 タスクが複数タスクに依存する多対多の依存関係（`task_id` が `depends_on_task_id` に依存する向き）を保存でき、同じ依存関係の重複と自己参照を DB の制約で拒否する
- R3. `task_dependencies` は同一プロジェクト内の実在するタスク同士の依存関係だけを許し、存在しないタスクや別プロジェクトのタスクの参照を DB の複合外部キーで拒否する。参照先のタスクが削除されたときは依存関係の行もカスケード削除される
- R4. `archived_task_dependencies` は `task_dependencies` と同じ列・制約（重複禁止・自己参照禁止・同一アーカイブプロジェクト内の `archived_tasks` への複合外部キーとカスケード削除）を持つ
- R5. プロジェクトを削除（アーカイブ）するとき、そのプロジェクトの完了済みタスク間の依存関係が `task_dependencies` から `archived_task_dependencies` へ移され、元の `task_dependencies` の行は削除される（他プロジェクトの依存関係には影響しない）

### 非機能要件

- N1. 移行の冪等性と原子性を保つ（すでに版 2 の DB を開き直しても内容が変わらない。版 2 の移行途中で失敗した場合はロールバックされ、版 1 のまま残る）

## 仕様

### DB バージョンと移行（D5）

- DB の最新バージョンを `2`（`PRAGMA user_version = 2`）とする
- `MIGRATIONS` の 1 段目（版 1）は既存のまま変えず、2 段目（版 2）を追加する（ADR-0039）
- 版 2 の移行では、既存テーブル（`tasks` / `archived_tasks` を含む）を作り直さず、一意インデックスの追加と新テーブルの作成だけを行うため、版 1 に入っている既存データ（プロジェクト・リポジトリ・タスク・GitHub リンク・関連リンク・アーカイブ済みデータ・`app_state`）はすべて保持される

### テーブル・インデックス・制約（D2・D3・D4）

#### 既存テーブルへの一意インデックス追加

- `tasks`: `(project_id, id)` に一意インデックス（`tasks_project_id_id`）を張る（複合外部キーの参照先）
- `archived_tasks`: `(project_id, id)` に一意インデックス（`archived_tasks_project_id_id`）を張る（複合外部キーの参照先）

#### `task_dependencies`

- 列:
  - `project_id INTEGER NOT NULL`
  - `task_id INTEGER NOT NULL`（依存する側のタスク）
  - `depends_on_task_id INTEGER NOT NULL`（依存先＝ブロッカー側のタスク）
  - `created_at TEXT NOT NULL`
- 制約:
  - `PRIMARY KEY (task_id, depends_on_task_id)`（同じ依存ペアの重複を禁止）
  - `CHECK (task_id != depends_on_task_id)`（自己参照を禁止）
  - `FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE`
  - `FOREIGN KEY (project_id, depends_on_task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE`
- インデックス:
  - `(depends_on_task_id)` に逆引き用インデックス（`task_dependencies_depends_on`）を張る（あるタスクが待たせているタスクを引くため）
- 性質:
  - 1 つの `task_id` が複数の `depends_on_task_id` に依存でき、1 つの `depends_on_task_id` が複数の `task_id` から依存されうる（多対多）
  - `project_id` が一致しないタスク同士の登録（別プロジェクトのタスクへの依存、または `project_id` とタスクの所属プロジェクトの不一致）は複合外部キー違反になる
  - `tasks` の行が削除されると、そのタスクが `task_id` または `depends_on_task_id` になっている `task_dependencies` の行は `ON DELETE CASCADE` で削除される
  - タスクを完了（`done_at` を設定）しても行は削除しない（D6）

#### `archived_task_dependencies`

- 列:
  - `project_id INTEGER NOT NULL`
  - `task_id INTEGER NOT NULL`
  - `depends_on_task_id INTEGER NOT NULL`
  - `created_at TEXT NOT NULL`
- 制約:
  - `PRIMARY KEY (task_id, depends_on_task_id)`
  - `CHECK (task_id != depends_on_task_id)`
  - `FOREIGN KEY (project_id, task_id) REFERENCES archived_tasks(project_id, id) ON DELETE CASCADE`
  - `FOREIGN KEY (project_id, depends_on_task_id) REFERENCES archived_tasks(project_id, id) ON DELETE CASCADE`

### プロジェクト削除（アーカイブ）時の振る舞い（D4）

- `ProjectStore.archive(projectId)` で未完了タスクが無いプロジェクトをアーカイブするとき、同一トランザクション内で次を行う:
  1. `archived_projects` / `archived_tasks` / `archived_task_github_links` / `archived_task_urls` への移送（既存どおり）
  2. `task_dependencies` のうち、そのプロジェクトの完了済みタスク同士の行（`project_id`, `task_id`, `depends_on_task_id`, `created_at`）を `archived_task_dependencies` へ移す
  3. `tasks` の削除により、元の `task_dependencies` の該当行は `ON DELETE CASCADE` で削除される
  4. 他プロジェクトの `task_dependencies` は変更しない

### 後続タスク（#7）への申し送り事項（D1・D6・D7）

PR 作成前にユーザーの承認を得て #7 に追記する内容:

- 依存関係の読み書き API・UI（FigJam のように依存関係が線で表示されるビュー）・CLI 操作は #7 で実装する
- 依存先のタスクが完了（`done_at IS NOT NULL`）しても `task_dependencies` のレコードは残し、依存先が未完了のものをブロックとみなす
- 循環依存は禁止する（自己参照は DB の `CHECK` で禁止済み。2 ホップ以上の循環依存は登録時にアプリ側で検知して拒否する）
- GitHub Issue 側の `blockedBy` / `blocking` は一旦ローカル DB へ取り込まない

## 決定事項

| ID  | 決定日     | 内容                                                                                                                                                                                                                                                                                                   | 理由                                                                                                                                                                               |
| --- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | 2026-12-20 | #30 のスコープは DB スキーマ（版 2 マイグレーション・依存関係テーブルと制約・プロジェクト削除時のアーカイブ移送）のみとし、読み書き API・UI（FigJam 風の依存関係ビュー）・ステージ計算・CLI 等は #7 に引き継ぐ。必要事項は #7 の issue に追記する                                                      | DB スキーマを先に小さく固め、後続のビュー・操作実装（#7）と分離するため（過去の `task_urls` の導入と同じ段階分割）                                                                 |
| D2  | 2026-12-20 | タスク間の依存関係テーブルは `task_dependencies (project_id, task_id, depends_on_task_id, created_at)` とする。`task_id` が `depends_on_task_id` に依存する向きとし、主キー `(task_id, depends_on_task_id)`、`CHECK (task_id != depends_on_task_id)`、逆引きインデックス `(depends_on_task_id)` を持つ | 先頭列が `task_id` で既存の子テーブル（`task_github_links` / `task_urls`）と揃い、依存の向きが誤読しにくいため。複合主キーで一意に識別できるためサロゲートキーは不要               |
| D3  | 2026-12-20 | 依存関係は同一プロジェクト内のタスク同士に限定し、DB の複合外部キーで強制する（`tasks` に `(project_id, id)` の一意インデックスを張り、`task_dependencies` の `(project_id, task_id)` と `(project_id, depends_on_task_id)` から `ON DELETE CASCADE` で参照する）                                      | プロジェクト単位のボード設計（ADR-0030）・アーカイブ（ADR-0020）と整合し、アプリ・CLI・手操作のいずれでも別プロジェクト参照を DB レベルで防げる（ADR-0035）                        |
| D4  | 2026-12-20 | `archived_task_dependencies` テーブルを作り、プロジェクト削除（アーカイブ）時に完了済みタスク間の依存関係もアーカイブへ移す（`archived_tasks(project_id, id)` への複合外部キー `ON DELETE CASCADE`・主キー・自己参照禁止を持つ）                                                                       | 既存の `archived_task_github_links` / `archived_task_urls` と設計を一貫させ、アーカイブ時に依存関係が失われないようにするため                                                      |
| D5  | 2026-12-20 | DB マイグレーションは `PRAGMA user_version = 2`（版 2 の段）として追加し、既存の版 1 の DB からデータを保持したまま移行する                                                                                                                                                                            | ADR-0039 に沿い、既存のローカル DB を消さずにアップグレードできるようにするため。SQLite の `CREATE UNIQUE INDEX` で `tasks` テーブルを作り直さずに複合外部キーの親キーを用意できる |
| D6  | 2026-12-20 | 依存先のタスクが完了（`done_at IS NOT NULL`）しても依存レコードは残し、依存先が未完了のものをブロックとみなす。また循環依存は禁止する（DB では自己参照を禁止し、2 ホップ以上の循環禁止とブロック判定は #7 で実装する）                                                                                 | 依存の履歴を保ちプロジェクト削除時のアーカイブにもそのまま移せるようにするため。循環依存を許さない前提を #7 に明示しておくため                                                     |
| D7  | 2026-12-20 | GitHub Issue 側の依存関係（`blockedBy` / `blocking`）のローカル DB への取り込み・統合は行わない                                                                                                                                                                                                        | 今回のスコープをローカルのタスク間依存関係テーブルの追加に絞るため                                                                                                                 |

## 未決事項

なし
