# DB 設計のレビュー — 実装詳細

design.md: `docs/db-review/design.md`

## 構成

| ファイル                                             | 変更内容                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/db.ts`                                     | 移行を版ごとの段の配列にする（`issue_notes` / `tasks` の初期 `CREATE` も段 1 に入れる）。版 2 の段を追加する。`openDatabase` は移行の後に `PRAGMA foreign_keys = ON` にする。`TaskStore` / `ProjectStore` の SQL をリンク用のテーブルに合わせて書き換える。`readStageNames(db)` を追加する。`isUniqueViolation` を一意制約違反だけに絞る |
| `src/shared/task.ts`                                 | 純粋関数 `stageMismatchMessage(codeStages, dbStages)` を追加する                                                                                                                                                                                                                                                                         |
| `src/shared/task.test.ts`                            | `stageMismatchMessage` のテストを追加する                                                                                                                                                                                                                                                                                                |
| `src/main/index.ts`                                  | 起動時、`openDatabase` の失敗（移行の失敗）と、直後の突き合わせのずれで、エラーダイアログを出して終了する                                                                                                                                                                                                                                |
| `docs/projects/impl.md` / `docs/local-tasks/impl.md` | 「データモデル（SQLite）」の節の先頭に、版 2 以降のスキーマは `docs/db-review/impl.md` が正である旨を 1 行足す（本文は経緯として残す）                                                                                                                                                                                                   |

`TaskStore` / `ProjectStore` / `NotesStore` / `AppStateStore` のインターフェイスと `TaskRecord` の形（`issue` / `pr` の `IssueRef | null`）は変えない。呼び出し側（`index.ts` の IPC・reconcile・取得、renderer）は変更不要。

## 技術的判断

### 版 2 のスキーマ

```
stages(name TEXT PRIMARY KEY)                       -- 'waiting' / 'ready' / 'assigned' / 'inProgress' / 'mergeWait'

projects(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)   -- 変更なし

project_repos(
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  repo TEXT NOT NULL COLLATE NOCASE UNIQUE,
  added_at TEXT NOT NULL)

tasks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  stage TEXT NOT NULL REFERENCES stages(name) ON UPDATE CASCADE ON DELETE RESTRICT,
  last_computed_stage TEXT REFERENCES stages(name) ON UPDATE CASCADE ON DELETE RESTRICT,
  memo TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  done_at TEXT)

task_github_links(
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('issue', 'pr')),
  repo TEXT NOT NULL COLLATE NOCASE,
  number INTEGER NOT NULL,
  PRIMARY KEY (task_id, kind))
INDEX task_github_links_target ON task_github_links (kind, repo, number)

task_urls(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL)
INDEX task_urls_task ON task_urls (task_id)

archived_projects(...)                              -- 変更なし

archived_tasks(
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES archived_projects(id) ON DELETE RESTRICT,
  title, stage, last_computed_stage, memo, created_at, done_at, archived_at)   -- stage 系に外部キーなし（design.md）

archived_task_github_links(task_id → archived_tasks(id) ON DELETE CASCADE, kind, repo COLLATE NOCASE, number, PRIMARY KEY (task_id, kind))
archived_task_urls(id INTEGER PRIMARY KEY, task_id → archived_tasks(id) ON DELETE CASCADE, url, label, created_at)

app_state(key TEXT PRIMARY KEY, value TEXT NOT NULL)   -- 変更なし
issue_notes(repo, issue_number, memo)                   -- 変更なし（#19 で廃止）
```

- 「1 タスクに Issue / PR はそれぞれ 0〜1 件」は `PRIMARY KEY (task_id, kind)` で守る（design.md の一意制約 `(task_id, kind)` を主キーで守る。種類が `'issue'` / `'pr'` だけなので、条件付きにする必要がない）
- `kind` はマスタテーブルにせず CHECK にする。種類ごとにコードの扱い（ステージの計算・メモの移動）が決まっていて、値だけを足しても意味がないため（`stages` とは違い、DB 側だけで変えることがない）
- `task_github_links_target` は「同じ Issue / PR に付く未完了のタスク」を数えるため。`repo` は列の照合順序が `NOCASE` なので、`= ?` の比較もインデックスも大文字小文字を区別しない
- 外部キーの削除時の動き: リンクはタスクの一部なので `CASCADE`。タスク → プロジェクト、プロジェクトのリポジトリ → プロジェクト、アーカイブ済みのタスク → アーカイブ済みのプロジェクトは `RESTRICT`（アーカイブ処理が順序を間違えたら DB が止める）
- `stages` の値は移行の SQL に直接書く。TypeScript の `STAGES` から組み立てない（コードを変えても既存の DB は変わらないので、移行は「その版の時点の値」を固定で持つ。ずれは起動時の突き合わせで検出する）
- 表示順は今までどおり `STAGES` の並びで決め、`stages` に並び順の列は持たない
- `task_urls` の `id` / `label NOT NULL DEFAULT ''` / `created_at` は、design.md の `(task_id, url, 表示名)` を表にするための仮の形。読み書きするコードは #18 で作るので、そのときに見直す（今は行が入らないので、変えても移行は要らない）

### 移行の段化

- `const MIGRATIONS: ReadonlyArray<Migration>` を版の順に並べる（添字 i の段を実行すると版 i + 1 になる。`Migration` の形は「段 2」の前処理の節）。`migrate` は `user_version` から足りない段だけを、段ごとに「`before`（あれば）→ `run` を 1 つのトランザクションで」実行し、トランザクションの最後に `user_version` を上げる
- 段 1: これまで移行の外にあった `issue_notes` / `tasks`（版 0 の形と部分ユニークインデックス）の `CREATE TABLE IF NOT EXISTS` と、今の版 1 の処理（`ALTER TABLE tasks ADD COLUMN project_id`、`projects` などの作成）。版 0 の既存 DB では `tasks` が既にあるので `IF NOT EXISTS` で素通りし、`ALTER` だけが効く。版 1 以上の DB では段 1 は実行しない
- `openDatabase` は、移行の前に `PRAGMA foreign_keys = OFF`、移行の後に `ON` にする。`PRAGMA foreign_keys` はトランザクションの中では効かないので、段のトランザクションの外で切り替える。テーブルの作り直し中は、外部キーの検査を止めておく必要がある（SQLite の「テーブル定義の変更」の手順どおり）

### 段 2（版 1 → 版 2）

**前処理（トランザクションの外）: バックアップの複製**（design.md「移行前のバックアップ」）

- 段の型を `{ before?: (ctx: MigrationContext) => void; run: (db: Db) => void }` にし、`migrate` は段ごとに `before` → `run` を包んだトランザクション、の順に呼ぶ（`VACUUM INTO` はトランザクションの中では実行できないため、前処理の口を段に持たせる）。`MigrationContext` は `{ db, userDataDir, hadTasksTable }`（`hadTasksTable` は `migrate` を始めた時点で `tasks` テーブルがあったか）
- 段 2 の `before`: `hadTasksTable` が真（新しい空の DB ではない。版 0 の既存 DB を含む）で、かつ `<userDataDir>/naniyaru.v1-backup.db` が無い（`fs.existsSync`）ときだけ複製する。失敗したら例外のまま移行しない（バックアップの無いまま、データが消える移行を走らせない。design.md「移行前のバックアップ」）
  - 複製は一時ファイル `naniyaru.v1-backup.db.tmp` に `VACUUM INTO` し、成功したら `fs.renameSync` で `naniyaru.v1-backup.db` に改名する。複製の前に一時ファイルが残っていれば `fs.rmSync(tmp, { force: true })`（`recursive` なし）で消す。失敗したら一時ファイルを消してから投げ直す
    - 理由: `VACUUM INTO` が途中で失敗すると、出力先に途中までのファイルが残りうる。本来の名前に直接書くと、次回の起動でそれを「既にある」と見て複製を飛ばし、正しいバックアップが無いまま移行してしまう
  - 出力先のパスは SQL に埋め込まず、`db.prepare('VACUUM INTO ?').run(path)` でバインドする（`userDataDir` に `'` が入りうるため）

**本体（1 つのトランザクション）**: 外部キーの検査は止めてあるので、途中の順序で違反は出ない。最後に `PRAGMA foreign_key_check` で確かめる。

1. `stages` を作り、5 値を入れる
2. 既存の `tasks` / `project_repos` / `archived_tasks` を `*_v1` に改名する（付いていたインデックスも一緒に移る。この時点では、ほかのテーブルからの参照は無い）
3. 新しい `project_repos` を作り、`project_repos_v1` から `project_id IN (SELECT id FROM projects)` の行だけを写す（design.md U11。`rowid` の順を保つため `ORDER BY rowid` で入れる。`selectRepos` が並び順に `rowid` を使っている）
4. 新しい `tasks` を作り、`tasks_v1` から写す。`id` はそのまま
   - 写すのは `project_id IN (SELECT id FROM projects)` の行だけ（`project_id` が NULL の行も、存在しないプロジェクトを指す行も写さない。design.md「タスクの所属」と U11）
   - `stage` は 5 値に入っていなければ `'ready'`、`last_computed_stage` は 5 値に入っていなければ NULL にする（`CASE WHEN ... IN (SELECT name FROM stages)`）
5. `tasks` の続きの番号を引き継ぐ: `max(tasks_v1 の sqlite_sequence の seq（行が無ければ 0）, archived_tasks_v1 の max(id)（行が無ければ 0）)` を読み、`DELETE FROM sqlite_sequence WHERE name = 'tasks'` してから、その値で `INSERT` する
   - 理由: 新しい `tasks` に `id` を明示して入れると、`sqlite_sequence` には写した行の最大値しか残らない（1 行も写らなければ行自体ができない）。改名で旧テーブルの行の名前は `tasks_v1` に変わり、手順 7 の DROP でその行も消える。続きの番号が戻ると、新しいタスクの `id` がアーカイブ済みのタスクの `id` と重なり、次のアーカイブが `archived_tasks` の主キー違反で失敗する。`UPDATE` ではなく `DELETE` → `INSERT` にするのは、行が無い場合も扱うため。手順 7 より前に行う
6. `task_github_links` / `task_urls` を作る。`tasks_v1` の `issue_repo` / `issue_number` を `kind = 'issue'`、`pr_repo` / `pr_number` を `kind = 'pr'` として、新しい `tasks` に写った行の分だけ入れる（片方の列だけ NULL の行は入れない）。新しい `archived_tasks`・`archived_task_github_links`・`archived_task_urls` も作り、`archived_tasks_v1` から `project_id IN (SELECT id FROM archived_projects)` の行だけを同じように写す（design.md U11。`stage` などはそのまま。外部キーが無いので書き換えない）
7. `tasks_v1` / `project_repos_v1` / `archived_tasks_v1` を消す
8. `PRAGMA foreign_key_check` が 1 行でも返したら例外を投げる（トランザクションごと巻き戻り、版 1 のまま残る）
9. `user_version = 2`

外部キー違反になる既存行は、手順 3・4・6 の写す条件で落とす（design.md U11）。手順 8 の `foreign_key_check` は、それでも違反が残った場合（手順の誤り）の保険

- 改名は `ALTER TABLE ... RENAME TO`（SQLite 3.26 以降の既定の動き）。改名の時点では、どのテーブルもこの 3 つを参照していないので、参照の書き換えは起きない。新しいテーブルの外部キーは、作った時点の名前（`tasks` / `projects` / `archived_tasks`）を指す

### 起動時のステージの突き合わせ

- `readStageNames(db): string[]`（`SELECT name FROM stages`）を `db.ts` に置く
- 純粋関数 `stageMismatchMessage(codeStages: readonly string[], dbStages: readonly string[]): string | null`（`src/shared/task.ts`）。集合として比べ、同じなら null。違えば「DB のステージ一覧がアプリと一致しません」と、「DB に無い: …」「アプリに無い: …」の行（該当があるものだけ、値はコードの並び・名前順）を改行でつないだ文を返す
- `index.ts` の `whenReady` で `openDatabase` の直後に呼ぶ。null でなければ `dialog.showMessageBoxSync({ type: 'error', message, buttons: ['OK'] })` を出し、`app.quit()` し、以降の初期化（config の読み込み・ウィンドウ・取得）をしない。DB は今までどおり `will-quit` の `db?.close()` で閉じる
- 移行が例外を投げた場合（`foreign_key_check` の違反、バックアップの失敗など。design.md U12）: `whenReady` の中で `openDatabase` を try で包み、捕まえたら `dialog.showMessageBoxSync({ type: 'error', message: 'DB の更新に失敗しました', detail: <例外のメッセージ>, buttons: ['OK'] })` を出して `app.quit()` し、以降の初期化をしない。失敗した段のトランザクションは巻き戻っているので、DB は失敗した段の前の版のまま（版 0 からなら、段 1 は確定して版 1。段 1 はデータを消さない）
  - `openDatabase` の中で、接続を作った後の処理（`journal_mode`・`foreign_keys` の切り替え・移行）をすべて try で包み、catch で `close()` してから投げ直す（`db` に入る前の接続は、ほかに閉じる手段が無い）。`new Database` 自体の失敗（ファイルが壊れているなど）では接続ができていないので閉じない。この場合も同じダイアログになる
- 2 つのダイアログとも、出す直前に `app.focus({ steal: true })` を呼ぶ（`LSUIElement: true` で Dock に出ないアプリなので、親ウィンドウ無しのダイアログが他のウィンドウの後ろに出て「起動しない」ように見えるのを防ぐ）

### TaskStore

- 読み取り（`selectOpen` / `selectOne`）は `tasks` に `task_github_links` を `kind = 'issue'` と `kind = 'pr'` で 2 回 LEFT JOIN し、今までと同じ `TaskRow`（`issue_repo` などの別名）を返す。`toRecord` はそのまま
  - `toRecord` の「知らないステージなら null」は残す。外部キーと起動時の突き合わせで起きなくなるが、型を絞るための分岐として必要
- 紐づけ（`linkIssue` / `linkPr`）は共通の `linkTx(projectId, id, kind, ref)` にまとめ、1 つのトランザクションで:
  1. 対象のタスク（このプロジェクトの未完了のもの）を読む。無ければ `task not found`
  2. `ref === null` なら `DELETE FROM task_github_links WHERE task_id = ? AND kind = ?` で終わり
  3. 既にその種類のリンクがあれば「先に今の Issue / PR の紐付けを外してください」
  4. 同じ `kind` / `repo` / `number` を持つ未完了のタスクを数える（`task_github_links` と `tasks` を JOIN、`done_at IS NULL`。プロジェクトでは絞らない。今の部分 UNIQUE が全体にかかっているのと同じ）。1 件以上なら「すでに別のタスクに紐づいています」
  5. 入れる。`kind = 'issue'` なら、続けて Issue のメモをタスクのメモへ移す（今の `linkIssueTx` と同じ）
  - better-sqlite3 は同期なので、4 と 5 の間に別の操作は入らない（design.md「リンク用のテーブル」の「アプリ側のビジネスロジックで守る」）
- `isUniqueViolation` を `SQLITE_CONSTRAINT_UNIQUE` / `SQLITE_CONSTRAINT_PRIMARYKEY` だけに絞る。今は `SQLITE_CONSTRAINT` で始まるもの全部を拾っていて、外部キー違反（`SQLITE_CONSTRAINT_FOREIGNKEY`）まで「既にあります」の文言にしてしまうため
- `create` は `project_id` を必ず入れる（今までどおり）。存在しないプロジェクトなら外部キー違反の例外になる（呼び出し側は送り元のプロジェクトしか渡さないので起きない）

### ProjectStore

- `adoptOrphanTasks`（プロジェクトが 0 件のとき `project_id` が NULL のタスクを取り込む）を消す。`project_id` が NOT NULL になり、取り込む対象が無いため。`create` のコメントからも消す
- `countLinkedOpen`（リポジトリを外すときの拒否判定）は `SELECT COUNT(DISTINCT t.id) FROM task_github_links l JOIN tasks t ON t.id = l.task_id WHERE t.done_at IS NULL AND l.repo = ?` にする（`repo` は `NOCASE` の列なので、今の `COLLATE NOCASE` 指定と同じ結果）
- `archiveTx`: `archived_projects` → `archived_tasks`（列を明示）→ `archived_task_github_links` / `archived_task_urls`（`tasks` と JOIN し、そのプロジェクトの完了済みタスクの分）→ `tasks` の削除（リンクは `CASCADE` で消える）→ `project_repos` → `projects` の順。外部キーの向きどおりに、参照される側を先に入れ、参照する側を先に消す

## 実装ステップとコミット分割案

1. 移行の段化（版 1 の処理をそのまま段 1 に移すだけ。挙動は変わらない）
2. 版 2: スキーマの段、`foreign_keys = ON`、`TaskStore` / `ProjectStore` の書き換え、`isUniqueViolation` の絞り込み（スキーマとストアは片方だけでは動かないので 1 コミット）
3. 起動時のステージの突き合わせと移行失敗のダイアログ（`stageMismatchMessage` とテスト、`readStageNames`、`index.ts`）
4. ドキュメント（`docs/projects/impl.md` / `docs/local-tasks/impl.md` の 1 行）

## テスト

- 新しい純粋関数 `stageMismatchMessage` のユニットテスト: 一致（並びが違っても一致）、DB に足りない、DB に余計なものがある、両方
- DB の読み書き（移行・ストア）は、これまでの方針どおりテストせず動作確認で見る（DB のテストの仕組みは #1）
- 動作確認:
  - 版 1 の DB（今使っている DB の複製）で起動し、版 2 になること。タスク・紐付け・メモ・ステージ・完了済みが残り、`PRAGMA foreign_key_check` が空であること
  - 新しい空の DB で起動し、版 2 になること
  - 版 1 の DB に、5 値以外の `stage`、`project_id` が NULL のタスクを手で入れてから起動し、前者は「着手可能」になり、後者は消えること
  - `stages` から 1 行消した DB で起動し、エラーダイアログが出て終了すること
  - 版 1 の DB に、存在しないプロジェクトを指す `tasks` / `project_repos` の行と、存在しないアーカイブ済みプロジェクトを指す `archived_tasks` の行を入れてから起動し、どれも消えて移行が通ること。`naniyaru.v1-backup.db` ができ、2 回目の起動では作り直されないこと
  - 移行を失敗させた場合に、「DB の更新に失敗しました」のダイアログが前面に出て終了し、DB が版 1 のまま残ること。失敗のさせ方は 2 通り: 版 1 の DB に `stages` という名前のテーブルを先に作っておく（本体の手順 1 の CREATE が失敗する）、`naniyaru.v1-backup.db.tmp` の場所に同名のフォルダを置く（複製が失敗する）。後者では事前の削除が例外になる（`recursive` なしではフォルダを消せない）。ここで見るのは「前処理で例外が出たら、ダイアログを出して終了し、バックアップも移行もされない」こと
  - ステージのずれのダイアログも前面に出ること
  - 同じ Issue を、表記の大文字小文字を変えて別のタスクに紐づけようとして、拒否されること
  - 紐づけ・紐づけ解除・PR の紐づけ・完了が今までどおり動くこと
  - リンクのあるタスクを含むプロジェクトの削除で、`archived_task_github_links` に紐付けが残ること
  - 未完了のタスクがリンクしているリポジトリを外そうとして、拒否されること

## 実装状況

- ステップ 1（移行の段化）: 完了
- ステップ 2（版 2 のスキーマ・ストア・`isUniqueViolation`）: 完了
- ステップ 3（ステージの突き合わせ・移行失敗のダイアログ）: 完了
- ステップ 4（ドキュメントの 1 行）: 完了
- 動作確認: 2026-12-19 にユーザーが今使っている DB で起動し、問題が無いことを確認。「テスト」節の一覧のうち、失敗系（ステージのずれ・移行失敗・不正な行を入れた DB）は実施していない（利用者が本人だけで、壊れても構わないとユーザー判断）

## 既知の制約・TODO

- 版 0 の DB（プロジェクト機能より前のもの）から直接上げると、段 1 で全タスクの `project_id` が NULL になり、段 2 で全タスクが消える（design.md「移行の時点で NULL のタスクは削除」の結果。今まではその後の config.repos の取り込みが「default」に取り込んでいた）。バックアップには残る
- 版 1 の部分 UNIQUE は大文字小文字を区別していたので、`Owner/Repo#1` と `owner/repo#1` に別々の未完了タスクが付いた状態がありえ、移行はそれを検出しない（`validateLinkInput` が表記を揃えるので、まず起きない）。動作確認で、版 1 の DB に重複が無いことを SQL で確かめる
- `issue_notes` は #19 で廃止するまで、大文字小文字を区別したまま・外部キーなしで残る
- `task_urls` / `archived_task_urls` は作るだけで、読み書きするコードはまだ無い（#18）

## レビュー指摘と対応

### レビュー第 1 周（2026-12-19）

- 機械的検証: typecheck / lint / test（215 件）は pass。DB の移行とストアはユニットテストが無いため、実行時の検証は省略した（「テスト」節の動作確認で見る）
- ドキュメントレビュー: 実装で触ったのは「実装状況」だけなので skip
- コードレビュー: 5 レンズで重複を除き 21 件。決定済みの仕様どおりの 2 件（`project_id` が NULL のタスクの削除、5 値以外のステージの寄せ）と、前提が誤っていた 1 件（`taskStore.create` が未配線）を除外し、残る 18 件を採点した結果、閾値 75 以上は 0 件。最高は名前の似た `countOpenLinked` / `countLinkedOpen`（70）、到達しない `if (!step) continue`（65）、`readStageNames` が try の外（55）
- 秘匿値の露出チェック: このタスクで環境変数・secret の実値は扱っておらず、照合する値が無いので第 2 段は省略（Lens 5 の形による検出は 0 件）
- 実装エージェントが `docs/projects/impl.md` / `docs/local-tasks/impl.md` に prettier をかけた整形差分は範囲外として取り消し、1 行の追記だけにした

### ドキュメントレビュー（3 回目、2026-12-19）

- **指摘:** `.tmp` にフォルダを置く動作確認は、一時ファイルを消す API によって結果が変わる / **対応方針:** 事前の削除を `fs.rmSync(tmp, { force: true })`（`recursive` なし）と明記し、確認の狙いを書き添える / **状態:** 対応済み

### ドキュメントレビュー（再レビュー、2026-12-19、U10〜U12 の反映後）

- **指摘:** `VACUUM INTO` が途中で失敗すると壊れたファイルが残り、次回は「既にある」として複製を飛ばす / **対応方針:** 一時ファイルに書いてから改名、失敗時と開始時に一時ファイルを消す / **状態:** 対応済み
- **指摘:** 移行失敗の動作確認（同名フォルダ）では、`existsSync` が真になり失敗しない / **対応方針:** `stages` テーブルを先に作る方法と、`.tmp` の場所にフォルダを置く方法に変更 / **状態:** 対応済み
- **指摘:** `VACUUM INTO` の出力先を SQL に埋め込むと `'` で壊れる / **対応方針:** バインドで渡す / **状態:** 対応済み
- **指摘:** 失敗時の `close()` は移行だけでなく接続直後から包む / **対応方針:** 接続後の処理すべてを try で包む / **状態:** 対応済み
- **指摘:** 版 0 の DB は失敗時に版 1 で残る / **対応方針:** impl.md と design.md の文言を「失敗した段の前の版」に直す / **状態:** 対応済み
- **指摘:** 起動時のダイアログが前面に出ない可能性（`LSUIElement`）/ **対応方針:** 直前に `app.focus({ steal: true })`、動作確認に追加 / **状態:** 対応済み
- **指摘:** impl.md に design.md の古い表現（部分 UNIQUE）が残っている / **対応方針:** 直す / **状態:** 対応済み
- **指摘:** 「複製に失敗したら移行しない」「空の DB では複製しない」が design.md に無い / **対応方針:** どちらも会話でユーザー確認済みなので design.md「移行前のバックアップ」に記録 / **状態:** 対応済み

### ドキュメントレビュー（初稿、2026-12-19）

- **指摘:** `sqlite_sequence` の引き継ぎが、1 行も写らない場合と DROP との順序で抜けている（id が戻り、次のアーカイブが主キー違反で失敗する）/ **対応方針:** 番号付きの手順 5 にし、`archived_tasks` の最大 id も含めて `DELETE` → `INSERT` で入れる / **状態:** 対応済み
- **指摘:** 存在しないプロジェクトを指すタスクの削除を impl.md が独自に決めている。`project_repos` / `archived_tasks` の同種の行は未記載で、移行の失敗になる / **対応方針:** design.md の未決事項にしてユーザー確認 → U11「どれも削除」で、手順 3・4・6 の写す条件にした / **状態:** 対応済み
- **指摘:** 版 0 の DB から上げると全タスクが消える / **対応方針:** 「既知の制約」に明記し、ユーザーに伝える / **状態:** 対応済み（ユーザーに報告）
- **指摘:** 移行の失敗時、プロセスだけが残り、利用者には起動しないように見える / **対応方針:** 見せ方は外から観測できる振る舞いなので、design.md の未決事項にする → U12「エラーダイアログを出して終了」で、「起動時のステージの突き合わせ」の節に足した / **状態:** 対応済み
- **指摘:** `VACUUM INTO` を段の構造に入れる口が無い / **対応方針:** 段に `before` を持たせ、本体の番号付き手順から外す / **状態:** 対応済み
- **指摘:** 存在しない「design.md U7」の参照 / **対応方針:** 決定事項の節名に直す / **状態:** 対応済み
- **指摘:** `task_urls` に design.md に無い列を足している / **対応方針:** #18 で見直す仮の形と明記 / **状態:** 対応済み
- **指摘:** design.md の「部分 UNIQUE `(task_id, kind)`」の表現、`archived_task_github_links.repo` の照合順序が未記載 / **対応方針:** design.md を「一意制約」に直す（意味は同じ）。アーカイブ側も `NOCASE` にする / **状態:** 対応済み
- **指摘:** 移行直後に、大文字小文字だけ違う同じ Issue へ未完了タスクが 2 件付いている可能性 / **対応方針:** 「既知の制約」に書き、動作確認で確かめる / **状態:** 対応済み
- **指摘:** 突き合わせで終了するとき `db.close()` が `will-quit` と二重 / **対応方針:** `app.quit()` だけにして `will-quit` に任せる / **状態:** 対応済み
