# AI エージェント向けの CLI を整備する

## 目的・背景

GitHub Issue #9「[P3] AIエージェント向けのCLI整備」。

現在 naniyaru のタスクやプロジェクトの操作は Electron アプリの画面（IPC 経由）からのみ行える。Claude Code や Antigravity などの AI エージェントが開発作業（タスクの起票、Issue / PR の紐づけ、ステージ変更、進捗メモの記録、関連リンクの追加、完了、プロジェクト管理など）に合わせて naniyaru を参照・更新できるよう、ローカル DB を直接操作する CLI と、変更を起動中の Electron アプリへ即時反映する仕組みを整備する。

## 前提

### 関係する active の ADR

- ADR-0002: 1 タスクに紐づけられる Issue・PR はそれぞれ 0〜1 件（DB の一意制約）
- ADR-0003: 1 つの Issue / PR に紐づけられる未完了のタスクは 1 件まで（リポジトリ名は大文字小文字を区別しない）
- ADR-0004: タスクに紐づけられるのはそのプロジェクトのリポジトリの Issue / PR だけ（Issue と PR は別々のリポジトリでもよい）
- ADR-0005: タスクのステージは `waiting` / `ready` / `assigned` / `inProgress` / `mergeWait` の 5 値。手動変更でき、計算ステージが変わったときだけ自動で上書きする
- ADR-0009: タスクは手動で「完了」にしたときだけ完了し、行は DB に残る
- ADR-0011: タスクの項目はタイトル・Issue・PR・メモだけ（関連リンクの追加は #18 で進行中。このタスクでも `task_urls` 操作を追加するため、タスク完了時に ADR を確認・更新する）
- ADR-0013: プロジェクトは SQLite に保存する（これまで「アプリ内の画面で作成・編集する」としていた前提を CLI からの操作にも広げるため、タスク完了時に ADR を見直す）
- ADR-0014: `config.json` の読み込みに失敗している間は、プロジェクトの作成・変更・削除を拒否する（CLI でも同じ規則を守る。D9）
- ADR-0015: `config.json` は無ければ既定値で動き、不正ならエラーにする
- ADR-0016: プロジェクト名は前後の空白を除いて 1〜50 文字で、重複不可、大文字小文字を区別する
- ADR-0017: 1 つのリポジトリは 1 つのプロジェクトにしか入れられない
- ADR-0018: リポジトリを追加するとき、`gh` で見えるかを 1 回確認し、見えなければ拒否する
- ADR-0019: 未完了タスクが紐づいているリポジトリは、プロジェクトから外せない
- ADR-0020: プロジェクトの削除は未完了タスクが無いときだけ確認のうえで行い、データはアーカイブして名前とリポジトリを解放する（CLI では `--yes` フラグで確認する。D8）
- ADR-0022・ADR-0023・ADR-0025・ADR-0026: ウィンドウタイトルはプロジェクト名、メニューバーの「着手 N」は全プロジェクト合計、トレイ右クリックメニューにプロジェクト一覧、1 プロジェクトにつき 1 ウィンドウ（アプリ側リロードの反映対象）
- ADR-0032: リポジトリの入力は GitHub の URL と `owner/name` の両方を受け付ける
- ADR-0033・ADR-0034: `stages` マスタテーブルとコードのステージ一覧の突き合わせ
- ADR-0035・ADR-0036・ADR-0037・ADR-0038・ADR-0039・ADR-0042: 外部キー、`tasks.project_id` 必須、`task_github_links` と `task_urls` の分離、リポジトリ名の大文字小文字無視、版管理の移行、移行失敗時のエラー終了
- ADR-0044: メモはタスクだけが持つ（上限は現行実装の 20,000 文字）
- ADR-0045: 自分の操作で着手可能になったタスクは「着手可能になりました」通知を出さない

### 関係する申し送り・進行中の issue

- #18（`[P2] タスクに関連リンク（Notion など）を追加・表示する`）: `task_urls` の追加・編集・削除と画面表示を扱うタスク。CLI の関連リンク操作は #18 の確定済み仕様に揃える（D7）
- #17（`[P3] タスクのメモの文字数上限を見直す`）: 現時点では現行の 20,000 文字上限に従う

## スコープ

- 対象:
  - プロジェクトの参照・作成・改名・リポジトリ追加・リポジトリ削除・削除（アーカイブ）の CLI 操作
  - タスクの参照・作成・タイトル変更・ステージ変更・メモ更新（上書き・追記・クリア・標準入力）・Issue / PR 紐づけと解除・完了の CLI 操作
  - タスクの関連リンク（`task_urls`）の参照・追加・編集・削除の CLI 操作（#18 の仕様に揃える。D7）
  - 起動中の Electron アプリに DB の変更を即時反映させるリロード機構（Unix ドメインソケット + 書き込み時自動通知 + `reload` コマンド。D3・D6）
  - 環境確認コマンド（`status`）、各コマンドの `--help` / `--version`
  - `.app` への CLI バンドル・ラッパー同梱、開発用 `npm run cli`、README への使い方追記（D5）
- 対象外:
  - GitHub からの Issue / PR / 依存関係・CI・レビュー状態の取得（既存の `gh` CLI を使う前提。D2）
  - アーカイブ済みプロジェクト・完了済みタスクの復元（#4 の範囲）
  - アプリ画面（renderer）の新規 UI 追加（リロード反映により既存画面が更新されることだけを対象とする）

## 要件

### 機能要件

- R1. CLI からプロジェクトの一覧取得・詳細取得・作成・名前変更・リポジトリ追加・リポジトリ削除・削除（アーカイブ）を行える
- R2. CLI からタスクの一覧取得（プロジェクト・ステージ・紐づけ Issue / PR・完了済み含有による絞り込み）・詳細取得を行える
- R3. CLI からタスクの作成・タイトル変更・ステージ変更・メモ更新（上書き / 追記 / クリア / 標準入力）・Issue 紐づけと解除・PR 紐づけと解除・完了を行える
- R4. CLI からタスクの関連リンク（`task_urls`）の一覧取得・追加・編集・削除を行える（#18 と同じ受け付け条件・件数上限 5 件を守る）
- R5. CLI は既存の DB スキーマ・制約・バリデーション（プロジェクト名・リポジトリ形式・`gh` での存在確認・1 リポジトリ 1 プロジェクト・紐づけ件数と範囲・未完了タスクによる削除抑止・`config.json` 読み込み失敗時のプロジェクト変更拒否・ステージ突き合わせ等）をアプリと同じ規則で守る
- R6. CLI は Electron アプリが起動していなくてもローカル DB に対して動作する
- R7. 書き込み系コマンド成功時に起動中の Electron アプリへ自動でリロード通知を送り、即時反映する（未起動でもエラーにせず `notified: false` を返す）。また明示的な `reload` コマンド（`--refresh` 対応）と自動通知を抑止する `--no-notify` オプションを持つ
- R8. プロジェクト指定を省略したとき、環境変数やカレントディレクトリの `git remote` などから対象プロジェクトを自動解決できる
- R9. CLI の入出力は AI エージェントが機械的に解釈・再試行できる構造化出力（既定 JSON、`text` 切替可）と明確な終了コード・エラーコード・`--help` / `--version` を持つ
- R10. `.app` パッケージに CLI とラッパーを同梱し、`ELECTRON_RUN_AS_NODE=1` によりシステム Node.js に依存せず実行できる（開発時は `npm run cli` で実行できる）

### 非機能要件

- N1. データディレクトリ（DB・`config.json`・リロード用ソケットの置き場所）を `--data-dir` / `NANIYARU_DATA_DIR` で切り替えられ、テストで本番データに触れず検証できる
- N2. リロード用のローカル IPC は Unix ドメインソケット（`<data-dir>/naniyaru.sock`、権限 `0600`）で同一ユーザーのみアクセス可能にし、外部ネットワークには公開しない
- N3. メモ本文などのローカルデータをログファイルや不要な出力に漏らさない
- N4. 外部コマンド（`gh`・`git`）の実行はシェルを介さず `execFile` 相当で引数を個別に渡す

## 仕様

### 実行形態と配布（D5）

- コマンド名は `naniyaru`
- パッケージ版（`.app`）:
  - ビルド時に CLI バンドル（`out/cli/index.js`）と薄いラッパースクリプト（`Contents/Resources/cli/naniyaru`、実行権限付き）を `.app` に同梱する
  - ラッパースクリプトは自身のシンボリックリンク先を解決し、`ELECTRON_RUN_AS_NODE=1` で `.app` 内の Electron バイナリ（`Contents/MacOS/naniyaru`）を使って CLI バンドルを実行する
  - ユーザーは初回のみ `ln -sf /Applications/naniyaru.app/Contents/Resources/cli/naniyaru ~/.local/bin/naniyaru` などで PATH に配置すればよく、`.app` の自動アップデートに CLI も追従する
- 開発時:
  - `npm run cli -- <args...>`（`ELECTRON_RUN_AS_NODE=1` 経由で `out/cli/index.js` を実行し、Electron 向けにビルドされた `better-sqlite3` と同じ ABI で動かす）で実行できる

### 共通オプション

全サブコマンド共通のグローバルオプション（コマンドの前後どちらの位置でも受け付ける）:

| オプション | 環境変数 | 説明 |
|---|---|---|
| `--data-dir <path>` | `NANIYARU_DATA_DIR` | DB・`config.json`・ソケットのディレクトリ。省略時は `~/Library/Application Support/naniyaru` |
| `--format <json\|text>` | `NANIYARU_FORMAT` | 出力形式。既定は `json`（AI エージェント向け）。`text` は人間向けの簡潔な一覧表示 |
| `--no-notify` | — | 書き込み成功時の起動中アプリへの自動リロード通知を抑止する（D6） |
| `-h`, `--help` | — | コマンド一覧・引数・使用例を表示して終了コード `0` で終了 |
| `-v`, `--version` | — | `package.json` のバージョンを表示して終了コード `0` で終了 |

### 出力形式・終了コード・エラーコード

- **成功時（終了コード `0`）**:
  - `json` 形式: stdout に 1 つの JSON オブジェクトを出力する（stderr は空）。
    ```json
    { "ok": true, "data": { ... } }
    ```
  - `text` 形式: stdout に人間が読みやすいテキストを出力する。
- **失敗時（終了コード `1` / `2` / `3`）**:
  - `json` 形式: stderr に 1 つの JSON オブジェクトを出力する（stdout は空）。
    ```json
    {
      "ok": false,
      "error": {
        "code": "INVALID_ARGUMENT",
        "message": "理由の説明",
        "hint": "次に取るべき修正アクション（任意）"
      }
    }
    ```
  - `text` 形式: stderr にエラーメッセージを出力する。
- **終了コード**:
  - `0`: 成功
  - `1`: ドメインエラー・実行時エラー
  - `2`: 引数・入力バリデーションエラー・確認フラグ不足・プロジェクト解決不能
  - `3`: 対象が見つからない
- **エラーコード一覧**:
  - `INVALID_ARGUMENT`（終了コード `2`）: 未知のコマンド・オプション、引数不足・不正、併用不可オプション、不正なタイトル・ステージ・URL・ラベル・メモ長・リポジトリ形式・GitHub ref 形式
  - `PROJECT_REQUIRED`（終了コード `2`）: `--project` 省略時にプロジェクトを自動解決できない
  - `CONFIRMATION_REQUIRED`（終了コード `2`）: `project delete` で `--yes` が無い
  - `NOT_FOUND`（終了コード `3`）: 指定されたプロジェクト・タスク・関連リンクが存在しない
  - `CONFLICT`（終了コード `1`）: プロジェクト名重複、リポジトリ重複（同一・他プロジェクトに既に所属）、プロジェクト外リポジトリの Issue / PR 紐づけ（ADR-0004）、既に別 Issue / PR が紐づいている（`--replace` なし）、同じ Issue / PR に別の未完了タスクあり、関連リンク上限（5 件）超過
  - `BLOCKED`（終了コード `1`）: 未完了タスクがあるためリポジトリを外せない・プロジェクトを削除できない
  - `ALREADY_COMPLETED`（終了コード `1`）: 既に完了済みのタスクに対する編集・完了操作
  - `CONFIG_ERROR`（終了コード `1`）: `config.json` の読み込みエラーによりプロジェクトの作成・変更・削除が拒否された
  - `GH_ERROR`（終了コード `1`）: `gh` によるリポジトリ存在確認の失敗
  - `DB_ERROR`（終了コード `1`）: DB の移行失敗・ステージ不一致（ADR-0034）・DB アクセスエラー
  - `APP_NOT_RUNNING`（終了コード `1`）: `naniyaru reload` で起動中のアプリに接続できない

### プロジェクトの指定と自動解決

`<project>` 引数または `--project <id|name>` オプションでの解決規則:

1. プロジェクト名が完全一致するプロジェクトがあればそれを選ぶ
2. 該当せず、値が正の整数文字列（`/^[1-9]\d*$/`）ならプロジェクト ID が一致するものを選ぶ
3. どちらも無ければ `NOT_FOUND`（終了コード `3`）

`--project` が省略された場合の自動解決順序（`task list` / `task create` / `project show` 等）:

1. 環境変数 `NANIYARU_PROJECT` が設定されていれば上記の規則で解決する（見つからなければ `NOT_FOUND`）
2. カレントディレクトリで `git remote` を実行し、`origin` を優先・無ければ他の remote を名前順に見て、URL（`https://github.com/owner/repo(.git)`、`git@github.com:owner/repo(.git)`、`ssh://git@github.com/owner/repo(.git)`）から `owner/repo` を抽出し、そのリポジトリが属するプロジェクト（大文字小文字無視、ADR-0017 により一意）を選ぶ
3. DB に登録されているプロジェクトがちょうど 1 件ならそれを選ぶ
4. 解決できなければ `PROJECT_REQUIRED`（終了コード `2`）を返し、`hint` に利用可能なプロジェクト一覧を含める

### DB 初期化と `config.json` の扱い

- コマンド実行時（`--help`・`--version`・`status`・`--project` なしの `reload` を除く）は `<data-dir>/naniyaru.db` を `openDatabase` で開き、`stages` テーブルとコードのステージ一覧を突き合わせる（ADR-0034。不一致なら `DB_ERROR` で終了コード `1`）。`reload --project <id|name>` は対象プロジェクト解決のため DB を開く（見つからなければ `NOT_FOUND`）。`status` は DB ファイルが存在しない場合に新規作成せず `dbExists: false`・`detectedProject: null` を返す（存在する場合のみ開いて自動解決を試みる）。
- プロジェクトの作成・改名・リポジトリ追加・リポジトリ削除・削除では、`loadConfig(<data-dir>, null)` で `config.json` を確認する。読み込みに失敗していれば `CONFIG_ERROR`（終了コード `1`）で拒否する（ADR-0014・D9）。なお CLI からは `config.repos` の自動取り込み（`importConfigRepos`）は行わない（初回取り込みはアプリ起動時の責務のままにする）。

### サブコマンド一覧

#### 1. プロジェクト（`project`）

`ProjectSummary`:
```json
{
  "id": 1,
  "name": "naniyaru",
  "repos": ["owner/name"],
  "taskCounts": { "open": 2, "done": 1 }
}
```

- `naniyaru project list`
  - 全プロジェクトを ID 順に返す。`data`: `{ projects: ProjectSummary[] }`
- `naniyaru project show [<project>]`
  - 指定（または自動解決した）プロジェクトの詳細を返す。`data`: `{ project: ProjectSummary }`
- `naniyaru project create <name> [--repo <repo>...]`
  - 新規プロジェクトを作成する。`--repo` は複数回指定可（`owner/name` または GitHub URL。ADR-0032）。
  - `config.json` 確認（D9）、プロジェクト名検証（trim 後 1〜50 文字、重複不可・大文字小文字区別。ADR-0016）、リポジトリ形式・他プロジェクト所属チェック（ADR-0017）、`gh` での存在確認（ADR-0018）を行い、1 件でも失敗すれば作成しない。保存時のリポジトリ表記は `gh` が返した `nameWithOwner` に揃える。
  - `data`: `{ project: ProjectSummary, notified: boolean }`
- `naniyaru project rename <project> <new-name>`
  - `config.json` 確認（D9）のうえ、プロジェクト名を変更する（ADR-0016）。
  - `data`: `{ project: ProjectSummary, notified: boolean }`
- `naniyaru project add-repo <project> <repo>`
  - `config.json` 確認（D9）、形式・重複チェック、`gh` 存在確認のうえリポジトリを追加する（ADR-0017・ADR-0018・ADR-0032）。
  - `data`: `{ project: ProjectSummary, repo: string, notified: boolean }`
- `naniyaru project remove-repo <project> <repo>`
  - `config.json` 確認（D9）のうえリポジトリを外す。入力は `owner/name` と GitHub URL の両方を受け付け、大文字小文字を区別せず照合する（ADR-0032・ADR-0038）。未完了タスクが紐づいていれば `BLOCKED`（終了コード `1`）で拒否する（ADR-0019）。プロジェクトに無いリポジトリなら `NOT_FOUND`（終了コード `3`）。
  - `data`: `{ project: ProjectSummary, repo: string, notified: boolean }`
- `naniyaru project delete <project> [--yes]`
  - `config.json` 確認（D9）。存在しなければ `NOT_FOUND`（`3`）、未完了タスクがあれば `BLOCKED`（`1`）。
  - `--yes` が無ければ `CONFIRMATION_REQUIRED`（`2`）を返し、`message` / `hint` にプロジェクト名・完了済みタスク件数・`--yes` を付けて再実行する案内を含める（D8・ADR-0020）。
  - `--yes` があればアーカイブして名前とリポジトリを解放する。
  - `data`: `{ archivedProjectId: number, name: string, archivedDoneTasks: number, notified: boolean }`

#### 2. タスク（`task`）

タスク ID は DB 全体で一意のため、`<id>` を取る操作は `--project` なしで実行できる（`--project` を明示した場合は、そのタスクが指定プロジェクトに属していないと `NOT_FOUND` を返す）。

`TaskDetail`:
```json
{
  "id": 1,
  "projectId": 1,
  "projectName": "naniyaru",
  "title": "CLI を実装する",
  "stage": "inProgress",
  "lastComputedStage": null,
  "memo": "",
  "issue": { "repo": "owner/name", "number": 9 },
  "pr": null,
  "urls": [{ "id": 1, "url": "https://example.com", "label": "設計" }],
  "createdAt": "2026-12-20T00:00:00.000Z",
  "doneAt": null
}
```

- `naniyaru task list [--project <id|name>] [--all-projects] [--stage <stage>] [--issue <ref>] [--pr <ref>] [--include-done]`
  - タスク一覧を ID 順で返す。`data`: `{ tasks: TaskDetail[] }`
  - 既定では解決したプロジェクトの未完了タスクのみ。
  - `--all-projects` で全プロジェクトを対象にする（`--project` と併用すると `INVALID_ARGUMENT`）。
  - `--stage <stage>` でステージ絞り込み（5 値以外は `INVALID_ARGUMENT`）。
  - `--issue <ref>` / `--pr <ref>` で紐づけ済みの Issue / PR による絞り込み（`owner/repo#123` または GitHub Issue/PR URL、大文字小文字無視）。
  - `--include-done` で完了済みタスク（`done_at IS NOT NULL`）も含める。
- `naniyaru task show <id> [--project <id|name>]`
  - タスク 1 件の詳細を返す（完了済みタスクも参照可）。`data`: `{ task: TaskDetail }`
- `naniyaru task create <title> [--project <id|name>] [--stage <stage>] [--issue <ref>] [--pr <ref>] [--memo <text>] [--memo-stdin]`
  - タスクを作成する。タイトルは trim 後 1〜200 文字。既定ステージは `ready`（`--stage` 指定時はそのステージ）。
  - `--memo` と `--memo-stdin` の併用は `INVALID_ARGUMENT`。メモは 20,000 文字以内。
  - `--issue` / `--pr` はプロジェクト所属リポジトリ・形式・重複制約（ADR-0002・ADR-0003・ADR-0004）を検証し、保存するリポジトリ表記はプロジェクトに登録された表記に揃える。
  - 作成とすべてのオプション設定は 1 つのトランザクションで行い、いずれかが失敗すればタスクを作成しない。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task rename <id> <title> [--project <id|name>]`
  - 未完了タスクのタイトルを変更する（trim 後 1〜200 文字）。完了済みなら `ALREADY_COMPLETED`。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task stage <id> <stage> [--project <id|name>]`
  - 未完了タスクのステージを手動変更する（`waiting` | `ready` | `assigned` | `inProgress` | `mergeWait`）。完了済みなら `ALREADY_COMPLETED`。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task memo <id> [<text>] [--append] [--clear] [--stdin] [--project <id|name>]`
  - 未完了タスクのメモを更新する。完了済みなら `ALREADY_COMPLETED`。
  - `<text>`・`--stdin`・`--clear` のいずれか 1 つが必須（複数同時指定や、`--clear` と `--append` の併用は `INVALID_ARGUMENT`）。
  - `--append` 指定時は既存メモが空ならそのまま、空でなければ `\n` を挟んで末尾に追記する。
  - 結果が 20,000 文字を超える場合は `INVALID_ARGUMENT` で拒否する。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task link-issue <id> <ref> [--replace] [--project <id|name>]`
  - 未完了タスクに Issue を紐づける（ADR-0002・ADR-0003・ADR-0004）。保存するリポジトリ表記はプロジェクトに登録された表記に揃える。完了済みなら `ALREADY_COMPLETED`。
  - 既に別の Issue が紐づいている場合、既定では `CONFLICT` で拒否する（`--replace` 指定時のみ 1 トランザクションで外してから付け替える。なお同じ Issue を指定した場合、`--replace` があればそのまま成功、無ければ `CONFLICT`）。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task unlink-issue <id> [--project <id|name>]`
  - 未完了タスクの Issue 紐づけを外す（既に未紐づけでも冪等に成功）。完了済みなら `ALREADY_COMPLETED`。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task link-pr <id> <ref> [--replace] [--project <id|name>]`
  - 未完了タスクに PR を紐づける（ADR-0002・ADR-0003・ADR-0004）。保存表記・`--replace`・エラーの扱いは `link-issue` と同じ。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task unlink-pr <id> [--project <id|name>]`
  - 未完了タスクの PR 紐づけを外す（既に未紐づけでも冪等に成功）。完了済みなら `ALREADY_COMPLETED`。
  - `data`: `{ task: TaskDetail, notified: boolean }`
- `naniyaru task complete <id> [--project <id|name>]`
  - 未完了タスクを完了にする（ADR-0009）。既に完了済みなら `ALREADY_COMPLETED`（終了コード `1`）。
  - `data`: `{ task: TaskDetail, notified: boolean }`

#### 3. 関連リンク（`task url`、D7）

#18 で確定した受け付け条件・制約と一致させる:
- 1 タスクあたり最大 5 件（6 件目の追加は `CONFLICT`）
- URL: 前後の空白を除いたうえで、`new URL` で解釈でき、プロトコルが `https:` で、2,000 文字以内（違反は `INVALID_ARGUMENT`）。GitHub の Issue / PR URL や同一 URL の重複も受け付ける
- ラベル: 任意。前後の空白を除いて 0〜100 文字（違反は `INVALID_ARGUMENT`）。空なら空文字で保存する
- 追加・編集・削除は未完了タスクのみ対象（完了済みタスクなら `ALREADY_COMPLETED`）

サブコマンド:
- `naniyaru task url list <task-id> [--project <id|name>]`
  - タスクの関連リンクを追加順で返す（完了済みタスクも参照可）。`data`: `{ taskId: number, urls: TaskUrlRecord[] }`
- `naniyaru task url add <task-id> <url> [--label <label>] [--project <id|name>]`
  - 未完了タスクに関連リンクを追加する。`data`: `{ taskId: number, url: TaskUrlRecord, urls: TaskUrlRecord[], notified: boolean }`
- `naniyaru task url update <task-id> <url-id> [--url <url>] [--label <label>] [--project <id|name>]`
  - 未完了タスクの関連リンクを更新する（`--url`・`--label` の少なくとも一方が必須。両方無ければ `INVALID_ARGUMENT`）。
  - `<url-id>` がそのタスクに存在しない（または別タスクのもの）場合は `NOT_FOUND`（終了コード `3`）で何も変えない。
  - `data`: `{ taskId: number, url: TaskUrlRecord, urls: TaskUrlRecord[], notified: boolean }`
- `naniyaru task url remove <task-id> <url-id> [--project <id|name>]`
  - 未完了タスクの関連リンクを削除する。
  - タスクが存在し未完了であれば、`<url-id>` が存在しない（または別タスクのもの）場合も何も消さずに成功（終了コード `0`）とする（#18 D11 と一致）。
  - `data`: `{ taskId: number, removedUrlId: number, urls: TaskUrlRecord[], notified: boolean }`

#### 4. アプリ連携・状態確認

- `naniyaru reload [--refresh] [--project <id|name>]`
  - 起動中の Electron アプリ（`<data-dir>/naniyaru.sock`）へリロードを要求する。
  - `--project` 指定時は対象プロジェクトのみ、`--refresh` 指定時は GitHub からの再取得も要求する。
  - アプリが起動していない・接続できない場合は `APP_NOT_RUNNING`（終了コード `1`）を返す。接続できたがアプリ側でリロード処理が失敗・タイムアウトした場合は未起動向けのヒントを出さず、リロード失敗理由を返す（終了コード `1`）。
  - `data`: `{ reloaded: true, refreshed: boolean, projectIds: number[] | null }`
- `naniyaru status`
  - 実行環境の確認情報を返す:
    ```json
    {
      "dataDir": "/path/to/data",
      "dbPath": "/path/to/data/naniyaru.db",
      "dbExists": true,
      "configOk": true,
      "configError": null,
      "appRunning": false,
      "detectedProject": { "id": 1, "name": "naniyaru" }
    }
    ```
  - `detectedProject` は自動解決できた場合のみ `{ id, name }`、解決できなければ `null`（エラーにしない）。

### アプリ側のリロード機構（Unix ドメインソケット、D3・D6）

- 起動中の Electron メインプロセスは `<userData>/naniyaru.sock` で Unix ドメインソケットサーバーを起動する（起動前に古いソケットファイルが残っていれば安全に掃除し、作成後に権限を `0600` に設定する。終了時にソケットファイルを削除する）。
- プロトコルは 1 接続 1 行の JSON（NDJSON）:
  - リクエスト:
    ```json
    {
      "kind": "reload",
      "projectIds": [1],
      "refreshProjectIds": [1],
      "refreshAll": false,
      "suppressReady": [{ "projectId": 1, "op": { "kind": "create", "id": 10 } }],
      "suppressLinkTaskIds": [{ "projectId": 1, "taskId": 10 }]
    }
    ```
    （`projectIds` 省略時は全プロジェクト対象。`--project` なしの `naniyaru reload --refresh` では `refreshAll: true` を送る）
  - レスポンス: `{ "ok": true }` または `{ "ok": false, "message": "..." }`（不正 JSON やハンドラ例外時も `{ "ok": false, "message": "..." }` を返す）
- アプリ側のリロード処理:
  1. DB から最新のプロジェクト一覧を取得し、増えたプロジェクトのランタイムを追加する（ウィンドウは自動で開かず、メニューに追加される）。消えた（アーカイブされた）プロジェクトのランタイムとウィンドウを破棄する
  2. 名前が変わったプロジェクトのウィンドウタイトルと `windowContext` を更新し、トレイ・アプリメニューを再構築する
  3. `suppressReady`・`suppressLinkTaskIds` を適用して通知抑止（ADR-0045）を反映する
  4. 対象プロジェクト（または全プロジェクト）のボードを再構成してウィンドウとトレイタイトルを更新する（`publishProject`）
  5. `refreshAll: true` なら現存する全プロジェクト、それ以外は `refreshProjectIds` に含まれる現存プロジェクトについて `requestRefresh` を実行する（リポジトリ追加・削除、Issue / PR 紐づけ変更、または `reload --refresh` 指定時）
- CLI の書き込み系コマンドは、DB 書き込み成功後（`--no-notify` が無ければ）ソケットへ接続を試みる（短いタイムアウト、例: 1,000 ms）。接続できれば `notified: true`、未起動・接続不可なら失敗にせず `notified: false` を返す。各コマンドが送るリクエスト内容は次のとおり:
  - `task create`: `projectIds: [projectId]`。作成時ステージが `ready`（既定含む）のとき `suppressReady: [{ projectId, op: { kind: 'create', id } }]`、`--issue` 指定ありのとき `suppressLinkTaskIds: [{ projectId, taskId: id }]`、`--issue` または `--pr` 指定ありのとき `refreshProjectIds: [projectId]`
  - `task stage`: `projectIds: [projectId]`。遷移先が `ready` のときのみ `suppressReady: [{ projectId, op: { kind: 'setStage', id, stage: 'ready' } }]` を送る（`ready` 以外では `suppressReady` を送らない）
  - `task link-issue`: `projectIds: [projectId]`、`refreshProjectIds: [projectId]`、`suppressLinkTaskIds: [{ projectId, taskId: id }]`
  - `task unlink-issue` / `task link-pr` / `task unlink-pr` / `project add-repo` / `project remove-repo`: `projectIds: [projectId]`、`refreshProjectIds: [projectId]`
  - `project create`: `projectIds: [projectId]`。リポジトリが 1 件以上あれば `refreshProjectIds: [projectId]`
  - その他の書き込み（`task rename` / `task memo` / `task complete` / `task url *` / `project rename` / `project delete`）: 該当 `projectIds`（`project delete` は `projectIds` 省略で全体反映）を送り、`refreshProjectIds`・通知抑止は送らない

### テストが依存するコードの契約

受け入れテストが外から観測できる入口として、次の名前と形を固定する。中の作りは実装に任せる。

- `src/cli/run.ts` の `runCli(options: CliRunOptions): Promise<CliRunResult>`
  - `CliRunOptions = { argv: string[]; env?: Record<string, string | undefined>; cwd?: string; stdin?: string }`
  - `CliRunResult = { exitCode: number; stdout: string; stderr: string }`
  - `options.env`（`PATH` を含む）と `options.cwd` は、外部コマンド（`gh`・`git`）の検索・実行にもそのまま引き継ぐ（`process.env` に依存しない）
  - CLI 本体のエントリ（`src/cli/index.ts` → `out/cli/index.js`）は `process.argv.slice(2)`・`process.env`・`process.cwd()`・標準入力を `runCli` に渡して実行し、stdout / stderr に書き出して `exitCode` で終了する
- `src/main/reloadServer.ts` の `startReloadServer(socketPath: string, onReload: (req: ReloadRequest) => Promise<void> | void): Promise<ReloadServer>`
  - `ReloadServer = { socketPath: string; close(): Promise<void> }`
  - `ReloadRequest`:
    ```ts
    export interface ReloadSuppressReady {
      projectId: number;
      op: ReadyNoticeOp; // { kind: 'create'; id: number } | { kind: 'setStage'; id: number; stage: Stage }
    }
    export interface ReloadSuppressLink {
      projectId: number;
      taskId: number;
    }
    export interface ReloadRequest {
      kind: 'reload';
      projectIds?: number[];
      refreshProjectIds?: number[];
      refreshAll?: boolean;
      suppressReady?: ReloadSuppressReady[];
      suppressLinkTaskIds?: ReloadSuppressLink[];
    }
    ```
- `src/main/reloadHandler.ts` の `applyReload(req: ReloadRequest, deps: ReloadHandlerDeps): void`
  - アプリ側のリロード処理（手順 1〜5）を担うハンドラ。DB 上の現存プロジェクト一覧（`listProjects()`）と `knownProjectIds()` を突き合わせ、(1) 新設には `ensureRuntime`、削除済みには `removeProject`、(2) 現存する全プロジェクトに対して `syncProjectName` と常に `rebuildMenusAndTray`、(3) 現存プロジェクトへの `suppressReadyNotice`・`suppressLinkNotice`、(4) `publishProject`（`projectIds` 省略時は現存する全プロジェクト、指定時は現存するもののみ）、(5) `requestRefresh`（`refreshAll: true` なら現存する全プロジェクト、それ以外は `refreshProjectIds` のうち現存するもののみ）の順に実行する。`ReloadHandlerDeps` の形:
    ```ts
    export interface ReloadHandlerDeps {
      listProjects(): readonly { id: number; name: string }[];
      knownProjectIds(): readonly number[];
      ensureRuntime(projectId: number): void;
      removeProject(projectId: number): void;
      syncProjectName(projectId: number, name: string): void;
      rebuildMenusAndTray(): void;
      suppressReadyNotice(projectId: number, op: ReadyNoticeOp): void;
      suppressLinkNotice(projectId: number, taskId: number): void;
      publishProject(projectId: number): void;
      requestRefresh(projectId: number): void;
    }
    ```
- `src/main/db.ts` の `TaskStore` に #18 と同じ関連リンク操作を追加する:
  - `TaskRecord` に `urls: TaskUrlRecord[]`（`TaskUrlRecord = { id: number; url: string; label: string }`、追加順）を追加する
  - `addUrl(projectId: number, taskId: number, url: string, label: string): LinkResult`
  - `updateUrl(projectId: number, taskId: number, urlId: number, url: string, label: string): LinkResult`
  - `removeUrl(projectId: number, taskId: number, urlId: number): LinkResult`
- ビルド・同梱の契約:
  - `npm run build` で `out/cli/index.js` が生成される
  - `package.json` に `cli` スクリプトがあり、開発時に `npm run cli -- ...` で CLI を実行できる
  - `.app` 向けラッパースクリプト `resources/cli/naniyaru`（実行権限あり）を置き、`electron-builder.yml` の `extraResources` で `Contents/Resources/cli/naniyaru` に配置する

## 決定事項

| ID | 決定日 | 内容 | 理由 |
|---|---|---|---|
| D1 | 2026-12-20 | CLI の対象操作は、参照系（プロジェクト・タスク）・タスク操作全般・関連リンク操作・プロジェクト管理の全操作とする | ユーザーの指示（「概ね良さそう 全部作っちゃおう」） |
| D2 | 2026-12-20 | CLI はローカル SQLite DB を直接読み書きする。GitHub の Issue / PR / 依存関係の状態取得は既存の `gh` コマンドに任せ、CLI には持たせない（ただしプロジェクト作成・リポジトリ追加時の `gh` 存在確認は既存仕様 ADR-0018 に従う） | ユーザーの指示（ローカル DB 直接操作、GitHub 取得は `gh` でよい）。アプリ未起動でも動作させるため |
| D3 | 2026-12-20 | ローカル DB への変更を起動中の Electron アプリへ即時反映させるためのリロード機構（アプリ側への通知・リロード CLI）を用意する | ユーザーの指示。DB 直接書き込みだけでは起動中アプリのメモリ状態・画面に即時反映されないため |
| D4 | 2026-12-20 | AI エージェント向けの使い勝手（既定 JSON 出力、構造化エラーと終了コード、`git remote` 等からのプロジェクト自動解決、1 コマンドでの属性指定など）を CLI 契約として設計する | ユーザーの指示（AI エージェントの都合に合わせて設計してほしい） |
| D5 | 2026-12-20 | `.app` に CLI バンドルと薄いラッパースクリプトを同梱し、`ELECTRON_RUN_AS_NODE=1` で `.app` 内の Electron バイナリから実行する。開発時は `npm run cli` で実行する | U1 の回答（選択肢 A）。システム Node.js との `better-sqlite3` ABI 不一致を防ぎ、`.app` の自動アップデートに CLI も追従させるため |
| D6 | 2026-12-20 | 書き込み系コマンド成功時に起動中の Electron アプリへ自動で Unix ドメインソケット経由のリロード通知を送る（未起動でも失敗にせず `notified: false`）。加えて明示的な `naniyaru reload [--refresh]` と `--no-notify` を用意する | U2 の回答（選択肢 A）。AI エージェントのリロード呼び忘れを防ぎつつ、明示的な再取得・通知抑止もできるようにするため |
| D7 | 2026-12-20 | CLI の関連リンク操作（`task url add / update / remove / list`）は、#18 の確定済み仕様（最大 5 件、`https:` のみ、URL 2,000 文字以内、ラベル任意 0〜100 文字、重複・GitHub URL 許可、存在しない ID の削除は成功扱い・編集は失敗）に揃えて実装する | U3 の回答（選択肢 A）。アプリ画面と仕様を完全に一致させ、#18 とのマージ時の衝突も抑えるため |
| D8 | 2026-12-20 | `naniyaru project delete` は誤操作防止のため `--yes` フラグを必須にする（未指定時はプロジェクト名・完了済みタスク件数と案内を返して終了コード `2`）。`task complete` はフラグなしで実行可能とする | U4 の回答（選択肢 A）。非対話 CLI でプロジェクト削除の誤操作を防ぎ、日常操作のタスク完了は簡潔に保つため |
| D9 | 2026-12-20 | CLI でも `loadConfig` で `config.json` を確認し、読み込みに失敗している間はプロジェクトの作成・変更・削除を拒否する（参照操作とタスク操作は実行可能） | U5 の回答（選択肢 A）。ADR-0014 の不変条件を CLI 経由でも守るため |

## 未決事項

なし
