# プロジェクト — 実装詳細

仕様は `docs/projects/design.md`。ここには実現方法と現在地だけを書く。ローカルタスクの実装（`docs/local-tasks/impl.md`）はプロジェクト内でそのまま使い、ここではプロジェクト化で変わる部分だけを書く。

## 構成

| ファイル | 変更内容 |
| --- | --- |
| `src/main/db.ts` | `projects` / `project_repos` / `archived_projects` / `archived_tasks` / `app_state` テーブルと `tasks.project_id` を追加（スキーマ移行は `PRAGMA user_version`）。`ProjectStore`（削除＝アーカイブを含む）と `AppStateStore` を追加。`TaskStore` の全メソッドに `projectId` を足し（ステップ 3。呼び出し側の `index.ts` と同時）、SQL を `project_id = ?` で絞る |
| `src/main/config.ts` | `validateConfig` の `repos` を任意にする（省略・`repos: []` とも空配列として通す）。config.json が無いときの既定値は `loadConfig` 側の分岐で返す（design.md U22）。作業中ラベル・`autoUpdate` の既定値の定数（`DEFAULT_IN_PROGRESS_LABEL = 'in progress'` / `DEFAULT_AUTO_UPDATE = true`）を新しく足す（`validateConfig` の `autoUpdate` の既定値も `DEFAULT_AUTO_UPDATE` を使う。作業中ラベルは `validateConfig` では必須のまま）。他の項目は変えない。下記「スキーマ移行と config.repos の取り込み」 |
| `src/main/gh.ts` / `ghParse.ts` | リポジトリの存在確認 `gh repo view <repo> --json nameWithOwner` と、その出力の解釈 `parseRepoView` |
| `src/main/windows.ts`（新規） | ウィンドウ管理の `WindowManager` クラス（projectId ↔ BrowserWindow、作成画面ウィンドウ、送り元の特定、表示中の集合の再計算、Dock の表示切り替え、保留中のジャンプ先）。`index.ts` から `createWindow` / `showWindow` を移す。`openProjectIds` の保存などはコールバックで `index.ts` に返す |
| `src/main/appMenu.ts`（新規） | アプリメニューの組み立て |
| `README.md` / `config.example.json` | 事実に合わせて更新（design.md U30。下記「README と config.example.json」） |
| `src/main/index.ts` | 状態をプロジェクトごとの `ProjectRuntime` に分ける。取得・ボード組み立て・通知・トレイをプロジェクト単位にし、プロジェクトの IPC（削除の確認ダイアログを含む）を追加。権限チェックを `fromMainWindow` から送り元のプロジェクト特定に置き換える。起動時のウィンドウを `pickStartupWindows` に統一する（自動更新後の再起動・設定エラー時も） |
| `src/main/fetcher.ts` | `FetchResult` に `issueRepos: string[]`（Issue 一覧の取得と解釈に成功したリポジトリ）を足す（`fatal` の回は空配列）。`fetchAll(repos, tasks)` はプロジェクトごとに呼ぶ。通知抑止の解除条件に使う |
| `src/shared/project.ts`（新規） | プロジェクトの純粋関数（下記「純粋関数の一覧」） |
| `src/shared/parse.ts` | `parseRepoInput(text)` を追加 |
| `src/shared/types.ts` | `WindowContext`、`ProjectView`、`ProjectOpResult`、`ProjectDeleteResult`（`ProjectOpResult` に `{ ok: false, cancelled: true }` を足したもの）を追加（ステップ 3）。`BlockerPlace` に `'offBoard'` を追加（ステップ 5。分岐を持つ `CardView.tsx` と同時。`stage.ts` は分岐が無く変更不要） |
| `src/shared/task.ts` | `validateLinkInput` の拒否理由の文言だけを「このプロジェクトのリポジトリにありません」に変える（引数は同じ `repos`） |
| `src/shared/ipc.ts` / `src/preload/index.ts` | ウィンドウ文脈・プロジェクト操作・設定パネルを開く要求の API |
| `src/renderer/src/main.tsx` / `Root.tsx`（新規） / `CreateProject.tsx`（新規） / `ProjectSettings.tsx`（新規） / `App.tsx` / `CardView.tsx` / `styles.css` | ウィンドウ文脈で作成画面とボードを出し分ける。設定パネル、ボード外ブロッカーの警告 |
| `src/shared/projectForm.ts` / `projectForm.test.ts`（新規）、`src/renderer/src/ReasonLines.tsx`（新規） | 作成画面・設定パネルの入力整形（空行除去・理由の行分割）と、理由の行表示（ステップ 4） |
| `src/shared/project.test.ts` / `src/shared/parseRepoInput.test.ts` / `src/main/config.test.ts` / `src/main/ghParseRepo.test.ts`（すべて新規） | 新しい関数のテスト（下記「テスト」） |

## 技術的判断

### データモデル（SQLite）

```
projects(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,          -- trim 済み 1〜50 文字
  created_at TEXT NOT NULL
)
project_repos(
  project_id INTEGER NOT NULL,
  repo TEXT NOT NULL COLLATE NOCASE UNIQUE,   -- 1 repo = 1 project
  added_at TEXT NOT NULL
)
archived_projects(
  id INTEGER PRIMARY KEY,             -- 元の projects.id をそのまま使う
  name TEXT NOT NULL,                 -- UNIQUE を付けない
  repos TEXT NOT NULL,                -- [{ repo, addedAt }] の JSON（追加順）
  created_at TEXT NOT NULL,
  archived_at TEXT NOT NULL
)
archived_tasks(
  id INTEGER PRIMARY KEY,             -- 元の tasks.id をそのまま使う
  project_id INTEGER NOT NULL,        -- archived_projects.id
  title, stage, last_computed_stage, memo, issue_repo, issue_number,
  pr_repo, pr_number, created_at, done_at  -- tasks と同じ列・同じ型
  archived_at TEXT NOT NULL
)
app_state(key TEXT PRIMARY KEY, value TEXT NOT NULL)
tasks に project_id INTEGER を追加（NULL 可）
```

- リポジトリの一意は `COLLATE NOCASE UNIQUE`。GitHub のリポジトリ名は大文字小文字を区別しないため、`Me/App` と `me/app` を別プロジェクトに入れられないようにする。保存する表記は gh が返す `nameWithOwner`（追加時の確認で得る）。config.json から取り込む分は gh を呼ばないので config の表記のまま
- プロジェクト名の一意は `UNIQUE`（大文字小文字を区別する。design.md「同じ名前」をそのまま読む）。拒否理由は、`projects:create` / `rename` / `addRepo` のトランザクションの中で、挿入・更新の前に名前・リポジトリを SELECT で確かめて作る（「同じ名前のプロジェクトがあります」「<repo> はプロジェクト『<名前>』に入っています」。better-sqlite3 は同期なので、確認と挿入の間に別の操作は入らない）。一意制約は保険として残し、違反を捕まえたら一般的な文言（「同じ名前またはリポジトリが既にあります」）にする
- 上記のとおりプロジェクト名の一意は大文字小文字を区別する（design.md U24）
- `project_repos` の表示順は `rowid`（追加順）
- 外部キーは張らず、プロジェクトの削除（アーカイブへの移動）は `ProjectStore` のトランザクションで明示的に行う（`ALTER TABLE ... ADD COLUMN` では既存テーブルに `REFERENCES` 付きの NOT NULL 列を足せず、外部キー強制の有無にも依存しないため）
- `tasks.project_id` は NULL 可。アプリ側で必ず入れる。既存の部分ユニークインデックス（1 Issue / 1 PR に未完了タスク 1 件）は全体のまま。1 repo = 1 project なのでプロジェクト内に限定する必要がない
- アーカイブは `projects` / `tasks` に削除フラグを足すのではなく別テーブルにする。`projects.name` と `project_repos.repo` の UNIQUE、`tasks` の部分ユニークインデックスにアーカイブ分が一切かからず、名前とリポジトリが削除した時点で解放される。既存のクエリに「アーカイブ済みを除く」条件を足して回る必要もない
- `archived_*` には UNIQUE も部分ユニークインデックスも付けない（同じ名前・リポジトリのプロジェクトを作って消すのを繰り返せるように）。id は元の id を引き継ぐ。`projects` / `tasks` は `AUTOINCREMENT` なので id は再利用されず、主キーが衝突しない
- アーカイブ済みプロジェクトのリポジトリは別テーブルにせず JSON 列で持つ。読む画面が無く（design.md「閲覧・復元の画面は作らない」）、残すことだけが目的なので、テーブルを増やさない
- `issue_notes` はアーカイブしない（repo + 番号のキーで、プロジェクトに属さないため。リポジトリを別のプロジェクトに入れ直すと、メモもそちらで見える）
- `app_state` のキー: `configReposImported`（config.repos を取り込み済み）、`lastOpenedProjectId`、`openProjectIds`（表示中のプロジェクト id の JSON 配列）

### スキーマ移行と config.repos の取り込み

- `openDatabase` で `CREATE TABLE IF NOT EXISTS` の後、`PRAGMA user_version` が 1 未満なら、`ALTER TABLE tasks ADD COLUMN project_id INTEGER`・新テーブル（`archived_*` を含む）作成・`user_version = 1` への更新を **1 つの `db.transaction` に包む**（途中で失敗しても `project_id` 列だけ足された半端な状態にならず、次回の起動でやり直せる。SQLite の DDL と `PRAGMA user_version` はトランザクション内で巻き戻る）。新規 DB と既存 DB を同じ経路で扱える（列の有無を `PRAGMA table_info` で調べるより単純）
- 取り込みは config.json の読み込みに成功した後に 1 回だけ。純粋関数 `planConfigImport({ projectCount, imported, configRepos })` が `'import' | 'markOnly' | 'skip'` を返す
  - `imported` なら `skip`。`projectCount > 0` なら `markOnly`（取り込み済みにするだけ）。0 件で `configRepos` が空なら **`skip`**（フラグを立てない。`repos` の無い config.json で起動した後に、config.json へ `repos` を足して再起動すれば取り込める。`markOnly` にすると、その後は永久に取り込まれない）。0 件で `configRepos` があれば `import`
  - `import`: 1 トランザクションで「default」プロジェクトと `project_repos` を作り、`configReposImported` を立てる。`configRepos` は、取り込む前に大文字小文字を区別せず重複を除く（純粋関数 `dedupeRepos(repos)`。先に出た表記を残す）。`project_repos.repo` が `NOCASE UNIQUE` なので、重複を残すと取り込みトランザクション全体が一意制約違反で失敗するため
- `validateConfig`（config.json がある場合の検証）: `repos` を任意にする。省略も `repos: []` も空配列として通す（要素があるときの `owner/name` 形式の検証は今までどおり）。ほかの項目の検証は変えない
- design.md U22: config.json が**無いとき**の既定値は `loadConfig` 側の分岐で返す。エラーにせず既定値（`labels.inProgress = "in progress"`、`pollIntervalSec = 60`、`shortcut = CommandOrControl+Shift+T`、`autoUpdate = true`、`repos = []`）の `ok: true` を返す。ファイルがあるのに JSON として読めない・値が不正なときは今までどおりエラー。`pollIntervalSec` / `shortcut` は既存の `DEFAULT_POLL_SEC` / `DEFAULT_SHORTCUT` を使い、作業中ラベルと `autoUpdate` の既定値は定数を新しく足して使う（`validateConfig` の `autoUpdate ?? true` はその定数に置き換える。作業中ラベルは `validateConfig` では今までどおり必須で、既定値を使うのは「config.json が無いとき」の分岐だけ）
- design.md「取り込んだ後は読まない」を守るため、件数だけでなくフラグで判定する。プロジェクトを全部消して 0 件に戻っても再び取り込まない
- config.json が無いときの `ConfigResult.path` は、置く予定の `<userData>/config.json` を入れる（型 `path: string` を変えずに済むため。そのパスにファイルは無い。main 側に `path` を参照する箇所は無く、修正は不要だった）
- `ProjectStore.create` は、作る前のプロジェクト件数が 0 なら同じトランザクションで `UPDATE tasks SET project_id = <新 id> WHERE project_id IS NULL` を行う。既存タスク（完了済みを含む）の所属はこれで「default」に入る。取り込みと画面からの最初の作成で同じ経路を通す。`project_id` が NULL のタスクは、移行前からある既存タスクだけ（移行後はアプリ側で必ず入れる）
- config.json の読み込みに失敗している間は、次の IPC を設定エラーのメッセージで拒否する: `projects:create` / `projects:rename` / `projects:addRepo` / `projects:removeRepo` / `projects:delete`。取り込み前にプロジェクトができると、以後 config.repos が取り込まれなくなるため（既存も設定エラー中はポーリングしない）。`projects:getSelf` と、タスク・ボードの IPC は拒否しない

### ウィンドウ管理（`windows.ts`）

- `Map<number, BrowserWindow>`（projectId → ウィンドウ）と、作成画面ウィンドウ 1 枚（`createWindow: BrowserWindow | null`）を持つ。作成画面を開く操作が重なったら既存の 1 枚を前面に出す
- 送り元の特定は `webContents.id` → `{ kind: 'board', projectId } | { kind: 'create' }` の Map で行う。renderer は自分の projectId を渡さない。プロジェクト・タスク・ボードの IPC はすべて「送り元のプロジェクト」に対して働く（別プロジェクトのタスク id を渡されても、`TaskStore` の SQL が `project_id` で絞るので触れない）
  - `requireBoardSender(event): number`（projectId を返す。Map に無い・作成画面なら `forbidden`）
  - `requireCreateSender(event)`（作成画面ウィンドウからだけ。プロジェクト作成に使う）
  - `link:open` など文脈によらない IPC は `requireKnownSender`（Map にある送り元なら可）
- ウィンドウ文脈の型は `src/shared/types.ts` の `WindowContext` 1 か所で定義し、main の Map・`window:getContext`・`window:context` で同じ型を使う: `{ kind: 'board', projectId: number, name: string } | { kind: 'create', errors: RepoError[] }`（`errors` は design.md U21）。送り元判定の Map の値（`{ kind: 'board', projectId } | { kind: 'create' }`）は main の内部だけで使う別の型で、`WindowContext` とは混ぜない（name・errors は Map に持たず、送るときに作る）
- renderer は URL クエリではなく `window:getContext` で自分の文脈（上記 `WindowContext`）を取り、`window:context` イベントで変化を受ける。作成画面のウィンドウがプロジェクト作成に成功したら、同じウィンドウを新しいプロジェクトに付け替えて（Map を更新し、タイトルを変え、`window:context` を送る）ボードを出す。リロードしない
- 付け替えたウィンドウの `close` ハンドラは、登録時に決めた種別を持たず、次の順で決める: ① `quitting` 中は文脈によらず閉じる（`preventDefault` しない。終了を妨げないため）。② そうでなければ**閉じる時点で** `webContents.id` から文脈（Map）を引き、`board` なら `preventDefault` して hide、`create`（または Map に無い）なら destroy。作成画面として登録したハンドラが付け替え後も destroy し続けて、ボードのウィンドウが消える（`openProjectIds` からも落ちる）のを防ぐ
- 改名したら、メニュー（アプリメニュー・トレイ）の組み直しに加えて、そのウィンドウの `setTitle` と `window:context`（新しい名前）の再送も行う（ウィンドウのタイトルと renderer の見出しを新しい名前に揃える）
- ウィンドウのタイトルはプロジェクト名、作成画面は「新しいプロジェクト」。`page-title-updated` を `preventDefault` して HTML の `<title>` で上書きされないようにする
- 閉じる: プロジェクトのウィンドウは今までどおり hide（編集中のメモなど renderer の状態を残すため）。作成画面のウィンドウは destroy（入力を残さない）。プロジェクトを削除したらそのウィンドウを destroy する。ただし `projects:delete` の IPC ハンドラの中では destroy しない（応答を返す前に送り元の webContents が消え、`invoke` の応答が失われる）。応答を返した後に `setImmediate` で destroy する
- 「表示中」の定義は 1 か所（`isWindowShown(win)`）にまとめる: `!win.isDestroyed() && (win.isVisible() || win.isMinimized())`。最小化したウィンドウは `isVisible()` が偽になるが、ユーザーにとっては開いたままなので表示中に数える（数えないと、最小化しただけで Dock が消え、自動更新が入る）。`show` / `hide` / `minimize` / `restore` / `closed` のたびに再計算し、次の 3 つは同じ再計算結果から導く
  - Dock の表示・非表示: 判定する集合に作成画面のウィンドウを含める（作成画面だけ開いている間も Dock に出す）
  - `openProjectIds`: プロジェクトのウィンドウだけ。作成画面は含めない（再起動時に作成画面を復元しない。0 件なら `pickStartupWindows` が開く）
  - 自動更新の `onWindowHidden` / `isWindowVisible`: Dock と同じ集合（作成画面を含む）
- `show` / `hide` / `minimize` / `restore` / `closed` のたびに、表示中のプロジェクト id を `openProjectIds` に保存する。終了処理中（`quitting`）は再計算そのものを行わない（`openProjectIds` の保存・`dock.hide()`・`onWindowHidden` のどれも）。終了でウィンドウが閉じて表示中の集合が入れ替わり、空の状態が保存されたり Dock・自動更新が切り替わったりするのを防ぐため。終了時だけ保存する方式より、強制終了でも直前の状態が残る
- `lastOpenedProjectId` の保存: `focus` ハンドラはイベント時点で `webContents.id` から Map の文脈を引き、`board` のときだけ保存する（付け替え前に登録したハンドラが、作成画面のまま・古い projectId で保存しないため）。作成画面からボードに付け替えた時点でも、新しい projectId で保存する（付け替え直後は `focus` が起きないことがあるため）
- 起動時に開くもの（純粋関数 `pickStartupWindows({ projectIds, openProjectIds, lastOpenedProjectId })`）: プロジェクト 0 件 → 作成画面。`openProjectIds` のうち存在するもの → それら。空なら `lastOpenedProjectId`（削除（アーカイブ）されて無ければ id 最小＝いちばん古いプロジェクト）を 1 枚。プロジェクトを削除したときに `lastOpenedProjectId` は書き換えず、使うときにこの規則で解決する
- 起動の経路はすべて `pickStartupWindows` を通す。今の `UPDATED_ARG`（`--naniyaru-updated=`）による「ウィンドウを出さず通知だけ」の分岐はやめ、ウィンドウを開いたうえで更新完了の通知も今までどおり出す（通知のクリックは最後に開いたウィンドウを出す。開いた直後でも害がないので文言も変えない）。`UPDATED_ARG` は通知を出すかどうかと、開き方（下記）の判定に使う。design.md U19: `UPDATED_ARG` ありの起動では `showInactive()` で開き、`focus()` / `app.focus()` を呼ばない（背面に開く）。更新は表示中のウィンドウが 0 枚のときに入るので `openProjectIds` は空になっており、結果として最後に開いたプロジェクトが 1 枚開く（design.md U15）
- config.json の読み込みに失敗した経路も、今の `showWindow()` の代わりに `pickStartupWindows` で開く（DB のプロジェクトは設定エラーと無関係に読めるため）。エラーは `globalError` として全ウィンドウに出る
- 起動順序: DB を開く → `loadConfig` → 成功なら `config.repos` の取り込み → ショートカット登録 → `pickStartupWindows` → 取得開始。設定エラーなら取り込みをせず `pickStartupWindows`（ショートカットは今までどおり設定エラー時は登録しない）
- メニューバーの左クリック・グローバルショートカット・`second-instance` / `activate`: `lastOpenedProjectId` のウィンドウ（同じ規則で解決。0 件なら作成画面）。左クリックのトグルは、表示中かつ前面なら `close()`（ボードは hide、作成画面は破棄。閉じるボタンと同じ）
- 自動更新: `isWindowVisible` は「どれかのウィンドウが表示中」、`onWindowHidden` は表示中が 0 枚になったときだけ呼ぶ（どちらも上の `isWindowShown` の集合）

### Dock とアプリメニュー

- `LSUIElement: true` はそのまま（起動直後に Dock に出さないため）。ウィンドウを出す処理は 1 つのヘルパー（`windows.ts` の `WindowManager.present(win, { background })`）にまとめ、起動・トレイ・ショートカット・通知クリック・メニューの項目はすべてこれを通す。ヘルパーは、表示中（`isWindowShown`）のウィンドウが 0 枚なら `await app.dock.show()` してから、`background` なら `showInactive()`、そうでなければ `show()`（+ `focus()`）する。起動時の `app.dock.hide()` は消す。`dock.show()` を待たずに `show` すると、アプリが通常アプリに切り替わる前にウィンドウが出て他アプリの後ろに回ることがあるため、背面経路（U19 の `showInactive()`）でも待つのを既定とする
- Dock を隠す（`app.dock.hide()`）のと `openProjectIds` の保存は、ヘルパーではなく `show` / `hide` / `minimize` / `restore` / `closed` のイベントごとの再計算（上記「表示中」）で扱う（表示中が 1 → 0 になったら `dock.hide()`）
- 自動更新後の再起動（`UPDATED_ARG` あり）は `open -g` で背面起動され、`background` で開く。実機で確認する項目: この経路（`dock.show()` を待ってから `showInactive()`）で、アプリが前面になって作業中のアプリのフォーカスを奪わないか（奪うなら、背面起動の意味が無くなるので、`dock.show()` の呼び方か順序を見直す）
- `Menu.setApplicationMenu` で設定する（Dock 表示中＝通常アプリのときだけ画面上部に出る）。プロジェクトの作成・改名・削除のたびに組み直す
  - naniyaru: `role: 'about'`、「プロジェクト設定…」（⌘,。前面のプロジェクトのウィンドウに `ui:openSettings` を送る。前面が作成画面・無しなら何もしない）、「新しいプロジェクト…」（⌘N）、`role: 'quit'`
  - 編集: `role: 'editMenu'`
  - 表示: 「今すぐ更新」（⌘R。前面のプロジェクトだけ。既定メニューの再読み込み ⌘R はこのメニューで置き換わる）、区切り線、フルスクリーンの項目（下記）
  - フルスクリーンの項目（design.md のアプリメニュー節、動作確認での指摘）: macOS（AppKit）が自動で差し込む「フルスクリーンにする」は、`app` の ready より前に `systemPreferences.setUserDefault('NSFullScreenMenuItemEverywhere', 'boolean', false)` で止め、代わりに自前の `role: 'togglefullscreen'` の項目を置く（動作とショートカット ⌃⌘F は role に任せ、`label` だけを上書きする）。文言は純粋関数 `fullScreenMenuLabel(isFullScreen: boolean): string`（`src/shared/menuLabel.ts`、テストは `menuLabel.test.ts`）で、偽なら「フルスクリーンにする」、真なら「フルスクリーンを解除」。`buildAppMenu` の deps に `frontIsFullScreen: boolean` を足し、`rebuildAppMenu()` が `BrowserWindow.getFocusedWindow()?.isFullScreen() ?? false` を渡す。macOS では作った後のメニュー項目の `label` を変えても反映されないので、状態が変わるたびにアプリメニューを組み直す: `browser-window-focus` / `browser-window-blur` のリスナーを `updateFrontProjectMenuItems` から `rebuildAppMenu` に替え（`rebuildAppMenu` の最後で `updateFrontProjectMenuItems` を呼ぶので U27 の灰色表示も保たれる）、`app` の `browser-window-created` で各ウィンドウの `enter-full-screen` / `leave-full-screen` に `rebuildAppMenu` を付ける。これらのイベントからの組み直しは、終了処理中（`quitting`）は行わない（`will-quit` で DB を閉じた後に `listProjects()` を呼ばないため。`rebuildAppMenuUnlessQuitting()` を通す）。組み直しのたびに `listProjects()`（DB の読み取り）が走るが、件数が少なく頻度もフォーカスの切り替え程度なので許容する。実機で確かめる項目: AppKit の自動の項目が消えて重複しないこと、文言が切り替わること
  - ウィンドウ: `role: 'minimize'`（⌘M）、`role: 'close'`（⌘W）、区切り線、プロジェクト一覧（選ぶとそのウィンドウを開く / 前面に出す）。`role: 'windowMenu'` は使わない（プロジェクト一覧を同じメニューに足せないため、標準項目を個別の role で並べる）。⌘W はウィンドウの `close` を発火するので、プロジェクトのウィンドウは既存の close ハンドラで hide、作成画面は destroy になり、閉じるボタンと同じ挙動になる
- 前面のウィンドウは `BrowserWindow.getFocusedWindow()` から `webContents.id` で引く
- 作成画面が前面のときの 2 項目（design.md U27）: 「プロジェクト設定…」と「今すぐ更新」に `id`（`appMenu.ts` で定数として export する）を付け、`index.ts` の `updateFrontProjectMenuItems()` が `Menu.getApplicationMenu()?.getMenuItemById(id)` の `enabled` を「前面がプロジェクトのウィンドウか」（`windows.focusedContext()?.kind === 'board'`）に合わせる。呼ぶのは `rebuildAppMenu()` の最後（`setApplicationMenu` の直後。どこから組み直しても漏れないように、呼び出し側ではなく関数の中で呼ぶ。作成→ボードの付け替えも `rebuildMenus()` を通るのでここで反映される）と、`app` の `browser-window-focus` / `browser-window-blur`。前面が無いとき（他アプリへ切り替えた後）も押せない表示になるが、そのときアプリメニューは見えないので問題ない。メニューを組み直さずに `enabled` だけ変えるのは、フォーカスのたびにメニュー全体を作り直さないため。押されたときの `click` 内の `kind === 'board'` の確認は残す（念のため）。テストは書かない（メニューは動作確認で見る方針）

### メニューバー（トレイ）

- 右クリックメニュー: プロジェクト一覧、「新しいプロジェクト…」、「今すぐ更新」（全プロジェクト）、バージョン・更新、終了。今の「ウィンドウを開く」はプロジェクト一覧で置き換える
- 「着手 N」は全プロジェクトのスナップショットの `ready` の合計（`sumReady`）
- 「着手 !」は純粋関数 `shouldShowProjectsTrayAlert(projects: { errorCount, cards }[], globalErrorCount: number)` で判定する。`globalErrorCount` は全体のエラー件数（`globalError`（0 または 1）+ `persistentErrors` の件数）。プロジェクトが 0 件のときは（design.md U20）`globalErrorCount > 0` なら真、0 なら偽。1 件以上あるときは `globalErrorCount` を見ず、次の規則だけで判定する。0 件のときは GitHub に問い合わせないので、gh 未ログインは検出できない（実際に対象になるのは config.json の読み込みエラーとショートカットの登録失敗）。1 件以上のとき、どれかのプロジェクトで既存の `shouldShowTrayAlert(errorCount, cards)`（エラーがあり、GitHub 由来のカードが 0 枚）が真、またはどれかのプロジェクトで `countOffBoardBlockerCards(cards) > 0` なら真。`errorCount` はそのプロジェクトのウィンドウに出すエラー欄の件数（`persistentErrors` / `globalError` を含む。今の判定に渡している値と同じ考え）。`shouldShowTrayAlert` は既存のまま再利用し、変えない
- design.md U23: プロジェクトごとの `errorCount` には `persistentErrors` を含めたままにする。このため、リポジトリ 0 件・open Issue 0 件のプロジェクトがあると、ショートカット登録失敗だけで「!」が出続ける。既知の制約として受け入れ、GitHub Issue #3 の範囲とする
- ボード外ブロッカーを件数で別に見るのは、エラー欄の件数（`buildProjectErrors`）だけだと GitHub のカードがあるプロジェクトでは `shouldShowTrayAlert` が偽になり、design.md U14 の「ボード外のブロッカーがあれば出す」を満たせないため
- トレイメニューもプロジェクトの作成・改名・削除で組み直す

### 取得と状態のプロジェクト分割（`index.ts`）

- 今のモジュール変数のうちプロジェクトに属するものを `ProjectRuntime` にまとめ、`Map<number, ProjectRuntime>` で持つ: `lastFetch`、`prevReadyKeys`、`snapshot`、`refreshing`、`refreshQueued`、`suppressRepos`（下記）。プロジェクトの作成・削除で足し引きする
- 全体に 1 つだけ持つもの: `globalError`（gh の致命的エラー・設定エラー。今の `statusError`）、`persistentErrors`、`config`
- 各プロジェクトのエラー欄 = `persistentErrors` + `globalError` があればそれだけ、無ければそのプロジェクトのエラー（今の `buildBoardErrors` の結果 + ボード外ブロッカー件数）
- `refreshProject(id)`: 今の `refresh` / `doRefresh` をプロジェクト単位にしたもの。`fetchAll(project.repos, taskStore.list(id))`。合流・1 回の予約もプロジェクトごと
- `refreshAll()`: プロジェクトを id 順に 1 つずつ `refreshProject` する（gh の同時実行数をプロジェクト数に比例させないため）。ポーリングとメニューバーの「今すぐ更新」はこれ。全体の合流用に 1 つ Promise を持つ。ウィンドウの「今すぐ更新」とアプリメニューの ⌘R は `refreshProject`
- 致命的エラー: どれかのプロジェクトの結果が `fatal` なら `globalError` に入れ、その回の残りのプロジェクトは取得しない（同じエラーになるため）、全プロジェクトのボードを致命的エラーの回として組み直して送る。リポジトリが 1 件以上あるプロジェクトの取得が `fatal` なしで終わったら `globalError` を消し、全プロジェクトを組み直す。リポジトリ 0 件のプロジェクトは gh を呼ばないので、消す根拠にしない
- 組み立て時は `lastFetch` の `issues` / `prs` を今のリポジトリ一覧で絞る。リポジトリを外した直後、次の取得を待たずにボードから消すため（別プロジェクトに入れ直したときに 2 つのボードに出ることもなくなる）
- プロジェクト作成・リポジトリ追加・削除のあとは `refreshProject(id)` を呼ぶ（取得中なら予約）
- アーカイブ（プロジェクト削除）と取得の競合: `refreshProject` / `refreshAll` は `await fetchAll` の後に、その id の `ProjectRuntime` が無ければ（削除済み）結果を捨てて何もせず（`lastFetch` / `snapshot` / 通知 / `globalError` の更新をしない）、その id の予約（`refreshQueued`）も消す。`openProjectWindow(projectId)` は存在しない id なら何もしない（削除前に出した通知を後でクリックした場合）
- 通知: `notifyNewlyReady(projectId, cards)` を `refreshProject` の中でプロジェクトごとに呼び、プロジェクトごとに 1 件（今の「<先頭> ほか N 件」の形）出す。`refreshAll` で複数のプロジェクトが同時に着手可能になれば複数件になる（design.md U18-2）。クリックで `openProjectWindow(projectId)` してカードへジャンプする。新しく作ったウィンドウは renderer の読み込み前に `board:focus` を送ると取りこぼすので、main がウィンドウごとに「保留中のジャンプ先」を持ち、renderer は最初のボードを受け取った後に `window:takePendingFocus` で取りに来る。既存ウィンドウには今までどおり `board:focus` を送る
- 通知の抑止: `prevReadyKeys` はプロジェクトごと（作成直後・起動直後は null で、初回は通知しない）。リポジトリを追加したら（`projects:addRepo`、およびプロジェクト作成時に入れたリポジトリ。作成直後の `ProjectRuntime` の `suppressRepos` に入れる）、そのリポジトリを `suppressRepos` に入れ、次に取得に成功した回は、`newlyReady` に渡す**通知候補**からそのリポジトリのカードを除く（純粋関数 `excludeSuppressedRepos`。通知候補にだけかける）。`prevReadyKeys` は抑止したものを含む**全カード**の ready から作る（抑止したカードの ready も記録するので、次の回に「新しく ready になった」として通知されない）。追加したリポジトリの「着手可能」が全部通知されるのを防ぐ（「初回は通知しない」と同じ考え）。`suppressRepos` から外すのは、**その回の `fetchAll` に渡したリポジトリのうち、`FetchResult.issueRepos`（Issue 一覧の取得と解釈に成功したもの）に入っているもの**だけ。取得中に追加されたリポジトリ（その回の `fetchAll` に渡していない）や、その回に Issue 一覧の取得に失敗したリポジトリは残し、次の成功した回まで抑止を続ける（起動直後の取得は `prevReadyKeys` が null で初回は通知しないので、今の挙動のまま範囲外）。回の開始時に「渡すリポジトリ一覧」を控えておき、完了時にそれと照合する（追加・失敗した回で抑止が消え、次の回で全件が通知されるのを防ぐ）

### 紐付け検証・削除の拒否判定

- `linkTask` の `validateLinkInput(text, kind, config.repos)` を、送り元プロジェクトのリポジトリ一覧に変える。文言は「<repo> はこのプロジェクトのリポジトリにありません」
- リポジトリを外す: `ProjectStore.removeRepo(projectId, repo)` がトランザクション内で `done_at IS NULL AND (issue_repo = ? OR pr_repo = ?)`（`COLLATE NOCASE`）の件数を数え、1 件以上なら行を消さずに拒否する。件数はプロジェクトで絞らず全体で数える。理由: 1 repo = 1 project でも、取り込み前や config.repos を変えて別のプロジェクトのタスクに紐づいたままの古いタスクが残りうる。それを数えずに外すと、リポジトリを別のプロジェクトに入れ直した瞬間に、そのタスクが「どのプロジェクトのリポジトリでもない紐付け」になって状態を取得できなくなるため、外せなくなる側に倒す。全体で数えるので、別のプロジェクトのタスクを含む場合がある。文言は純粋関数 `repoRemovalBlockedReason(count)`（「このリポジトリの Issue / PR を紐づけた未完了タスクが N 件あります（ほかのプロジェクトのタスクを含む場合があります）。紐付けを外すか、タスクを完了にしてください」）
- 判定を DB の外で先に行わず、トランザクション内で数えてから消す（数えた後に別ウィンドウから紐付けが入る隙を作らない。better-sqlite3 は同期なので 1 トランザクションで閉じる）

### プロジェクトの削除（アーカイブ）

- `projects:delete()` の main 側の流れ:
  1. `ProjectStore.countTasks(projectId)` で未完了・完了済みの件数を取る。未完了が 1 件以上なら確認ダイアログを出さずに拒否する（`projectDeleteBlockedReason(count)`）
  2. 送り元のウィンドウに `dialog.showMessageBox(win, …)`（シート）で確認を出す。文言は純粋関数 `projectDeleteConfirmText(name, doneCount)` が `{ message, detail }` を返す（プロジェクト名と完了済みタスクの件数）。ボタンは「削除」「キャンセル」で、既定と Esc はキャンセル
  3. キャンセルなら `{ ok: false, cancelled: true }` を返し、renderer は何も出さない
  4. 削除なら `ProjectStore.archive(projectId)` を呼ぶ
- `ProjectStore.archive(projectId)` は 1 トランザクションで: 未完了タスクを数え直し、1 件以上なら何もせず拒否（ダイアログ表示中に状況が変わった場合の保険）→ `archived_projects` に名前・`created_at`・`project_repos` の内容（JSON）・`archived_at` を入れる → `INSERT INTO archived_tasks (<列を明示>) SELECT <列を明示>, ? FROM tasks WHERE project_id = ? AND done_at IS NOT NULL` → 移した `tasks`・`project_repos`・`projects` の行を消す。列は `SELECT *` にせず明示する（`ALTER TABLE ... ADD COLUMN` で足した `project_id` が `tasks` の末尾に来るなど、2 テーブルの列の並びが一致しないため）。`tasks` に列を足すときは `archived_tasks` とこの SQL にも足す。issue / pr の紐付け・メモ・`stage`・`done_at` などタスクの列はすべてそのまま移す
- 成功したらウィンドウを destroy、`ProjectRuntime` を捨て、`openProjectIds` から除き、メニューを組み直す
- design.md U25: 最後の 1 件を削除しても、ウィンドウを閉じるだけにする（作成画面は自動では出さない）。次に開く操作（左クリック・ショートカット・`activate` など）では 0 件なので作成画面が出る
- 確認ダイアログを main で出す理由: 件数を数える・確認する・移すを 1 つの IPC の中で続けて行えるので、renderer に件数取得の IPC を足さずに済み、表示した件数と移す件数の間に別の操作が挟まりにくい（シートはそのウィンドウの操作を止める）。見た目も macOS 標準の確認になる。renderer 側で出すと、件数取得と削除の 2 往復になり、その間の変化を削除側で改めて扱う必要がある

### リポジトリの入力と存在確認

- `parseRepoInput(text): string | null`（`parse.ts`）: trim → `https://github.com/` で始まれば続く先頭 2 セグメントを取り、`?` / `#` 以降・末尾の `/`・`.git` を除く。そうでなければ `owner/name` として末尾の `/` と `.git` だけ除く。最後に `REPO_NAME_RE` で検証する
- 存在確認は `runGh(['repo', 'view', repo, '--json', 'nameWithOwner'], { ghRepo: repo })`。`parseRepoView` で `nameWithOwner` を取り出し、それを保存する。失敗は種別で文言を分ける: 未インストール・未認証は gh のメッセージ、ネットワークは「確認できませんでした（ネットワーク）」、それ以外は「<repo> が見つかりません（gh で見えません）」。分類は `repoCheckFailureReason`。ネットワーク扱いのうち `Could not resolve to a Repository` を含むものは「見つかりません」にする（`classify` は変えない）
- 追加の順序: 形式 → 他プロジェクト・同プロジェクトに入っていないか（DB を先に見て、無駄な gh 呼び出しを避ける）→ gh → 挿入（gh の `await` の間に他から入った場合は、トランザクション内の再確認で拒否理由を作る。一意制約は保険）
- 作成画面で複数リポジトリを入れたとき: 空の行は無視する。残りをすべて確認し、1 つでも失敗したら作成しない（どれが失敗したかを全部返す）。gh の確認が全部成功したら、得た `nameWithOwner` を `dedupeRepos` で大文字小文字を区別せず重複除去（先の表記を残す）してから、プロジェクトとリポジトリを 1 トランザクションで入れる（別の入力が gh で同じ `nameWithOwner` になっても一意制約違反にしない）

### ボード外のブロッカー

- `computeCards` は変えない。組み立て後に純粋関数 `markOffBoardBlockers(cards, projectRepos)` で、`openBlockers` のうち `place === 'external'` かつリポジトリがプロジェクトに無いものを `'offBoard'` に変える。リポジトリの比較は大文字小文字を区別しない（`project_repos` の `NOCASE` と揃える。区別すると、GitHub 上は同じリポジトリが `Me/App` と `me/app` の表記ゆれでボード外になる）。`buildBoard` の後にかけるので、Issue を統合したタスクカードにも効く
- リポジトリで判定する理由: `'external'` には「プロジェクトのリポジトリにあるが open 100 件の上限で一覧に入らなかった」Issue も入る。これは design.md の「ボードの外（そのプロジェクトのリポジトリ以外）」に当たらないので、`'external'` のままにし、バッジは「open」と出す（100 件超はリポジトリのエラーとして既に出ている）
- `place === 'unknown'`（状態不明）は対象外（design.md「open なブロッカーだけ」）
- カード: `'offBoard'` のブロッカーがあれば「⚠ ボード外のブロッカーがあります」（循環依存の警告と同じ `warn`）。ブロッカー行のバッジは「ボード外」。ステージは `computeCards` のまま（open なので待機）
- エラー欄: `countOffBoardBlockerCards(cards)` が 1 以上なら「ボード外のブロッカーがあるカードが N 件あります。」。既存の `buildBoardErrors` は変えず、それを包む `buildProjectErrors` で足す。致命的エラーの回は足さない（矛盾件数と同じ扱い）
- ブロッカーのリンクを押したときのトースト（`App.tsx`）の文言を「このプロジェクトのボードにありません」に変える

### IPC

- 追加: `window:getContext` / `window:context`（イベント） / `window:takePendingFocus` / `ui:openSettings`（イベント） / `projects:getSelf`（名前とリポジトリ一覧） / `projects:create(name, repoTexts[])`（作成画面から） / `projects:rename(name)` / `projects:addRepo(text)` / `projects:removeRepo(repo)` / `projects:delete()`
- design.md U21 の経路: `window:getContext` の create 版（`WindowContext` の `create`。型は上記のとおり 1 か所で定義）は `errors: RepoError[]` を持つ（`errors` は全体エラー = `globalError` + `persistentErrors` を表示用に変換したもの）。全体エラーが変わったら（`globalError` / `persistentErrors` の更新時）、作成画面ウィンドウがあれば `window:context` を再送する（送り元判定は作成画面用の `requireCreateSender` と同じ Map から作成画面の `webContents` を引く）
- プロジェクト操作は引数に projectId を取らず、送り元のプロジェクトに対して行う。結果は `{ ok: true } | { ok: false, reason }`（`LinkResult` と同じ形）で返し、renderer がパネル内に出す。`projects:delete` だけはキャンセルを表す `{ ok: false, cancelled: true }` も返す
- 引数の検証: 名前は `parseProjectName`（trim 後 1〜50 文字）、リポジトリ入力は 500 文字以下の文字列、`repoTexts` は配列で 50 件以下
- 既存の board / notes / tasks の IPC は `fromMainWindow` を `requireBoardSender` に置き換え、得た projectId を `TaskStore` と `ProjectRuntime` に渡す

### UI（renderer）

- `Root.tsx` が `window:getContext` の結果で `CreateProject` か `App`（ボード）を出す。`window:context` で切り替える
- `CreateProject`: 名前の入力と、リポジトリの入力欄の並び（「＋」で行を足す、行ごとに削除）。作成ボタンで `projects:create`。拒否理由はフォームの下に出す。design.md U21: 上部に全体のエラー（config.json の読み込みエラー・ショートカットの登録失敗。`globalError` と `persistentErrors`）も出す。経路は上記 IPC 節（`window:getContext` の `errors` と `window:context` の再送）。ボードのエラー欄と同じ見た目（同じクラス）で出す
- `App` の上部バー: 見出しをプロジェクト名にし、「プロジェクト設定」ボタンを足す。`ProjectSettings` はボード上部に開くパネルで、名前の変更、リポジトリの一覧（各行に「外す」）と追加の入力欄、プロジェクトの削除。`ui:openSettings` でも開く

### README と config.example.json（design.md U30）

- README で事実と食い違う箇所だけを直し、プロジェクトの使い方を足す。ほかの節（ステージ・リリース手順など）は変えない
  - 「セットアップ」: config.json は任意になった。無いときの既定値（`config.example.json` と同じ値。`repos` は空）で動くこと、ファイルがあって読めない・値が不正なときはエラーになること。`repos` は DB にプロジェクトが 1 件も無いときに 1 回だけ「default」プロジェクトとして取り込み、以後は読まない（リポジトリはアプリ内で管理する）こと。`labels` / `pollIntervalSec` / `shortcut` / `autoUpdate` は全プロジェクト共通。`config.example.json` をコピーするなら `repos` を自分のリポジトリに書き換えるか消してから起動すること（`owner/name` のまま起動すると gh の確認なしに取り込まれ、プロジェクト設定で外す必要がある）。config.json 自体が要らなければコピーしなくてよいこと
  - 冒頭の「ローカルメモは better-sqlite3（…）」: メモだけでなくタスク・プロジェクトも入っているので「ローカルデータ（メモ・タスク・プロジェクト）」に直す
  - 新しい節「プロジェクト」: 1 ウィンドウ = 1 プロジェクト、作成（メニューバーの右クリック「新しいプロジェクト…」、アプリメニューの ⌘N、0 件のときは作成画面）、リポジトリの入力形式（`owner/name` と URL）、「プロジェクト設定」での名前変更・リポジトリの追加と外す・削除（未完了タスクがあると外せない・削除できない。削除はアーカイブで、名前とリポジトリは再利用できる）、1 つのリポジトリは 1 つのプロジェクトにだけ入れられる、タスクに紐づけられるのはそのプロジェクトのリポジトリの Issue / PR だけ、メニューバーの「着手 N」は全プロジェクトの合計、起動時は前回表示していたウィンドウを開き直す、config.json の読み込みに失敗している間はプロジェクトの作成・変更・削除はできない
  - ステージの節の「ボード外 (open)」: ボード外の open なブロッカーはエラー扱い（カードに警告、エラー欄に件数、メニューバーの「!」）に変わったことに合わせる
  - `autoUpdate` と「アップデート」: 入れ替えは「表示中のウィンドウが 0 枚のとき（最小化中は表示中に数える）」。再起動後は最後に開いたプロジェクトのウィンドウを背面に開き、通知も出す
  - 「.app として使う」の「Dock には出ず」: ウィンドウを開いている間だけ Dock とアプリメニューが出る
  - 「動作確認の手順」: 右クリックメニューの項目（プロジェクト一覧・新しいプロジェクト…・今すぐ更新・終了）と、`config.json` を消すとエラーではなく既定値で動く（壊すとエラー）に直す
  - 「設計メモ」のファイル一覧: `windows.ts` / `appMenu.ts` を足し、`db.ts` の説明をプロジェクト・タスクを含むものに直す
- `config.example.json` は変えない。中身（`repos` を含む）は今も有効な設定で、`repos` の扱い（初回だけ取り込む）は README に書く（JSON にはコメントを書けないため）

### 純粋関数の一覧（テスト対象）

| 関数 | 場所 |
| --- | --- |
| `parseRepoInput` | `src/shared/parse.ts` |
| `parseProjectName` / `planConfigImport` / `dedupeRepos` / `pickStartupWindows` / `repoRemovalBlockedReason` / `projectDeleteBlockedReason` / `projectDeleteConfirmText` / `markOffBoardBlockers` / `countOffBoardBlockerCards` / `buildProjectErrors` / `excludeSuppressedRepos` / `sumReady` / `shouldShowProjectsTrayAlert` / `parseOpenProjectIds`（`app_state` の JSON を読む。壊れていれば空） | `src/shared/project.ts` |
| ステップ 3 で足したもの: `parseStoredProjectId`（`lastOpenedProjectId` を読む）/ `resolveLastOpenedProject`（「最後に開いたプロジェクト」の解決。`pickStartupWindows` と左クリック・ショートカットで共用）/ `remainingSuppressedRepos`（通知抑止の解除）/ `filterByRepos`（`lastFetch` を今のリポジトリで絞る）/ `findRepoOwner`（追加前の DB 確認） | `src/shared/project.ts` |
| `parseRepoView` / `repoCheckFailureReason`（テストは `ghParseRepo.test.ts`） | `src/main/ghParse.ts` |
| `nonEmptyRepoTexts` / `splitReasonLines` | `src/shared/projectForm.ts` |
| `fullScreenMenuLabel` | `src/shared/menuLabel.ts`（新規。テストは `menuLabel.test.ts`） |
| `validateConfig` の `repos` 任意化、`loadConfig` の「config.json が無いとき既定値」（既存関数の変更） | `src/main/config.ts` |

### テスト

- 既存のテストファイルは変更しない。新しいテストは新しいファイルに書く（`project.test.ts` / `parseRepoInput.test.ts` / `ghParseRepo.test.ts` / `config.test.ts` / `projectForm.test.ts`）。例外（今回の機能の範囲内の変更）: `src/shared/task.test.ts:156` は `validateLinkInput` の拒否理由を `toContain('repos')` で見ているので、文言の変更（「このプロジェクトのリポジトリにありません」）で落ちる。この 1 件の期待値を新しい文言（`toContain('リポジトリにありません')` など）に直す
- `src/**/*.test.ts` を確認した範囲で、文言や config の `repos` 必須を前提にした既存テストはこの 1 件だけ（`validateConfig` / `loadConfig` の既存テストは無い。`task.test.ts` のほかの `repos` は `validateLinkInput` の引数名で、文言を見ていない）。実装時に `npm test` で落ちる既存テストが他に出たら、同じ理由（文言・config 必須）のものだけ直す
- 確認は `npm test` / `npm run typecheck` / `npm run lint`
- `shouldShowProjectsTrayAlert` は、エラーのみで GitHub カード 0 枚のプロジェクトが 1 つでもあれば真、全プロジェクトに GitHub カードがあれば警告があっても偽、ボード外ブロッカーのカードがあれば GitHub カードがあっても真、プロジェクト 0 件かつ全体エラーあり（`globalErrorCount > 0`）は真（U20）、0 件かつ全体エラーなしは偽（U20）、1 件以上あるときは `globalErrorCount` だけでは真にならない、を確かめる
- `planConfigImport` は、`imported` で `skip`、1 件以上で `markOnly`、0 件かつ `configRepos` 空で `skip`（`markOnly` ではない）、0 件かつ `configRepos` ありで `import` を確かめる。`dedupeRepos` は大文字小文字違いの重複を除き先の表記を残すことを確かめる
- `excludeSuppressedRepos` は、抑止中のリポジトリのカードだけが通知候補から除かれることを確かめる。通知の流れは「抑止した repo の ready カードが次回通知されない」を、純粋関数の組み合わせ（`prevReadyKeys` を全カードから作り、抑止した回の後の回で `newlyReady` に出ない）で確かめる
- `markOffBoardBlockers` は、プロジェクトのリポジトリと大文字小文字だけ違う `external` のブロッカーが `'offBoard'` にならないことを含める
- `config.test.ts`: `repos` が無い config が `[]` で通ること。`loadConfig` は一時ディレクトリに config.json が無いとき既定値の `ok: true`、あるのに不正な JSON・不正な値のときは `ok: false`（U22）
- DB の読み書き（スキーマ移行・取り込み・拒否判定・アーカイブのトランザクション）・gh・IPC・確認ダイアログ・ウィンドウ・Dock・メニューはテストせず、動作確認で見る（ローカルタスクと同じ方針）。動作確認では、アーカイブ後に同じ名前のプロジェクトを作れること・同じリポジトリを別のプロジェクトに入れられること・`archived_tasks` に紐付けとメモと `done_at` が残ることを見る

## 実装ステップとコミット分割案

各ステップは単独で `npm run typecheck` / `npm run lint` / `npm test` が通ること。既存の関数のシグネチャ・文言を変える変更は、その呼び出し側と既存テストの修正と同じステップに置く。純粋関数はそれを使うステップで足し、テストも同じステップで書く。

1. DB とプロジェクトのデータ層（既存の呼び出し側に影響しない足し算だけ）: スキーマ移行（`archived_*` を含む）、`ProjectStore`（`archive` を含む）/ `AppStateStore`、config の `repos` 任意化（`loadConfig` の「無いとき既定値」と定数）、`planConfigImport` / `dedupeRepos` / `parseProjectName` / `parseOpenProjectIds` などデータ側の純粋関数と `project.test.ts` / `config.test.ts`。`TaskStore` はまだ変えない（`project_id` 列は NULL 可なので既存の呼び出しはそのまま動く）
2. リポジトリ入力と存在確認: `parseRepoInput`、`parseRepoView`、gh の確認処理とテスト
3. main のプロジェクト分割: `TaskStore` の全メソッドの projectId 対応（呼び出し側の `index.ts` を同じステップで直す）、`fetcher.ts` の `issueRepos` 追加（`FetchResult` を使う側も同時に直す）、`src/shared/task.ts` の `validateLinkInput` 文言変更と `task.test.ts:156` の期待値修正（同時）、`WindowContext` / `ProjectView` / `ProjectOpResult` の型、`ProjectRuntime`、取得・通知・トレイ（「!」は `shouldShowProjectsTrayAlert` のうちプロジェクトごとの `shouldShowTrayAlert` の部分まで。エラー欄は `buildBoardErrors` + `persistentErrors` で組み、`buildProjectErrors` は 5 で足す）、IPC の送り元判定、削除の確認ダイアログ（`projectDeleteConfirmText`）、`windows.ts`（Dock・永続化・起動時の復元。自動更新後・設定エラー時の分岐を `pickStartupWindows` に統一）、`appMenu.ts`、`pickStartupWindows` / `repoRemovalBlockedReason` / `projectDeleteBlockedReason` / `excludeSuppressedRepos` / `sumReady` のテスト
4. renderer: `Root` / `CreateProject` / `ProjectSettings`、上部バー、IPC・preload の新 API を使う側
5. ボード外のブロッカー: `BlockerPlace` への `'offBoard'` 追加（`CardView.tsx` の分岐を同じステップで直す）、`markOffBoardBlockers` / `countOffBoardBlockerCards` / `buildProjectErrors` とテスト、カードの警告とエラー欄、`shouldShowProjectsTrayAlert` にボード外ブロッカーの条件を足す
6. 未決事項 U19〜U30 の回答の反映: U27 のメニューの灰色表示（`appMenu.ts` の id 定数と `index.ts` の `updateFrontProjectMenuItems()`）、README の更新（U30）、コードのコメント・テスト名に残る「暫定」の表記を消す（U20〜U22 などは確定したため。今回の機能で足したコメント・テスト名だけが対象）

3 と 4 は片方だけでは動かない（ボードを出せない）が、typecheck / lint / test はそれぞれ単独で通る（3 は新しい IPC を足すだけで、renderer が使う既存の IPC の形は変えない）。動作確認は 3 と 4 を両方入れてから行うので、1 コミットにまとめてもよい。

## 実装状況

- ステップ 1（DB とプロジェクトのデータ層）完了: `db.ts` にスキーマ移行（`PRAGMA user_version` = 1）・`ProjectStore`・`AppStateStore`、`config.ts` の `repos` 任意化と「無いとき既定値」、`src/shared/project.ts`（`parseProjectName` / `dedupeRepos` / `planConfigImport` / `parseOpenProjectIds` / `repoRemovalBlockedReason` / `projectDeleteBlockedReason`）、`project.test.ts` / `config.test.ts`
  - 実装時の判断: `ProjectStore` が拒否理由に使うので、`repoRemovalBlockedReason` / `projectDeleteBlockedReason` はステップ 3 ではなくここで足してテストした。`planConfigImport` の実行は `ProjectStore.importConfigRepos(configRepos)`（取り込み済みフラグの判定・取り込み・フラグ更新を 1 トランザクション）にまとめた。`ProjectStore` のメソッドは `{ ok: true } | { ok: false, reason }` を返す（`ProjectOpResult` は `db.ts` 内の型で、ステップ 3 の `types.ts` の `ProjectOpResult` とは別）。`parseProjectName` の文字数はコードポイントで数える。`validateConfig` は `repos` が配列でなければエラー（省略・`[]` は通す）
- ステップ 2（リポジトリ入力と存在確認）完了: `parseRepoInput`（`parse.ts`）、`parseRepoView` / `repoCheckFailureReason`（`ghParse.ts`）、`checkRepoExists`（`gh.ts`）、`parseRepoInput.test.ts` / `ghParseRepo.test.ts`
  - 実装時の判断: 失敗の分類は `repoCheckFailureReason`（上記「リポジトリの入力と存在確認」）
- ステップ 3（main のプロジェクト分割）完了: `TaskStore` の全メソッドに `projectId`（SQL を `project_id = ?` で絞る）、`fetcher.ts` の `issueRepos`、`validateLinkInput` の文言と `task.test.ts:156`、`types.ts` の `WindowContext` / `ProjectView` / `ProjectOpResult` / `ProjectDeleteResult`、`ipc.ts` / preload の新 API、`windows.ts`（`WindowManager` クラス）、`appMenu.ts`、`index.ts` の `ProjectRuntime` 化・取得・通知・トレイ・プロジェクトの IPC・削除の確認ダイアログ・起動時の復元、`project.ts` の純粋関数（上表）と `project.test.ts`
  - 実装時の判断（仕様に関わらない範囲）:
    - `windows.ts` はモジュール変数ではなく `WindowManager` クラスにし、`index.ts` へのつながり（`openProjectIds` の保存・自動更新・`lastOpenedProjectId` の保存）はコンストラクタのコールバックで受ける。`recompute` は `quitting` 中は何もしない（上記「ウィンドウ管理」）
    - 前面に出す経路（`present` の `background: false`）は、今の `showWindow` と同じく `show()` + `focus()` + `app.focus({ steal: true })`。最小化していれば `restore()` してから出す
    - `refreshProject` は `'ok' | 'fatal' | 'skipped'` を返し、`refreshAll` は `'fatal'` で残りのプロジェクトを取得しない（取得中のプロジェクトに合流した場合もその結果で判断する）
    - 致命的エラー・config の読み込みエラーは `globalError` 1 つで持ち、config の読み込みエラーかどうかは別に `configErrorMessage` で持つ（プロジェクト操作の拒否に使う。拒否文言は「config.json の読み込みに失敗しているため、プロジェクトを変更できません: <理由>」）
    - リポジトリの追加・作成前の「他プロジェクトに入っていないか」の確認は、`ProjectStore.list()` に対する純粋関数 `findRepoOwner`（大文字小文字を区別しない）で行う。文言は `ProjectStore` と同じ「<repo> はプロジェクト『<名前>』に入っています」（同じプロジェクトに入っている場合もこの文言）
    - 作成画面で複数のリポジトリが失敗したときは、理由を改行（`\n`）でつないだ 1 つの `reason` で返す（`ProjectOpResult` の形を変えないため）。renderer は `white-space: pre-line` などで行ごとに出す（ステップ 4）
    - `projects:create` は gh の確認を待つ間に、そのウィンドウが閉じた・別の作成で付け替わった・設定エラーになった場合は作らずに拒否する
    - リポジトリを外したら、そのリポジトリを `suppressRepos` からも外す
    - 通知クリックで既存ウィンドウへ `board:focus` を送るのは、そのウィンドウが読み込み中でないときだけ。読み込み中なら新しいウィンドウと同じく「保留中のジャンプ先」に入れる
    - 自動更新後の再起動の通知クリックは、最後に開いたウィンドウを前面に出す（`showLastOpened`）
    - 名前の入力は検証前に 500 文字以下の文字列であることを確かめる（`parseProjectName` の前の IPC 引数の検証）
- DB の読み書き（移行・`ProjectStore`・`TaskStore`）・ウィンドウ・Dock・メニューは実行して確かめていない（方針どおりテストなし。ステップ 4 の後の動作確認で見る）
- ステップ 4（renderer）完了: `Root.tsx`（`window:getContext` / `window:context` で `CreateProject` と `App` を出し分け。`App` は `key={projectId}`）、`CreateProject.tsx`（名前＋リポジトリ入力欄、空行は無視、上部に全体エラー、拒否理由は行ごと）、`ProjectSettings.tsx`（名前変更・リポジトリの追加と外す・プロジェクトの削除。`ui:openSettings` と上部バーのボタンで開閉）、`ReasonLines.tsx`（改行区切りの拒否理由を行ごとに出す）、`App.tsx`（見出しをプロジェクト名に、「プロジェクト設定」ボタン、`takePendingFocus` によるジャンプ）、`styles.css`、純粋関数 `src/shared/projectForm.ts`（`nonEmptyRepoTexts` / `splitReasonLines`）と `projectForm.test.ts`
  - 実装時の判断: リポジトリ 0 件でも案内は出さない（設定パネルの一覧に「（なし）」だけ）。作成画面のリポジトリ欄は最低 1 行を残す。保留中のジャンプ先は最初のボードを受け取った後に取り出し、カードが描画された回に試し、読み込みが終わってもカードが無ければ諦める。ウィンドウの「今すぐ更新」は既存の `refresh()`（main 側がそのプロジェクトだけ更新）をそのまま使う。ブロッカーのリンクのトースト文言（「config.json の repos に無い…」）はステップ 5 で変えるため未変更
  - 実機の動作確認はまだ（ステップ 3・4 を入れた状態で見る）
- ステップ 5（ボード外のブロッカー）完了: `types.ts` の `BlockerPlace` に `'offBoard'`、`project.ts` に `markOffBoardBlockers` / `countOffBoardBlockerCards` / `buildProjectErrors`、`shouldShowProjectsTrayAlert` にボード外ブロッカーの条件（cards の型に `openBlockers` を追加）、`index.ts` の `composeBoard` で `buildBoard` の後に `markOffBoardBlockers`・エラー欄は `buildProjectErrors`、`CardView.tsx` に「⚠ ボード外のブロッカーがあります。」（`warn`）、バッジは `offBoard` が「ボード外」・`external` が「open」、`App.tsx` のトースト文言を「<key> はこのプロジェクトのボードにありません」に、`project.test.ts` にテスト追加
  - 実装時の判断: `stage.ts` は `BlockerPlace` を返すだけで分岐が無いため変更なし。既存テストの修正は不要だった。実機の動作確認はまだ
- ステップ 6（U19〜U30 の回答の反映）: 完了。U27（`updateFrontProjectMenuItems()` は `rebuildAppMenu()` の中で呼ぶ）、README（U30）、`src` 配下の「暫定」の表記の削除（9 か所）。lint / typecheck / test（211 件）/ build: pass。U27 の灰色表示は実機の確認はまだ（全ステップ完了）
- 動作確認での指摘（フルスクリーンの項目の文言）: 完了。`menuLabel.ts` / `menuLabel.test.ts`、`appMenu.ts` の「表示」、`index.ts` の AppKit の自動項目の停止と組み直しのイベント。差分が小さいので、コードレビューはオーケストレーターが直接読んで行い、終了処理中に閉じた DB を読む恐れ（blur → `listProjects()`）を見つけて `rebuildAppMenuUnlessQuitting()` で防いだ。実機の確認はまだ（AppKit の自動項目が消えること、文言の切り替え）

## 既知の制約・TODO

- 取り込み前（または config.repos を変えて）紐づけたタスクのうち、どのプロジェクトのリポジトリでもない Issue / PR を紐づけたものは、ずっと「状態を取得できません」のまま（ローカルタスクの既存の制約と同じ）
- 紐付け入力のリポジトリ名の比較は今までどおり大文字小文字を区別する。gh が返した表記（例 `Me/App`）と違う表記（`me/app#1`）で入れると拒否される
- プロジェクト名の一意は大文字小文字を区別する（design.md U24）
- 全プロジェクトの取得は 1 つずつ順に行うので、プロジェクトが多いとポーリング 1 回が長くなる
- エラー欄から消えない警告（open Issue 100 件超・ショートカット登録失敗など）は、GitHub のカードがあるプロジェクトではメニューバーの「!」に出ない（design.md U14。GitHub Issue #3 で見直す）
- design.md U23: トレイの `errorCount` に `persistentErrors` を含めているので、リポジトリ 0 件・open Issue 0 件のプロジェクトがあると、ショートカット登録失敗の「!」が出続ける（GitHub Issue #3 の範囲）
- プロジェクトが 0 件のときは GitHub に問い合わせないので、その間は gh 未ログインを検出できない（design.md U20 の補足）
- アーカイブ済みのプロジェクト・タスクは DB に残るだけで、閲覧・復元の手段は無い（design.md U16。GitHub Issue #4 で扱う）

## レビュー指摘と対応

### レビュー第 3 周（2026-12-19、U19〜U30 の回答の反映）

- ドキュメントレビュー: impl.md の方針（U27・U30）を足したので実施。U19〜U30 の食い違い・「暫定」の残りは無し。U27 の灰色表示は Electron の挙動上成り立つ
- **指摘:** config.example.json をそのままコピーすると `owner/name` が gh の確認なしに取り込まれる / **出所:** docs / **対応方針:** README の「セットアップ」に、`repos` を書き換えるか消してから起動する旨を足す（example は変えない） / **状態:** 対応済み（impl.md）
- **指摘:** 実装ステップ・実装状況に U27・U30 が無い / **出所:** docs / **対応方針:** ステップ 6 と実装状況を追記し、「全ステップ完了」を消した / **状態:** 対応済み
- **指摘:** コードのコメント・テスト名に「暫定」が残る（index.ts / config.ts / types.ts / project.ts / project.test.ts / config.test.ts） / **出所:** docs / **対応方針:** ステップ 6 に含めて消す / **状態:** 対応済み
- **指摘:** `updateFrontProjectMenuItems()` を呼ぶ場所の記述とコードがずれ、`rebuildAppMenu` 単独の呼び出しが増えると漏れる / **出所:** docs / **対応方針:** `rebuildAppMenu()` の中で呼ぶ形に統一し、impl.md もそう書いた / **状態:** 対応済み
- **指摘:**（軽微）README 冒頭の DB の説明が「ローカルメモ」のまま / **出所:** docs / **対応方針:** 対象に足した / **状態:** 対応済み
- **指摘:**（軽微）設定エラー中にプロジェクトを操作できないことが README 方針に無い / **出所:** docs / **対応方針:** 「プロジェクト」の節に足す / **状態:** 対応済み
- コードレビュー: 今回の差分（U27・README・「暫定」の削除）は小さいので、5 観点を 1 体でまとめて見た。指摘 2 件を Haiku 1 体でまとめて採点（各指摘は独立に採点）
- **指摘:** appMenu.ts の id 定数のコメントが「作成画面が前面のとき」だけで、前面なしでも灰色になる実際と食い違い、2 つ目の定数に説明が無い（80） / **出所:** code / **対応方針:** 2 つの定数それぞれに、押せなくなる条件（前面がプロジェクトのウィンドウでないとき）を書いた / **状態:** 対応済み
- **指摘:** プロジェクト削除の直後、破棄で blur が出なければ前面なしでも 2 項目が有効表示のまま残りうる（30。blur の有無は推測で、押しても何も起きない） / **出所:** code / **対応方針:** 閾値未満のため見送り。U27 の実機確認のときに併せて見る / **状態:** 見送り

### レビュー第 2 周（2026-12-19）

- lint / typecheck / test（211 件）/ build: pass
- ドキュメントレビュー: skip（第 1 周の修正で impl.md の方針本文は変わっておらず、「レビュー指摘と対応」への追記だけだったため）
- コードレビュー: 第 1 周の修正 4 件（A / B / Z1 / T）だけが対象なので、5 レンズではなく 1 体の簡易レビュー（バグ・仕様・デグレをまとめて見る）にした。指摘 8 件はすべて採点で 75 未満（最高は ⌥⇧⌘V などが編集メニューから消えた件の 45）で、残った指摘は 0 件
- 採点のやり方: 第 1 周・第 2 周とも、Haiku を指摘 1 件ごとではなく数件ずつまとめて起動し、各指摘を独立に採点させた（起動数を抑えるため。code-review-agent の規約からの逸脱）
- 第 1 周で閾値（75）未満だったが対応したもの: A（70。3 つのレンズが独立に挙げ、ボタンが押せなくなることも確認できたため）、T（60。design.md の日本語の項目名と食い違うことは確定しているため）。どちらもオーケストレーターの判断

### レビュー第 1 周（2026-12-19）

- **指摘:** 終了処理中の `recompute` の範囲が本文（保存だけ止める）と実装（再計算そのものを行わない）で食い違う / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 本文を「`openProjectIds` の保存・`dock.hide()`・`onWindowHidden` のどれも行わない」に置き換え、理由（終了時の入れ替えを防ぐ）を本文に移した / **状態:** 対応済み
- **指摘:** 左クリックのトグルの記述が実装と合わない / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 「表示中かつ前面なら `close()`（ボードは hide、作成画面は破棄）」に置き換え / **状態:** 対応済み
- **指摘:** 純粋関数の一覧・テスト節に `repoCheckFailureReason` / `nonEmptyRepoTexts` / `splitReasonLines` / `projectForm.test.ts` が無い / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 一覧とテスト節の新規テストファイル列挙に足した / **状態:** 対応済み
- **指摘:** リポジトリ存在確認の失敗分類（`Could not resolve to a Repository`）が技術的判断に無く、実装状況側だけにある / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 技術的判断に分類を書き、実装状況側は 1 行に縮めた / **状態:** 対応済み
- **指摘:** 構成表・実装ステップが `stage.ts` に分岐があるとしている / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `stage.ts` は分岐が無く変更不要と直した / **状態:** 対応済み
- **指摘:** `presentWindow` が実装の名前（`WindowManager.present`）と違う / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `WindowManager.present` に揃えた / **状態:** 対応済み
- **指摘:** CreateProject の全体エラー欄が「同じコンポーネント」とあるが実装は同じクラスでの表示 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 「同じ見た目（同じクラス）で出す」に直した / **状態:** 対応済み
- **指摘:** 構成表 config.ts の括弧書きが実装と合わない（`autoUpdate` の既定値） / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 「`validateConfig` の `autoUpdate` の既定値も `DEFAULT_AUTO_UPDATE` を使う。作業中ラベルは必須のまま」に置き換え / **状態:** 対応済み
- **指摘:** `ConfigResult.path` の「実装時に確認」が未解決のまま残っている / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 「main 側に `path` を参照する箇所は無く、修正は不要だった」に置き換え / **状態:** 対応済み
- **指摘:** 実装状況にステップ 4 前の renderer への影響と「解消済み」の追記が残り、U19 の暫定の印が 2 重 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 該当 2 箇所を消してステップ 4 の項に「実機の動作確認はまだ」だけを残し、U19 の印を 1 つにまとめた / **状態:** 対応済み
- **指摘:** `refreshAll` が致命的エラーで break すると、未取得のプロジェクトが `loading: true` のまま残り、「更新中…」と「今すぐ更新」の無効化が続く。`doRefreshProject` が throw した場合も同様 / **出所:** code（3b 由来） / **対応方針:** fatal の回は全プロジェクトを `loading: false` で publish してから break。`refreshProject` で `doRefreshProject` の例外を捕まえ（ログに出して `'skipped'` 扱い）、そのプロジェクトを `loading: false` で publish する（unhandled rejection を残さない） / **状態:** 対応済み
- **指摘:** `validateLinkInput` の `repos.includes(ref.repo)` が大文字小文字を区別する / **出所:** code（3b 由来） / **対応方針:** 大文字小文字を区別せず照合し、一致したらプロジェクト側の表記（`repos` の要素）に揃えた ref を返す（保存される `issue_repo` / `pr_repo` がプロジェクトの表記になる）。テストを追加 / **状態:** 対応済み
- **指摘:** `createProject` が形式・他プロジェクト重複の失敗を gh 確認の前に返し、gh 側の失敗が次の送信まで見えない / **出所:** code（3b 由来） / **対応方針:** 形式が正しい入力は失敗があっても gh で確認し、全部の失敗理由をまとめて返す。gh 確認の前に `dedupeRepos`（大文字小文字を区別しない）で重複を除き、同じリポジトリを 2 回問い合わせない。理由の文字列も重複は 1 つにまとめる / **状態:** 対応済み
- **指摘:** アプリメニューの role 項目が既定ラベル（英語）のまま / **出所:** code（3b 由来） / **対応方針:** design.md U11・U17 に合わせ、role を残したまま `label` で「バージョン情報」「終了」「最小化」「閉じる」を指定。`editMenu` role は個別項目（取り消す・やり直す・カット・コピー・ペースト・すべてを選択）に展開して日本語にした / **状態:** 対応済み
- **指摘（確認事項）:** 取得成功時の `setGlobalError(null)` が config.json の読み込みエラーを消さないか / **出所:** code（3b 由来） / **対応方針:** 消えない。config の読み込みに失敗すると `config` が null のままで、`refreshAll` は起動されず、`doRefreshProject` も先頭で `'skipped'` を返して `setGlobalError(null)` に到達しない。変更なし / **状態:** 対応済み

### ドキュメントレビュー（3 回目、2026-12-19）

- **指摘:** close ハンドラが `quitting` 中も hide し、終了を妨げうる / **出所:** docs / **対応方針:** `quitting` 中は文脈によらず閉じる。そうでなければ閉じる時点で Map から文脈を引き、board は hide、create・Map に無いは destroy / **状態:** 対応済み
- **指摘:** 実装ステップが単独で typecheck / lint / test を通らない（`TaskStore` の projectId 対応がステップ 1、`validateLinkInput` 文言と `task.test.ts:156`・`issueRepos`・`BlockerPlace` の割り当て） / **出所:** docs / **対応方針:** `TaskStore` 対応・`task.ts` 文言変更・`task.test.ts:156` 修正・`fetcher.ts` の `issueRepos` をステップ 3 へ、`BlockerPlace` の `'offBoard'` を `CardView.tsx` / `stage.ts` と同じステップ 5 へ。純粋関数とテストは使うステップに置く / **状態:** 対応済み
- **指摘:** 作成画面からの付け替え直後と、古い文脈の focus ハンドラで `lastOpenedProjectId` がずれる / **出所:** docs / **対応方針:** 付け替えた時点で新しい id を保存。focus ハンドラはイベント時点で Map から文脈を引き、board のときだけ保存 / **状態:** 対応済み
- **指摘:** 一意制約違反を捕まえるだけでは拒否理由（名前・どのプロジェクトのリポジトリか）を作れない / **出所:** docs / **対応方針:** create / rename / addRepo のトランザクション内で挿入前に SELECT して理由を作る。一意制約は保険で、違反は一般的な文言にする / **状態:** 対応済み
- **指摘:** 構成表 config.ts の括弧書きが事実と合わない（既定値の所在） / **出所:** docs / **対応方針:** `autoUpdate` は `validateConfig` に `?? true` と直書き、作業中ラベルは既定値無し（`validateConfig` では必須のまま）と直す / **状態:** 対応済み
- **指摘:** ウィンドウ文脈の型が複数箇所で食い違う / **出所:** docs / **対応方針:** `WindowContext` を `types.ts` の 1 か所で定義し、create 版は `{ kind: 'create', errors: RepoError[] }`（U21 暫定）に揃える。送り元判定 Map の値は別の内部型と明記 / **状態:** 対応済み
- **指摘:** 暫定項目（U20 の 0 件、U19 の背面起動）に暫定の印が無い箇所がある / **出所:** docs / **対応方針:** `shouldShowProjectsTrayAlert` の 0 件テスト項目と `UPDATED_ARG` の記述に「暫定」と U 番号を付ける / **状態:** 対応済み
- **指摘:** プロジェクト作成時に入れたリポジトリが通知抑止の対象外 / **出所:** docs / **対応方針:** addRepo と同じ仕組みで `suppressRepos` に入れる。起動直後の分は今の挙動のまま範囲外 / **状態:** 対応済み
- **指摘:** config.json が無いときの `ConfigResult.path` が未定 / **出所:** docs / **対応方針:** 置く予定の `<userData>/config.json` を入れる（型を変えない） / **状態:** 対応済み

### ドキュメントレビュー（再レビュー、2026-12-19）

- **指摘:** `task.test.ts:156` が `toContain('repos')` で文言を見ており、文言変更で落ちる / **出所:** docs / **対応方針:** 「既存テストは変更しない」の例外として、この 1 件の期待値を直すと明記。ほかに文言・config 必須を前提にした既存テストが無いことを確認して記載 / **状態:** 対応済み
- **指摘:** 通知抑止の解除条件に使う「Issue 一覧の取得成功」が `FetchResult` に無い / **出所:** docs / **対応方針:** `FetchResult` に `issueRepos` を足し、構成表の fetcher.ts を変更ありにする / **状態:** 対応済み
- **指摘:** `excludeSuppressedRepos` の適用範囲が曖昧で、抑止したカードが次回通知される恐れ / **出所:** docs / **対応方針:** 通知候補にだけかけ、`prevReadyKeys` は全カードの ready から作る。テスト項目を追加 / **状態:** 対応済み
- **指摘:** U21 暫定（作成画面に全体エラー）の経路が無い / **出所:** docs / **対応方針:** `window:getContext` の create 版に `errors` を持たせ、全体エラー変化で `window:context` を再送。IPC 節に記載 / **状態:** 対応済み
- **指摘:** アーカイブと取得の競合（削除済みプロジェクトの結果・削除前の通知クリック） / **出所:** docs / **対応方針:** `await fetchAll` 後に `ProjectRuntime` が無ければ結果と予約を捨てる。`openProjectWindow` は存在しない id なら何もしない / **状態:** 対応済み
- **指摘:** 起動順序が未記載 / **出所:** docs / **対応方針:** DB → loadConfig → 取り込み → ショートカット → pickStartupWindows → 取得開始を 1 行で明記 / **状態:** 対応済み
- **指摘:** ウィンドウを出す処理が経路ごとに分かれ、背面経路で `dock.show()` を待つかが不明 / **出所:** docs / **対応方針:** `presentWindow` ヘルパーに統一し、背面経路でも待つのを既定、実機確認項目に残す。`dock.hide()` と `openProjectIds` はイベントごとの再計算 / **状態:** 対応済み
- **指摘:** 作成画面の複数リポジトリ入力で空行・重複の扱いが無い / **出所:** docs / **対応方針:** 空行は無視、gh 確認後に `dedupeRepos` で重複除去してから挿入 / **状態:** 対応済み
- **指摘:** U25 の暫定が未記載 / **出所:** docs / **対応方針:** 最後の 1 件の削除はウィンドウを閉じるだけ、と暫定（回答待ち）で明記 / **状態:** 対応済み
- **指摘:** config.ts の U22 暫定の記述が `validateConfig` と `loadConfig` で混在 / **出所:** docs / **対応方針:** `repos` 任意化と「config.json が無いとき」の既定値を書き分け、既定値の定数を新しく足すと明記 / **状態:** 対応済み
- **指摘:** `ProjectStore.create` の「config エラー中に作られた所属なしタスクも拾える」が事実に合わない / **出所:** docs / **対応方針:** 括弧書きを消し、NULL は移行前からの既存タスクだけと記載 / **状態:** 対応済み

### ドキュメントレビュー（初稿、2026-12-19）

- **指摘:** U20 の暫定どおり、プロジェクト 0 件のとき全体エラーで「!」が出る判定が無い / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `shouldShowProjectsTrayAlert` に全体エラー件数を足し、0 件の分岐とテストを追記。gh 未ログインは検出できない旨を注記 / **状態:** 対応済み
- **指摘:** 自動更新後の再起動で前面に出る恐れ（U19 暫定は背面） / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `UPDATED_ARG` ありは `showInactive()`、`focus` を呼ばない。`dock.show()` の挙動は実機確認項目にし、「待つ」理由を通常の前面経路に限定 / **状態:** 対応済み
- **指摘:** リポジトリ追加後の通知抑止が、取得中に追加された回・新しいリポジトリだけ失敗した回で消える / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 解除は「その回の `fetchAll` に渡し、Issue 一覧の取得に成功したリポジトリ」だけ / **状態:** 対応済み
- **指摘:** `markOffBoardBlockers` のリポジトリ比較が `NOCASE` と不整合 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 大文字小文字を区別せず比較、テスト項目に追加 / **状態:** 対応済み
- **指摘:** 「表示中」の定義が複数箇所でばらつく（最小化、作成画面） / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `isWindowShown` に一本化し、各イベントで再計算。Dock・自動更新は作成画面を含め、`openProjectIds` は含めない / **状態:** 対応済み
- **指摘:** 作成画面から付け替えたウィンドウの close ハンドラが destroy のまま / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 閉じる時点で Map から文脈を引いて hide / destroy を決める / **状態:** 対応済み
- **指摘:** U21 の暫定（作成画面に全体エラーを出す）が UI の記述に無い / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `CreateProject` 上部に全体エラーを出す旨を暫定として追記 / **状態:** 対応済み
- **指摘:** 既知の制約・TODO の Issue 起票が未番号 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** Issue #3（消えない警告）・Issue #4（アーカイブの閲覧・復元）に置き換え / **状態:** 対応済み
- **指摘:** スキーマ移行が原子的でない / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** ALTER / CREATE / `user_version` 更新を 1 つの `db.transaction` に包む / **状態:** 対応済み
- **指摘:** `planConfigImport` が 0 件・`configRepos` 空で `markOnly` になり、後から `repos` を足しても取り込めない / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `skip`（フラグを立てない）に変更、テストも合わせる / **状態:** 対応済み
- **指摘:** config.repos に大文字小文字違いの重複があると取り込みが一意制約で失敗する / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `dedupeRepos` で取り込み前に重複を除く（先の表記を残す）、テスト追加 / **状態:** 対応済み
- **指摘:** 設定エラー中に拒否する IPC が曖昧 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `projects:create` / `rename` / `addRepo` / `removeRepo` / `delete` を列挙 / **状態:** 対応済み
- **指摘:** 改名時にタイトルと renderer の見出しが更新されない / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** メニュー組み直しに加え `setTitle` と `window:context` を再送 / **状態:** 対応済み
- **指摘:** `projects:delete` の中で送り元ウィンドウを destroy すると応答が失われる / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 応答を返した後に `setImmediate` で destroy / **状態:** 対応済み
- **指摘:** U22 の暫定（config.json が無いとき）が config.ts の記述に無い / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `loadConfig` に「無いとき既定値」を追記、構成表・テスト・純粋関数の表に反映 / **状態:** 対応済み
- **指摘:** U23 の暫定が未記載 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** `errorCount` に `persistentErrors` を含めたままにし、「!」が出続けることを既知の制約（Issue #3）に記載 / **状態:** 対応済み
- **指摘:** U24 の暫定が未明記 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 暫定（回答待ち）と明記し、回答次第の変更点を 1 行で記載 / **状態:** 対応済み
- **指摘:** リポジトリを外す拒否判定の件数の範囲（プロジェクト内か全体か）が不明瞭 / **出所:** docs（3a 由来、3a-fix で即修正済み） / **対応方針:** 全体で数えると決め、理由を記載。拒否文言に「ほかのプロジェクトのタスクを含む場合があります」を追加 / **状態:** 対応済み
