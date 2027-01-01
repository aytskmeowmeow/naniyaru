# naniyaru

GitHub の Issue / PR から「次にやること・マージできるもの」を一目で見る、個人用の macOS メニューバーアプリです。

- GitHub 連携には `gh` CLI（`gh auth login` 済みの認証）を使います。アプリ側ではトークンを扱いません
- タスク・メモ・プロジェクトはローカル（`~/Library/Application Support/naniyaru/naniyaru.db`）に保存されます
- ターミナルや AI エージェントから使える CLI（`naniyaru` コマンド）を同梱しています

## 前提環境

- macOS（Apple Silicon / arm64）
- GitHub CLI（`gh`）がインストール済みで、認証済みであること

```bash
gh auth status
```

## インストール

```bash
gh release download --repo aytskmeowmeow/naniyaru --pattern 'naniyaru-mac-arm64.zip' --dir /tmp/naniyaru
ditto -x -k /tmp/naniyaru/naniyaru-mac-arm64.zip /Applications
open /Applications/naniyaru.app
```

ブラウザでダウンロードした zip は quarantine 属性が付き、署名の無いアプリとして Gatekeeper に止められます。`gh` でダウンロードすると付きません。

ウィンドウを開いている間だけ Dock とアプリメニューが表示されます。ウィンドウをすべて閉じると、メニューバーにだけ常駐します。

## 基本的な使い方

### メニューバーとショートカット

- メニューバーの「着手 N」は、全プロジェクトの「着手前」のタスク件数の合計です（「バックログ」と、[ブロック中](#依存関係とブロック)のタスクは含みません）
- GitHub からの取得失敗や `config.json` の読み込み失敗があるときは「着手 !」と表示されます（警告だけでは「着手 !」になりません）
- メニューバーの項目を左クリックするか、グローバルショートカット（既定 `Cmd+Shift+T`）を押すと、最後に開いたウィンドウを開閉します
- 右クリックメニューから、プロジェクト一覧・「新しいプロジェクト…」・「今すぐ更新」（全プロジェクト）・アップデート操作・「終了」を選べます
- ウィンドウ表示中はアプリメニューから以下のショートカットが使えます:
  - `⌘,` — プロジェクト設定…
  - `⌘N` — 新しいプロジェクト…
  - `⌘R` — 今すぐ更新（前面のプロジェクトのみ）

### プロジェクト

- 1 ウィンドウ = 1 プロジェクトです。ウィンドウ上部の見出しにプロジェクト名が表示されます
- 起動時は、前回表示していたウィンドウを開き直します
- プロジェクトが 0 件のときは、起動時に作成画面が開きます
- リポジトリの入力は `owner/name` と `https://github.com/owner/name` の両方に対応しています（末尾の `/` や `.git`、`/issues` などは取り除かれます）。`gh` で存在を確認できないリポジトリは追加できません
- 1 つのリポジトリは 1 つのプロジェクトにのみ所属できます
- 「プロジェクト設定…」で、プロジェクト名の変更（前後の空白を除いて 1〜50 文字・重複不可・大文字小文字を区別）、リポジトリの追加・削除、プロジェクトの削除ができます
  - 未完了のタスクが紐づいているリポジトリは外せず、未完了のタスクがあるプロジェクトは削除できません
  - 削除はアーカイブ扱いです。タスクのデータは残り、プロジェクト名とリポジトリは再利用できます
- `config.json` の読み込みに失敗している間は、プロジェクトの作成・変更・削除はできません

### タスクと編集

- ボードにはタスクのカードだけが並びます。リポジトリの Issue / PR はそのまま並ばず、タスクに紐づけると、そのタスクのカードに Issue / PR の情報（ステージ・担当者・PR 状況など）が載ります
- カード本体は表示専用です。各カードの「編集」ボタンから開く編集モーダルで以下を操作できます（モーダル内の入力欄の外で Esc を押すと閉じます）:
  - タイトルの変更
  - ステージの手動変更
  - Issue / PR の紐づけ・解除（1 タスクにつき Issue・PR それぞれ 0〜1 件。そのプロジェクトのリポジトリのものだけ紐づけられ、Issue と PR は別々のリポジトリでも構いません）
  - メモの編集（メモはタスク固有で、Issue を紐づけ・付け替えても変わりません。`https://` の URL はリンクになり既定ブラウザで開きます）
  - [依存関係](#依存関係とブロック)の登録・解除（このタスクが待つ相手を、同じプロジェクトのタスクから選びます）
  - 関連リンクの追加・編集・削除（1 タスクにつき最大 5 件、`https://` のみ、ラベルは任意で空ならホスト名を表示。GitHub の URL や重複 URL も表示用リンクとして登録できます）
  - タスクの完了（手動で「完了」にしたときだけ完了します。完了できる状態になるとカードに「完了にできます」と表示されます。「リリース待ち」の列にあるカードには、代わりに「リリースしたら完了にしてください」と表示されます）
- 紐づけた PR は、merged や closed になってもカードに表示し続けます
- 編集モーダルを閉じると関連リンクの入力途中の内容は破棄されます。編集中のタスクがボードから消えた場合はモーダルが閉じ、トーストで通知されます

### 依存関係とブロック

- タスクには、待っている相手のタスクを何件でも登録できます。自分自身・別のプロジェクトのタスク・登録済みの相手・循環になる相手は登録できません。完了済みのタスクも相手にできます
- 相手に「リリース待ち」でも完了でもないタスクが 1 件でもあれば、そのタスクはブロック中です。相手が「リリース待ち」から前の列に戻ると、またブロック中になります
- 相手を完了にしたりステージを変えたりしても、依存関係は消えません。外すには編集モーダルの「外す」か `task remove-dependency` を使います
- ブロック中のカードはグレーになり、「ブロック中」のバッジが出ます。リンク・ボタン・ドラッグは通常どおり使え、ステージの変更と完了もできます
- 「着手 N」と「着手可能になりました」の通知は、「着手前」にあってブロック中でないタスクだけが対象です。自分の操作（依存関係の解除、相手の完了やステージの手動変更など）でブロックが外れたときは通知しません

## ボードのステージ

紐づいた Issue / PR の状態と作業中ラベルから、タスクのステージを自動計算します。
紐づけた Issue が open の間の優先順位は **マージ待ち > 作業中 > 着手前** です。担当者の有無は判定に使いません。
紐づけた Issue が closed、または Issue を紐づけていないタスクは、紐づけた PR が open ならマージ待ち、merged ならリリース待ちになります。

| ステージ     | 条件                                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| バックログ   | 何を作るかが決まっていないタスク。自動計算ではこの列に移さず、新しいタスクはここに作られます                                                               |
| 着手前       | 紐づけた Issue が open で、open の PR なし・作業中ラベルなし                                                                                               |
| 作業中       | 紐づけた Issue が open で、作業中ラベル（既定 `"in progress"`）があり、open の PR なし                                                                     |
| マージ待ち   | タスクに紐づけた open の PR、または紐づけた Issue を `Closes #n` で参照する open の PR がある。マージ可能（CI 通過・承認済み・コンフリクトなし）を上に表示 |
| リリース待ち | タスクに紐づけた PR が merged で、紐づけた Issue が closed（または Issue なし）。リリースは検知しないので、リリースしたら手動で完了にします                |

- ステージは手動でも 5 列から選べますが、GitHub の状況から計算したステージが変わったときは自動で上書きされます
- ただし「バックログ」のタスクは、計算ステージが「着手前」の間は動かさず、警告も出しません（「作業中」「マージ待ち」「リリース待ち」に変わったときは移します）
- Issue のインポートで作るタスクは、PR や作業中ラベルがあれば「マージ待ち」「作業中」に、それ以外は「バックログ」に入ります
- 手動で設定したステージが計算ステージと異なる間は、カードに警告が表示され、画面上部のエラー欄にも件数が表示されます
- 紐づけた Issue / PR の状態が取得できず分からない間は、ステージを自動で動かしません
- マージ可能の判定は厳密で、CI 通過・レビュー承認済み・コンフリクトなしをすべて満たすときだけです。CI なし・レビュー不要のリポジトリでは「マージ可能」になりません
- 1 リポジトリあたり open の Issue は新しい順に 100 件まで取得します（超えた場合は画面に注意が表示されます）

## 設定（config.json）

`config.json` は任意です。ファイルが無いときは既定値で動作します。ファイルがあって JSON として読めない場合や値が不正な場合はエラーになります。

置き場所: `~/Library/Application Support/naniyaru/config.json`

```json
{
  "repos": ["owner/name"],
  "labels": {
    "inProgress": "in progress"
  },
  "pollIntervalSec": 900,
  "shortcut": "CommandOrControl+Shift+T",
  "autoUpdate": true
}
```

- `repos`: DB にプロジェクトが 1 件も無いときに 1 回だけ「default」プロジェクトとして取り込みます。以後は読まれず、リポジトリはアプリ内のプロジェクト設定で管理します。省略可。サンプルの `"owner/name"` のまま起動するとそのまま取り込まれるため、書き換えるか項目ごと削除してください
- `labels.inProgress`: 作業中とみなす GitHub ラベル名（全プロジェクト共通）。ファイルが無いときの既定値は `"in progress"` ですが、`config.json` を置く場合は **必須（省略不可）** です
- `pollIntervalSec`: ポーリング間隔の秒数（全プロジェクト共通、省略可、15 以上、既定 `900`）
- `shortcut`: 最後に開いたウィンドウを開閉するグローバルショートカット（全プロジェクト共通、省略可、既定 `"CommandOrControl+Shift+T"`）
- `autoUpdate`（省略可、既定 `true`）: 新しいリリースを自動でダウンロードし、表示中のウィンドウが 0 枚のとき（最小化中は表示中に数える）に入れ替えて再起動します。`false` にすると、通知とメニューからの手動更新だけになります

## CLI（naniyaru コマンド）

AI エージェントやターミナルからローカル DB を直接参照・更新できる CLI を同梱しています。アプリが未起動でも動作し、起動中なら書き込み後にボードへ即時反映されます。

### セットアップ

`.app` に同梱されたラッパーを PATH の通った場所へシンボリックリンクします（`.app` 内のランタイムを使うためシステム Node.js に依存せず、アプリの自動アップデートにも追従します）。

```bash
mkdir -p ~/.local/bin
ln -sf /Applications/naniyaru.app/Contents/Resources/cli/naniyaru ~/.local/bin/naniyaru
naniyaru --version
```

### 基本コマンド

```bash
# 環境・アプリ稼働・自動検出プロジェクトの確認
naniyaru status

# プロジェクト操作
naniyaru project list
naniyaru project show [<project>]
naniyaru project create <name> [--repo <owner/name|url>...]
naniyaru project rename <project> <new-name>
naniyaru project add-repo <project> <repo>
naniyaru project remove-repo <project> <repo>
naniyaru project delete <project> --yes

# タスク操作（--project 省略時は NANIYARU_PROJECT → git remote → 単一プロジェクトの順で自動解決）
naniyaru task list [--project <id|name>] [--all-projects] [--stage <stage>] [--issue <ref>] [--pr <ref>] [--include-done]
naniyaru task show <id>
naniyaru task create <title> [--stage <stage>] [--issue <ref>] [--pr <ref>] [--memo <text> | --memo-stdin]
naniyaru task rename <id> <title>
naniyaru task stage <id> <backlog|ready|inProgress|mergeWait|releaseWait>
naniyaru task memo <id> [<text> | --stdin | --clear] [--append]
naniyaru task link-issue <id> <ref> [--replace]
naniyaru task unlink-issue <id>
naniyaru task link-pr <id> <ref> [--replace]
naniyaru task unlink-pr <id>
naniyaru task add-dependency <id> <相手の id>      # <id> が <相手の id> を待つ
naniyaru task remove-dependency <id> <相手の id>
naniyaru task complete <id>

# 関連リンク（最大 5 件、https:// のみ）
naniyaru task url list <task-id>
naniyaru task url add <task-id> <url> [--label <label>]
naniyaru task url update <task-id> <url-id> [--url <url>] [--label <label>]
naniyaru task url remove <task-id> <url-id>

# 起動中アプリへの明示リロード（--refresh で GitHub からも再取得）
naniyaru reload [--refresh] [--project <id|name>]
```

### 出力形式・共通オプション

- 既定の出力は JSON（成功時は stdout に `{"ok":true,"data":...}`、失敗時は stderr に `{"ok":false,"error":{"code":...,"message":...}}`）。`--format text` または `NANIYARU_FORMAT=text` で人間向けテキスト出力に切り替えられます
- タスクの JSON 出力には、ブロック中かを表す `blocked` と、待っている相手の一覧 `dependencies`（`id`・`title`・`stage`・`doneAt`）が含まれます。text 出力では、一覧はブロック中の行に `blocked` を出し、詳細は `blocked: yes` / `no` と相手を出します
- `task create` で `--stage` を省くと「バックログ」（`backlog`）で作ります。`ready` は「着手前」です
- 終了コード: `0`（成功）、`1`（ドメイン・実行時エラー）、`2`（引数・バリデーション・確認不足・プロジェクト未特定）、`3`（対象が見つからない）
- `--data-dir <path>` / `NANIYARU_DATA_DIR`: DB・`config.json`・ソケットのディレクトリを切り替えられます
- `--no-notify`: 書き込み成功時のアプリ自動リロード通知を抑止します

### AI エージェント用スキル

AI エージェントが `naniyaru` CLI の役割分担やドメイン制約を踏まえて操作できるよう、`.app` にスキルファイル（`SKILL.md`）を同梱しています。各エージェントのスキルディレクトリへディレクトリ単位でシンボリックリンクを作成すると、アプリの自動アップデートにもそのまま追従します。

```bash
# Claude Code の例
mkdir -p ~/.claude/skills
ln -sfn /Applications/naniyaru.app/Contents/Resources/skills/naniyaru ~/.claude/skills/naniyaru

# Antigravity 等の例
mkdir -p ~/.agents/skills
ln -sfn /Applications/naniyaru.app/Contents/Resources/skills/naniyaru ~/.agents/skills/naniyaru
```

## アップデート

アプリが起動 10 秒後と 6 時間ごとに最新リリースを `gh` で確認します。

- 自動（`autoUpdate: true`）: ダウンロードと検証を済ませ、表示中のウィンドウが 0 枚のとき（最小化中は表示中に数える）に入れ替えて再起動します。再起動後は、通常の起動と同じ規則でウィンドウを背面に開き、通知も出します
- 手動: メニューバーを右クリックして「vX.Y.Z をダウンロードして更新」または「アップデートを確認」を選びます
- 入れ替える前に、SHA-256 チェックサム・コード署名・バンドル ID・バージョンを検証します。どれかが合わなければ入れ替えません

## 開発者向け

開発環境のセットアップ・コマンド・設計メモ・リリース手順などは [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。
