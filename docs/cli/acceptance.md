# 受け入れ要件 — AI エージェント向けの CLI を整備する

- 状態: 承認済み(2026-12-20)

### AC-1. プロジェクトの一覧・詳細・作成・改名・リポジトリ追加と削除

- 種別: 機能
- 出典: design.md R1, R5
- 確認方法: ① 自動テスト
- Given 空のデータディレクトリと、`gh` がリポジトリ存在確認で `owner/RepoA`・`owner/RepoB`・`owner/RepoC` を返す環境がある
- When
  1. `project create "  Empty  "`（`--repo` なし・前後空白付き）と `project create Alpha --repo https://github.com/owner/repoa --repo owner/repob`（複数 `--repo`）を実行する
  2. `project add-repo Alpha owner/repoc`、`project rename Alpha "  Beta  "`、`project list`、`project show Beta` を順に実行する
  3. `project remove-repo Beta https://github.com/OWNER/REPOB` と、存在しないリポジトリに対する `project remove-repo Beta owner/missing` を実行する
  4. 不正なリポジトリ形式（例: `not-a-repo`）を `project create` / `add-repo` / `remove-repo` に渡す
- Then
  - 正常系コマンドはいずれも終了コード `0`・JSON `{ ok: true, data: ... }` を返す
  - プロジェクト名の前後の空白が除かれて保存される（`"Empty"`, `"Beta"`）
  - `project create`（`--repo` なし・複数指定）および `add-repo` で保存されたリポジトリ表記が `gh` の返した `owner/RepoA`・`owner/RepoB`・`owner/RepoC` に揃う
  - `project list` / `project show` が ID 順で ID・名前・リポジトリ一覧・`taskCounts: { open, done }` を正しく返す
  - `project remove-repo` は URL 形式かつ大文字小文字が異なる入力でも一致するリポジトリを外し、存在しないリポジトリには終了コード `3`（`NOT_FOUND`）を返す
  - 不正なリポジトリ形式はいずれも終了コード `2`（`INVALID_ARGUMENT`）で拒否される

### AC-2. プロジェクト削除（アーカイブ）と確認フラグ・未完了タスク抑止

- 種別: 機能
- 出典: design.md R1, R5
- 確認方法: ① 自動テスト
- Given プロジェクト `P1`（リポジトリ `owner/repo`）に未完了タスク 1 件と完了済みタスク 1 件がある
- When
  1. 存在しないプロジェクトに対して `project delete Missing`（`--yes` なし）を実行する
  2. 未完了タスクがある状態で `project delete P1`（`--yes` なし）と `project delete P1 --yes` を実行する
  3. 未完了タスクを完了にしてから `project delete P1`（`--yes` なし）を実行する
  4. `project delete P1 --yes` を実行する
  5. 同じ名前 `P1`・同じリポジトリ `owner/repo` で `project create` を実行する
- Then
  1. 存在しないプロジェクトは `--yes` の有無にかかわらず終了コード `3`（`NOT_FOUND`）を返す
  2. 未完了タスクがある状態では `--yes` の有無にかかわらず終了コード `1`（`BLOCKED`）が優先されて拒否される
  3. 未完了タスクが 0 件で `--yes` が無い場合、終了コード `2`（`CONFIRMATION_REQUIRED`）を返し、エラー内容（`message` または `hint`）にプロジェクト名 `P1`・完了済みタスク件数（2 件）・`--yes` の案内が含まれ、プロジェクトは削除されない
  4. 終了コード `0` で成功し、`archivedProjectId`・`name`・`archivedDoneTasks: 2` を返し、`project list` から消え、アーカイブ済みプロジェクト・アーカイブ済みタスクとして DB に残る（物理削除されない）
  5. 名前とリポジトリが解放されているため、新しい `P1` の作成が終了コード `0` で成功する

### AC-3. タスクの一覧（絞り込み）と詳細取得

- 種別: 機能
- 出典: design.md R2
- 確認方法: ① 自動テスト
- Given プロジェクト `P1`（`owner/repo`）と `P2` に複数ステージ・Issue/PR 紐づけ済み・完了済みのタスクが登録されている
- When
  1. `task list --project P1`、`task list --all-projects`、`task list --project P1 --stage inProgress`、`task list --project P1 --issue owner/repo#12`、`task list --project P1 --pr https://github.com/OWNER/REPO/pull/34`、`task list --project P1 --include-done` を実行する
  2. 不正な組み合わせ・値として `task list --project P1 --all-projects`、`task list --project P1 --stage invalid`、`task list --project P1 --issue invalid-ref`、`task list --project P1 --pr invalid-ref` を実行する
  3. `task show <id>` を未完了タスク・完了済みタスク・存在しない ID・別プロジェクトを `--project P2` 明示した `P1` のタスク ID で実行する
- Then
  1. `task list --project P1` は `P1` の未完了タスクのみを ID 順で返し、各フィルタオプションは条件に一致するタスクのみを返す（`--issue` / `--pr` は URL 形式かつ大文字小文字無視で一致する）
  2. `--project` と `--all-projects` の併用、不正な `--stage` 値、不正な `--issue` / `--pr` ref 形式はいずれも終了コード `2`（`INVALID_ARGUMENT`）になる
  3. `task show` は未完了・完了済みどちらも `id`・`projectId`・`projectName`・`title`・`stage`・`lastComputedStage`・`memo`・`issue`・`pr`・`urls`・`createdAt`・`doneAt` を返し、存在しない ID および `--project` 不一致の ID は終了コード `3`（`NOT_FOUND`）になる

### AC-4. タスクの作成（一括属性指定・バリデーション・トランザクション性）

- 種別: 機能
- 出典: design.md R3, R5
- 確認方法: ① 自動テスト
- Given プロジェクト `P1`（リポジトリ `owner/repo`）がある
- When
  1. `task create "  基本タスク  " --project P1` を実行する
  2. `task create "詳細タスク" --project P1 --stage inProgress --issue OWNER/REPO#10 --pr https://github.com/OWNER/REPO/pull/20 --memo "初期メモ"` を実行する
  3. `task create "標準入力メモ" --project P1 --memo-stdin` に標準入力で複数行テキストを渡して実行する
  4. `task create "不正同時指定" --project P1 --issue other/repo#1`（プロジェクト外リポジトリ）および既存未完了タスクに紐づいている Issue / PR と重複する `--issue` / `--pr` 指定を実行する
  5. 不正入力として、空タイトル・201 文字タイトル・不正 `--stage invalid`・20,001 文字 `--memo`・`--memo "a" --memo-stdin` 併用・不正 `--issue invalid-ref` をそれぞれ試す
- Then
  1. 前後空白が除かれたタイトル `"基本タスク"`・既定ステージ `ready` でタスクが作られ、終了コード `0` で `TaskDetail` を返す
  2. 指定したステージ・Issue・PR・メモがすべて反映されたタスクが作られ、Issue・PR のリポジトリ表記はプロジェクトの登録表記（`owner/repo`）に揃う
  3. 標準入力の内容がそのままメモとして保存される
  4. いずれも終了コード `1`（`CONFLICT`）で失敗し、タスク自体が DB に 1 件も追加されない（部分作成されない）
  5. いずれも終了コード `2`（`INVALID_ARGUMENT`）で拒否され、タスクが作成されない

### AC-5. タスクのタイトル変更・ステージ変更・メモ更新・完了と完了済み保護

- 種別: 機能
- 出典: design.md R3, R5
- 確認方法: ① 自動テスト
- Given プロジェクト `P1` と `P2` があり、`P1` に未完了タスク 1 件（初期メモ空）がある
- When
  1. `task rename <id> "  新しいタイトル  "` と空文字・201 文字タイトル、さらに別プロジェクト `--project P2` を明示した `task rename <id> "別プロジェクト"` を実行する
  2. `task stage <id>` で 5 値すべて（`waiting`・`ready`・`assigned`・`inProgress`・`mergeWait`）と不正値 `task stage <id> invalid` を実行する
  3. 既存メモ空の状態で `task memo <id> "1行目" --append` → `task memo <id> "2行目" --append` → `task memo <id> --stdin --append` → `task memo <id> "上書き"` → `task memo <id> --stdin` → `task memo <id> --clear` を順に実行する（あわせて値未指定の `task memo <id>`・`<text>` と `--stdin` 同時指定・`--clear --append` 併用・20,001 文字の上書き・`--append` 結合後に 20,000 文字を超えるケースを試す）
  4. `task complete <id>` を実行する
  5. 完了後に `task rename` / `task stage` / `task memo` / `task complete` を再実行する
- Then
  1. 前後の空白が除かれたタイトルに更新される。空や 201 文字以上は終了コード `2`（`INVALID_ARGUMENT`）、別プロジェクト明示は終了コード `3`（`NOT_FOUND`）となり変更されない
  2. 5 値すべてが受け付けられてステージが更新され、不正値は終了コード `2`（`INVALID_ARGUMENT`）になる
  3. 空メモへの `--append` は先頭改行を付けず `"1行目"`、2 回目の `--append` で `"1行目\n2行目"`、`--stdin --append` でさらに末尾追記となり、以降の上書き・標準入力反映・クリアが順に反映される。値未指定・複数同時指定・併用不可指定・20,000 文字超過（上書きおよび `--append` 結合後）はいずれも終了コード `2`（`INVALID_ARGUMENT`）で拒否される
  4. `doneAt` が設定されて完了になり、DB にレコードが残る
  5. 完了済みタスクへの書き込み・再完了はいずれも終了コード `1`（`ALREADY_COMPLETED`）で拒否される

### AC-6. Issue / PR の紐づけ・付け替え・解除

- 種別: 機能
- 出典: design.md R3, R5
- 確認方法: ① 自動テスト
- Given プロジェクト `P1`（`owner/repoA`, `owner/repoB`）に未完了タスク `T1`・`T2` と、Issue `owner/repoA#99` および PR `owner/repoB#99` を紐づけた完了済みタスク `T3` がある
- When
  1. `T1` に `task link-issue <T1> owner/repoa#1` と `task link-pr <T1> https://github.com/owner/repoB/pull/2` を実行する
  2. `T1` に不正形式の ref（`invalid-ref`）およびプロジェクト外リポジトリの `task link-issue <T1> other/repo#9` と `task link-pr <T1> other/repo#9` を試す
  3. `T1` に同じ Issue `owner/repoA#1` を `--replace` なし・ありで試し、別 Issue `owner/repoA#3` を `--replace` なし・ありで実行する。さらに `T2` に紐づいている Issue やプロジェクト外リポジトリへ `--replace` で付け替えを試す（PR でも同様に検証する）
  4. `T2` に既に未完了タスク `T1` へ紐づいている Issue `OWNER/REPOA#3` と PR `OWNER/REPOB#2`（リポジトリ名の大文字小文字違いを含む）を紐づけようとする
  5. `T2` に完了済みタスク `T3` へ紐づいている Issue `owner/repoA#99` と PR `owner/repoB#99` を紐づける
  6. `task unlink-issue <T1>` を 2 回、`task unlink-pr <T1>` を 2 回実行する
  7. 完了済みタスク `T3` に対して `link-issue` / `unlink-issue` / `link-pr` / `unlink-pr` を実行する
- Then
  1. 別々のリポジトリの Issue / PR がそれぞれ紐づき、保存表記はプロジェクトのリポジトリ表記（`owner/repoA`, `owner/repoB`）に揃う
  2. 不正形式の ref は終了コード `2`（`INVALID_ARGUMENT`）、プロジェクト外リポジトリの紐づけはいずれも終了コード `1`（`CONFLICT`）で拒否される
  3. 既存紐づけがある状態で `--replace` なしは（同一・別番号とも）終了コード `1`（`CONFLICT`）で拒否され、`--replace` ありは有効な同一・別番号なら終了コード `0` で更新される。`--replace` の付け替え先が重複やプロジェクト外リポジトリ等で失敗する場合は終了コード `1`（`CONFLICT`）となり、元の紐づけが消えずに維持される
  4. 別の未完了タスクが既に紐づけている Issue・PR は（大文字小文字違いを含め）終了コード `1`（`CONFLICT`）で拒否される
  5. 完了済みタスクに紐づく Issue・PR は未完了タスク `T2` へ終了コード `0` で紐づけられる（ADR-0003）
  6. 1 回目で外れ、2 回目（既に未紐づけ）も冪等に終了コード `0` で成功する
  7. 完了済みタスクへの操作はいずれも終了コード `1`（`ALREADY_COMPLETED`）で拒否される

### AC-7. タスクの関連リンク（`task_urls`）の参照・追加・更新・削除と制約

- 種別: 機能
- 出典: design.md R4, R5
- 確認方法: ① 自動テスト
- Given プロジェクト `P1` に未完了タスク `T1` と `T2` がある
- When
  1. `T1` に `task url add <T1> " https://example.com/doc " --label " 設計書 "`、ラベルなし URL（`--label` 省略）、GitHub URL、重複 URL を含め 5 件追加し、6 件目の追加を試す
  2. 不正 URL（`http://example.com`、不正文字列、2,001 文字（2,000 文字超））と不正ラベル（101 文字）を試す
  3. `task url list <T1>` を実行する
  4. `task url update <T1> <urlId> --label "更新ラベル"` と `--url` のみ更新、引数なし更新、不正 `--url`（`http://example.com`）・不正 `--label`（101 文字）、存在しない（または `T2` の）`urlId` の更新を試す
  5. `task url remove <T1> <urlId>` で削除し、存在しない（または `T2` の）`urlId` の削除、および存在しない `<task-id>` に対する削除も試す
  6. `T1` を完了してから `task url add` / `update` / `remove` と `task url list` を試す
- Then
  1. 5 件まで追加でき、前後の空白を除いた URL・ラベルで保存される（ラベルなし URL は `label: ""` で保存される）。6 件目は終了コード `1`（`CONFLICT`）で拒否される
  2. 不正 URL・不正ラベルはいずれも終了コード `2`（`INVALID_ARGUMENT`）で拒否される
  3. 関連リンクが追加順で返り、`task show <T1>` の `urls` とも一致する
  4. 指定フィールドのみ更新され、引数なし・不正 URL・不正ラベルはいずれも終了コード `2`（`INVALID_ARGUMENT`）、存在しない・別タスクの `urlId` は終了コード `3`（`NOT_FOUND`）で何も変えない
  5. 対象リンクが消え、存在しない・別タスクの `urlId` の削除は何も消さず終了コード `0` で成功する。存在しない `<task-id>` への削除は終了コード `3`（`NOT_FOUND`）になる
  6. 完了済みタスクへの変更は終了コード `1`（`ALREADY_COMPLETED`）で拒否され、`task url list` は終了コード `0` で参照できる

### AC-8. 既存 ADR 制約・バリデーション・`config.json`・ステージ突き合わせの遵守

- 種別: 機能
- 出典: design.md R5
- 確認方法: ① 自動テスト
- Given テスト用データディレクトリがある
- When
  1. 空 DB の状態で `repos` を含む正常な `config.json` を置いて `project list` を実行する
  2. プロジェクト名が空・51 文字・重複（大文字小文字違い `Alpha` と `alpha` は許可）で `project create` / `rename` を実行する
  3. 有効なリポジトリと `gh` 存在確認に失敗するリポジトリを両方 `--repo` 指定した `project create`、別プロジェクトに所属済みのリポジトリを指定した `project create` / `add-repo`、および同一プロジェクトに既に所属するリポジトリ（大文字小文字違い含む）の再 `project add-repo` を実行する
  4. 未完了タスクが紐づいているリポジトリに対して `project remove-repo` を実行し、そのタスクを完了にしたあとに再度 `project remove-repo` を実行する
  5. 不正な JSON の `config.json` を配置した状態で `project create` / `rename` / `add-repo` / `remove-repo` / `delete` と、`project list` / `task create` を実行する
  6. DB の `stages` テーブルにコードと一致しない値を混ぜた状態で任意の DB アクセスコマンドを実行する
- Then
  1. CLI から `config.repos` の自動取り込みは行われず、`projects` は空配列のまま返る
  2. 空・51 文字は終了コード `2`（`INVALID_ARGUMENT`）、同名重複は終了コード `1`（`CONFLICT`）、大文字小文字違いは成功する
  3. 1 件でも失敗する複数 `--repo` 指定ではプロジェクト自体が作られず、同一・他プロジェクト所属の重複リポジトリ（大文字小文字違い含む）はいずれも終了コード `1`（`CONFLICT`）、`gh` 失敗は終了コード `1`（`GH_ERROR`）になる
  4. 未完了タスクが紐づいている間は終了コード `1`（`BLOCKED`、エラーに件数を含む）で拒否され、完了済みタスクのみになったあとは終了コード `0` で外せる（ADR-0019）
  5. `config.json` エラー時はプロジェクト変更系すべてが終了コード `1`（`CONFIG_ERROR`）で拒否され、`project list` と `task create` は成功する
  6. 終了コード `1`（`DB_ERROR`）で失敗する

### AC-9. アプリ未起動時のローカル DB 動作と永続化

- 種別: 機能
- 出典: design.md R6
- 確認方法: ① 自動テスト
- Given リロード用ソケットが存在しない（Electron アプリ未起動）のデータディレクトリがある
- When `project create` → `task create` → `task memo` → `task url add` → `task list` を順に別々の呼び出しで実行する
- Then すべての書き込みコマンドが終了コード `0`・`notified: false` で成功し、後続の `task list` / `task show` で保存されたデータが取得できる

### AC-10. リロード通知の自動送信・`--no-notify`・明示的 `reload` コマンド

- 種別: 機能
- 出典: design.md R7
- 確認方法: ① 自動テスト
- Given データディレクトリ内で `startReloadServer` により Unix ドメインソケット `<data-dir>/naniyaru.sock` が待ち受けている（DB 未作成のケースも別途用意する）
- When
  1. `project create`（リポジトリなし・リポジトリあり）、`project rename`、`task create`（既定 `ready`・`--stage inProgress`・`--issue` 付き・`--pr` 付き）、`task stage <id> ready`、`task stage <id> inProgress`、`task memo`、`task url add`、`task complete`、`task link-issue`、`task unlink-issue`、`task link-pr`、`task unlink-pr`、`project add-repo`、`project remove-repo`、`project delete --yes` を実行する
  2. `--no-notify` を付けて `task rename` を実行する
  3. DB 未作成の状態で引数なし `naniyaru reload` および `naniyaru reload --refresh` を実行し、DB 作成後に `naniyaru reload --project <プロジェクト名>`（`--refresh` なし）、`naniyaru reload --refresh --project <プロジェクト名>`、および存在しない `--project missing` を実行する
  4. ソケットサーバーを閉じた状態で `naniyaru reload` を実行する
- Then
  1. 各コマンドが `notified: true` で成功し、サーバーが仕様どおりのリクエスト JSON を受信する:
     - `project create` はリポジトリあり時のみ `refreshProjectIds` を含み、`project delete --yes` は `projectIds` を省略し `refreshProjectIds`・通知抑止を送らない
     - `task create` は `ready` 作成時のみ `suppressReady`、`--issue` 付きで `suppressLinkTaskIds` と `refreshProjectIds`、`--pr` 付きで `refreshProjectIds` を含む（`--stage inProgress` のみでは `suppressReady` を送らない）
     - `task stage ready` は `suppressReady` を送り、`task stage inProgress`・`task memo`・`task url add`・`task complete`・`project rename` では `projectIds` のみを送り `suppressReady`・`refreshProjectIds` を送らない
     - `task link-issue` は `refreshProjectIds` と `suppressLinkTaskIds`、`task unlink-issue` / `task link-pr` / `task unlink-pr` / `project add-repo` / `project remove-repo` は `projectIds` と `refreshProjectIds` を送る
  2. `--no-notify` 時はサーバーに通知が届かず `notified: false` を返す
  3. DB 未作成時の引数なし `reload` は DB を作成せずに `reloaded: true, refreshed: false, projectIds: null`、`reload --refresh` は DB を作成せずに `reloaded: true, refreshed: true, projectIds: null` を返してサーバーに `refreshAll: true` が届く。`reload --project <プロジェクト名>` は `reloaded: true, refreshed: false, projectIds: [<id>]` を返してサーバーに `projectIds: [<id>]` のみ（`refreshProjectIds`・`refreshAll` なし）が届き、`reload --refresh --project <プロジェクト名>` は `reloaded: true, refreshed: true, projectIds: [<id>]` を返してサーバーに `refreshProjectIds: [<id>]` が届く。存在しない `--project` は終了コード `3`（`NOT_FOUND`）になる
  4. サーバー停止中の `reload` は終了コード `1`（`APP_NOT_RUNNING`）を返す

### AC-11. アプリ側リロードハンドラの反映ロジック

- 種別: 機能
- 出典: design.md R7
- 確認方法: ① 自動テスト
- Given `design.md` の `ReloadHandlerDeps` 契約を満たすテスト用 `deps` と、プロジェクト追加・改名・削除を反映した状態がある
- When `applyReload(req, deps)` を各ケース（プロジェクト追加 / 改名 / 削除、現存 ID と削除済み ID が混在する `suppressReady`・`suppressLinkTaskIds`・`projectIds`・`refreshProjectIds`、`refreshAll: true`、`projectIds` 省略）で呼び出す
- Then
  - 新設プロジェクトにのみ `ensureRuntime` が呼ばれ（既知の現存プロジェクトには重複呼び出しされない）、削除済みプロジェクト（`knownProjectIds` にあり `listProjects` に無い ID）に対して `removeProject` が呼ばれる
  - 現存する全プロジェクトに対して `syncProjectName` が呼ばれ、常に `rebuildMenusAndTray` が呼ばれる
  - `ensureRuntime`・`suppressReadyNotice`・`suppressLinkNotice` は `publishProject` より前に呼ばれ、削除済み ID には `suppressReadyNotice`・`suppressLinkNotice` が呼ばれない
  - `publishProject` は指定された現存プロジェクト（省略時は現存する全プロジェクト）のみに呼ばれ、削除済み ID には呼ばれない
  - `requestRefresh` は `refreshAll: true` のとき現存する全プロジェクト、それ以外は `refreshProjectIds` のうち現存するプロジェクトのみに呼ばれる

### AC-12. 起動中 Electron アプリでの画面・メニュー・通知の即時反映

- 種別: 機能
- 出典: design.md R7
- 確認方法: ③ ユーザーの手動確認
- Given 起動中の naniyaru アプリでプロジェクトのウィンドウを開いている
- When ターミナルから `naniyaru task create`、`task stage <id> ready`、`task memo`、`task complete`、`project rename`、`project create`、`project delete --yes`、および `naniyaru reload --refresh` を実行する
- Then
  - ボードのカード・ステージ・メモ・メニューバーの「着手 N」・プロジェクトメニュー・ウィンドウタイトルが再起動や手動更新なしで即時反映される
  - `project create` で新設されたプロジェクトはメニューに追加され、ウィンドウは自動で開かない
  - `project delete --yes` を実行すると削除したプロジェクトのウィンドウが閉じる
  - `naniyaru reload --refresh` で GitHub の最新状態が再取得される
  - `task create` や `task stage <id> ready` 実行時に不要な「着手可能になりました」デスクトップ通知が飛ばない

### AC-13. プロジェクトの指定と自動解決

- 種別: 機能
- 出典: design.md R8
- 確認方法: ① 自動テスト
- Given プロジェクト `P1`（ID 1、リポジトリ `owner/repo-one`）・`P2`（ID 2、リポジトリ `owner/repo-two`）・名前が `"1"` のプロジェクト `P3`（ID 3）を含むデータディレクトリ、およびプロジェクト 1 件のみ・0 件の別データディレクトリがある
- When
  1. `project show 1`（名前 `"1"` と ID `1` の衝突）、`task list --project 1`、`project show 2`（ID 一致）、`project show 01`（先頭ゼロ）、存在しない `project show missing` を実行する
  2. 環境変数 `NANIYARU_PROJECT=P2` および存在しない `NANIYARU_PROJECT=missing` を設定して `--project` なしで `task list` / `task create` / `project show`（引数省略）を実行する
  3. 以下の各 git リポジトリを `cwd` にして `--project`・`NANIYARU_PROJECT` なしで `task list`・`task create`・引数省略の `project show` を実行する:
     - `origin` が `git@github.com:OWNER/repo-one.git`、`https://github.com/owner/repo-one.git`、`https://github.com/owner/repo-one`（`.git` なし）、`ssh://git@github.com/owner/repo-one.git` の各リポジトリ
     - アルファベット順で先の remote `aaa` が `owner/repo-two` を指し、かつ `origin` が `owner/repo-one` を指すリポジトリ（`origin` 優先の確認）
     - `origin` が無く他 remote（名前順）に `owner/repo-two` を持つリポジトリ
  4. プロジェクトが 1 件だけの DB で git 外のディレクトリおよび未登録 remote を持つ git リポジトリから `task list` を実行し、プロジェクトが 0 件の DB でも実行する
  5. プロジェクトが複数件ある DB で git 外のディレクトリから `--project`・`NANIYARU_PROJECT` なしで `task list` を実行する
- Then
  1. 位置引数・`--project` ともに `"1"` は名前完全一致の ID 3（名前 `"1"`）が優先され、`"2"` は ID 2 が選ばれ、先頭ゼロ `"01"` と存在しない値は終了コード `3`（`NOT_FOUND`）になる
  2. `NANIYARU_PROJECT=P2` が `cwd` より優先されて解決され、存在しない値の場合はフォールバックせず終了コード `3`（`NOT_FOUND`）になる
  3. すべての URL 形式で一致するプロジェクトが選ばれ、`aaa` と `origin` 共存時は `origin` 側の `P1` が優先され、`origin` 不在時は他 remote の名前順で `P2` が自動選択される
  4. 1 件だけの DB では git 外・remote 未一致のどちらも唯一のプロジェクトが自動選択され、0 件の DB では終了コード `2`（`PROJECT_REQUIRED`）になる
  5. 複数件ある DB では終了コード `2`（`PROJECT_REQUIRED`）を返し、`error.hint` にプロジェクト一覧の候補が含まれる

### AC-14. 出力形式（JSON / text）・終了コード・グローバルオプション配置・`status`・`--help`・`--version`

- 種別: 機能
- 出典: design.md R9
- 確認方法: ① 自動テスト
- Given テスト用データディレクトリがある
- When
  1. 既定（JSON）、`--format text`、`NANIYARU_FORMAT=text`、`NANIYARU_FORMAT=text` と `--format json` 併用（オプション優先）、および不正な `--format yaml` でコマンドを実行する
  2. グローバルオプション（`--data-dir`・`--format`・`--no-notify`）をサブコマンドの前と後のどちらの位置にも置いて実行する
  3. 未知のコマンド・未知のオプションを実行する
  4. `naniyaru status` を (a) DB 未作成時、(b) DB あり・プロジェクト自動解決成功時、(c) DB あり・プロジェクト未解決時、(d) 不正な `config.json` 配置時、(e) リロードサーバー起動中、のそれぞれで実行する
  5. DB 未作成のデータディレクトリを指定して `naniyaru --help`、`naniyaru -h`、`naniyaru task --help`、`naniyaru --version`、`naniyaru -v` を実行する
- Then
  1. JSON 時は成功で stdout に `{ ok: true, data }`（stderr 空）、失敗で stderr に `{ ok: false, error: { code, message } }`（stdout 空）。`text` 時は JSON ではなく、成功時は stdout に主要項目を出力し stderr は空、失敗時は stderr にエラー内容を出力し stdout は空になる。`--format` は環境変数より優先され、不正な形式は終了コード `2`（`INVALID_ARGUMENT`）になる
  2. グローバルオプションは前後どちらの位置でも同じく機能する
  3. 未知のコマンド・オプションは終了コード `2`（`INVALID_ARGUMENT`）を返す
  4. `status` は DB 未作成時に DB ファイルを新規作成せず `dbExists: false`・`detectedProject: null` を返し、正常解決時は `dataDir`・`dbPath`・`dbExists: true`・`configOk: true`・`configError: null`・`appRunning: false`・`detectedProject: { id, name }` を返す。プロジェクト未解決時も終了コード `0` で `detectedProject: null`、設定エラー時は `configOk: false` と `configError`、サーバー起動中は `appRunning: true` を返す
  5. `--help` / `-h` は終了コード `0` でヘルプ本文を、`--version` / `-v` は終了コード `0` で `package.json` のバージョンと一致する文字列を stdout に出力し、いずれも DB ファイルを新規作成しない

### AC-15. ビルド出力・`npm run cli`・`.app` 同梱ラッパー（システム Node 非依存）・README 追記

- 種別: 機能
- 出典: design.md R10, スコープ
- 確認方法: ② Claude がローカル環境で確認
- Given リポジトリでビルドおよびパッケージングを実行できる環境がある
- When
  1. `npm run build` を実行し、続けて `npm run cli -- --version` および `npm run cli -- --data-dir <temp> status` を実行する
  2. `npm run dist` を実行する
  3. 生成された `.app` 内の `Contents/Resources/cli/naniyaru` へのシンボリックリンクを作成し、`PATH=/usr/bin:/bin`（システム `node` を除外した環境）で `<symlink> --data-dir <temp> project list`（DB アクセスを含むコマンド）を実行する
  4. `README.md` の内容を確認する
- Then
  - `out/cli/index.js` が生成され、`npm run cli -- --version` は終了コード `0` で `package.json` のバージョンと一致する文字列を、`npm run cli -- --data-dir <temp> status` は終了コード `0` で `{ ok: true, data: ... }` の JSON を返す
  - 生成された `.app` 内に `Contents/Resources/cli/naniyaru` が実行権限付きで存在する
  - システム `node` を除外した環境でのシンボリックリンク実行が終了コード `0` で `{ ok: true, data: { projects: [] } }` を返す
  - `README.md` に CLI のセットアップ手順と基本コマンドが記載されている

### AC-16. データディレクトリの分離と既定パス

- 種別: 非機能
- 出典: design.md N1
- 確認方法: ① 自動テスト
- Given 2 つの一時ディレクトリ `dirA`・`dirB` と一時 `HOME` ディレクトリがあり、`dirA` には不正な `config.json`、`dirB` にはリロードサーバー（`dirB/naniyaru.sock`）を起動しておく
- When
  1. `NANIYARU_DATA_DIR=dirA` のみで `project create` を実行した場合と、`NANIYARU_DATA_DIR=dirA` かつ `--data-dir dirB` を指定して `project create` を実行した場合を比較する
  2. `--data-dir`・`NANIYARU_DATA_DIR` 未指定かつ `HOME` を一時ディレクトリに差し替えた環境で `status` を実行する
- Then
  1. 前者は `dirA/config.json` のエラーにより `CONFIG_ERROR` で拒否され、後者は `--data-dir` 優先で `dirB/naniyaru.db` に作成され `dirB/naniyaru.sock` へ通知が届く（`notified: true`）。もう一方や既定のディレクトリにはファイルが作られない
  2. 未指定時の `status` は `dataDir` として `<HOME>/Library/Application Support/naniyaru` を返す

### AC-17. リロード用ソケットの権限・古いソケット掃除・異常系応答・後始末

- 種別: 非機能
- 出典: design.md N2
- 確認方法: ① 自動テスト
- Given 一時データディレクトリがあり、事前に接続不能な古い Unix ドメインソケットファイルが `<data-dir>/naniyaru.sock` に置かれている
- When `startReloadServer` で `<data-dir>/naniyaru.sock` を起動し、ファイル種別と権限を確認したうえで、不正 JSON の送信および `onReload` が例外を投げるケースを試し、最後に `close()` を呼ぶ
- Then
  - 古いソケットを掃除して起動でき、`<data-dir>/naniyaru.sock` が Unix ドメインソケット（`isSocket()` が真）かつ権限 `0600`（同一ユーザーのみ読み書き可）である
  - 不正 JSON 送信時・`onReload` 例外発生時にサーバーがクラッシュせず `{ ok: false, message: ... }` の JSON レスポンスを返す
  - `close()` 後にソケットファイルが削除される

### AC-18. メモ本文の不要な非露出

- 種別: 非機能
- 出典: design.md N3
- 確認方法: ① 自動テスト
- Given リロードサーバーが起動している状態で、特定の秘密文字列を含むメモを用意する
- When `task create --memo`（成功時、および 20,001 文字超過の失敗時）と `task memo`（成功時、および 20,001 文字超過の失敗時）を実行する
- Then
  - リロードサーバーに届く通知ペイロードにメモ本文が含まれない
  - 20,001 文字超過のエラー出力（stderr）にメモ本文が含まれない
  - データディレクトリ内にメモ本文を含むログファイルが生成されない

### AC-19. 外部コマンド実行時のシェル非経由

- 種別: 非機能
- 出典: design.md N4
- 確認方法: ① 自動テスト
- Given 受け取った `argv` と親プロセス PID（`PPID`）をファイルへ記録するダミーの `git`・`gh` バイナリを `PATH` 先頭に配置した環境がある（`git` 側にはシェルメタ文字 `;` / `$` を含む remote 名を返すケースを用意する）
- When
  1. メタ文字を含む remote 名を返すダミー `git` 環境で `task list`（`git remote` による自動解決）を実行する
  2. ダミー `gh` 環境で `project create Alpha --repo owner/repo` を実行し、またシェルメタ文字を含む `--repo` 入力も試す
- Then
  - `git` 側ではダミー `git` の親 PID がテストプロセス自身（シェルプロセスではない）であり、シェル展開による意図しないコマンド実行（ファイル生成等）が起きず、remote 名を引数に渡す場合は生文字列のまま 1 つの引数要素として渡される
  - `gh` 側ではダミー `gh` の親 PID がテストプロセス自身（シェルプロセスではない）であり、対象リポジトリ文字列（`owner/repo`）が 1 つの独立した引数要素として渡され、メタ文字を含む `--repo` 入力はバリデーションで拒否されて `gh` が実行されない
