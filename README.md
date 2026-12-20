# naniyaru

GitHub の Issue / PR から「次にやること・マージできるもの」を一目で見る、個人用の macOS メニューバーアプリ。

- Electron + TypeScript + React + Vite（electron-vite）
- GitHub 連携は `gh` CLI（`gh auth login` 済みの認証を使う。トークンはアプリで扱わない）
- ローカルデータ（メモ・タスク・プロジェクト）は better-sqlite3（`~/Library/Application Support/naniyaru/naniyaru.db`）

## ボードのステージ

ステージはラベルではなく、依存関係と状態から毎回計算する（`src/shared/stage.ts` の純粋関数）。
判定の優先順位は **待機 > マージ待ち > 作業中 > Ready（担当者あり） > 着手可能**。

| ステージ            | 条件                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------- |
| 待機                | open で、未完了のブロッカーが 1 つ以上ある（紐づく PR があってもこちらを優先）              |
| 着手可能            | ブロッカーがすべて closed（またはなし）・担当者なし・inProgress ラベルなし                  |
| Ready（担当者あり） | ブロッカーなし・担当者あり・inProgress ラベルなし                                           |
| 作業中              | inProgress ラベルあり                                                                       |
| マージ待ち          | 紐づく PR（`closingIssuesReferences`）あり。CI 通過・承認済み・コンフリクトなしを上に並べる |

- ブロッカーは GitHub 標準の blocked by / blocking 関係を GraphQL（`blockedBy` / `blocking`）で取得する。取得できないときは本文の `Blocked by #12, owner/repo#3` 行をパースする
- 別リポジトリの依存は `owner/repo#番号` で表示する。プロジェクトのリポジトリの外にある open なブロッカーはエラー扱い（カードに警告、エラー欄に件数、メニューバーの「着手 !」）。closed なら何も出さない
- 循環依存は Tarjan 法で検出し、カードに警告を出す（無限ループしない）
- 状態が分からないブロッカーは、安全側に倒して未完了として扱う
- マージ可能の判定は厳密で、CI が `SUCCESS` かつレビューが `APPROVED` かつ `MERGEABLE` のときだけ。CI なし・レビュー不要のリポジトリでは「マージ可能」にならない

## プロジェクト

プロジェクト単位のボードには、タスクのカードだけが並ぶ。リポジトリの Issue / PR はそのまま並ばず、タスクに紐づけると、そのタスクのカードに Issue の情報（ステージ・ブロッカー・PR など）が載る。

- 1 ウィンドウ = 1 プロジェクト。ウィンドウ上部の見出しがプロジェクト名
- 作成: メニューバーの右クリック「新しいプロジェクト…」、アプリメニューの ⌘N。プロジェクトが 0 件のときは起動時に作成画面が開く
- リポジトリの入力は `owner/name` と `https://github.com/owner/name` の両方（末尾の `/` や `.git`、`/issues` などは取り除く）。gh で存在を確認できないと追加できない
- 「プロジェクト設定」（ウィンドウ上部のボタン、アプリメニューの ⌘,）で名前の変更、リポジトリの追加と外す、プロジェクトの削除ができる
  - 未完了のタスクがあるリポジトリは外せず、未完了のタスクがあるプロジェクトは削除できない
  - 削除はアーカイブ。タスクのデータは残り、名前とリポジトリは再利用できる
- 1 つのリポジトリは 1 つのプロジェクトにだけ入れられる
- タスクに紐づけられるのは、そのプロジェクトのリポジトリの Issue / PR だけ
- メニューバーの「着手 N」は全プロジェクトの合計
- 起動時は、前回表示していたウィンドウを開き直す
- config.json の読み込みに失敗している間は、プロジェクトの作成・変更・削除はできない

## セットアップ

```bash
gh auth status          # 認証済みであること
npm install             # postinstall で better-sqlite3 を Electron 向けにリビルドする
```

config.json は任意。無いときは `config.example.json` と同じ既定値で動く（`repos` は空）。ファイルがあって JSON として読めない・値が不正なときは、エラーになる。

設定を変えるときは `config.example.json` をコピーして `config.json` を作る（既定値のままでよければコピーしなくてよい）。コピーしたら、起動前に `repos` を自分のリポジトリに書き換えるか消す。`owner/name` のまま起動すると、gh の確認なしに「default」プロジェクトへ取り込まれ、プロジェクト設定で外す必要がある。置き場所は次のどちらか（先に見つかった方を使う）。

1. `~/Library/Application Support/naniyaru/config.json`（リポジトリ外。推奨）
2. 開発時のみ: プロジェクト直下の `config.json`（.gitignore 対象）

```json
{
  "repos": ["owner/name"],
  "labels": { "inProgress": "in progress" },
  "pollIntervalSec": 60,
  "shortcut": "CommandOrControl+Shift+T",
  "autoUpdate": true
}
```

- `repos`: DB にプロジェクトが 1 件も無いときに 1 回だけ、「default」プロジェクトとして取り込む。以後は読まない（リポジトリはアプリ内のプロジェクトで管理する）
- `labels` / `pollIntervalSec` / `shortcut` / `autoUpdate`: 全プロジェクト共通
- `autoUpdate`（省略時 true）: 新しいリリースを自動でダウンロードし、表示中のウィンドウが 0 枚のとき（最小化中は表示中に数える）に入れ替えて再起動する。false にすると、通知とメニューからの手動更新だけになる

## コマンド

| コマンド                          | 内容                                                                       |
| --------------------------------- | -------------------------------------------------------------------------- |
| `npm run dev`                     | 開発起動（ウィンドウも開く）                                               |
| `npm run build`                   | 型チェック + ESLint + ビルド（CLI を含む）                                 |
| `npm run cli -- <args...>`        | ビルド済み CLI（`ELECTRON_RUN_AS_NODE=1 electron out/cli/index.js`）を実行 |
| `npm test`                        | ユニットテスト（ステージ計算・パーサー）                                   |
| `npm run lint` / `npm run format` | ESLint / Prettier                                                          |
| `npm run dist`                    | `dist/mac-arm64/naniyaru.app` を作る                                       |

### .app として使う

1. `npm run dist` で `dist/mac-arm64/naniyaru.app` ができる（個人用のためアドホック署名のみ）
2. `/Applications` などへコピーして起動する。ウィンドウを開いている間だけ Dock とアプリメニューが出る。全部閉じると、メニューバーにだけ常駐する
3. パッケージ版は `~/Library/Application Support/naniyaru/config.json` だけを読む（プロジェクト直下の config.json は読まない）
4. 開発版（`npm run dev`）とは多重起動できない。同時に起動すると後から起動した方が終了する

### インストール（初回のみ）

```bash
gh release download --repo aytskmeowmeow/naniyaru --pattern 'naniyaru-mac-arm64.zip' --dir /tmp/naniyaru
ditto -x -k /tmp/naniyaru/naniyaru-mac-arm64.zip /Applications
open /Applications/naniyaru.app
```

ブラウザでダウンロードした zip は quarantine が付き、署名の無いアプリとして Gatekeeper に止められる。gh でダウンロードすると付かない。

### CLI（`naniyaru` コマンド）

AI エージェントやターミナルからローカル DB を直接参照・更新できる CLI を同梱している。Electron アプリが未起動でも動作し、起動中なら書き込み後に Unix ドメインソケット経由でボードへ即時反映する。

#### セットアップ（`.app` 版）

`.app` に同梱されたラッパーを PATH の通った場所へシンボリックリンクする（`.app` 内の Electron ランタイムを `ELECTRON_RUN_AS_NODE=1` で使うため、システム Node.js には依存せず、アプリの自動アップデートにも追従する）。

```bash
mkdir -p ~/.local/bin
ln -sf /Applications/naniyaru.app/Contents/Resources/cli/naniyaru ~/.local/bin/naniyaru
naniyaru --version
```

開発時はビルド後に `npm run cli -- <args...>`（`ELECTRON_RUN_AS_NODE=1` 経由で `out/cli/index.js` を Electron 同梱ランタイムで実行）で実行できる。

#### 基本コマンド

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
naniyaru task list [--project <id|name>] [--all-projects] [--stage <stage>] [--include-done]
naniyaru task show <id>
naniyaru task create <title> [--stage <stage>] [--issue <ref>] [--pr <ref>] [--memo <text> | --memo-stdin]
naniyaru task rename <id> <title>
naniyaru task stage <id> <waiting|ready|assigned|inProgress|mergeWait>
naniyaru task memo <id> [<text> | --stdin | --clear] [--append]
naniyaru task link-issue <id> <ref> [--replace]
naniyaru task unlink-issue <id>
naniyaru task link-pr <id> <ref> [--replace]
naniyaru task unlink-pr <id>
naniyaru task complete <id>

# 関連リンク（最大 5 件、https:// のみ）
naniyaru task url list <task-id>
naniyaru task url add <task-id> <url> [--label <label>]
naniyaru task url update <task-id> <url-id> [--url <url>] [--label <label>]
naniyaru task url remove <task-id> <url-id>

# 起動中アプリへの明示リロード（--refresh で GitHub からも再取得）
naniyaru reload [--refresh] [--project <id|name>]
```

#### 出力形式・共通オプション

- 既定の出力は JSON（成功時は stdout に `{"ok":true,"data":...}`、失敗時は stderr に `{"ok":false,"error":{"code":...,"message":...}}`）。`--format text` または `NANIYARU_FORMAT=text` で人間向けテキスト出力に切り替えられる
- 終了コード: `0`（成功）、`1`（ドメイン・実行時エラー）、`2`（引数・バリデーション・確認不足・プロジェクト未特定）、`3`（対象が見つからない）
- `--data-dir <path>` / `NANIYARU_DATA_DIR`: DB・`config.json`・ソケットのディレクトリを切り替えられる
- `--no-notify`: 書き込み成功時のアプリ自動リロード通知を抑止する

### アップデート

アプリが起動 10 秒後と 6 時間ごとに最新リリースを gh で確認する。

- 自動（`autoUpdate: true`）: ダウンロードと検証を済ませ、表示中のウィンドウが 0 枚のとき（最小化中は表示中に数える）に入れ替えて再起動する。再起動後は、通常の起動と同じ規則でウィンドウを背面に開き、通知も出す
- 手動: メニューバーを右クリックして「vX.Y.Z をダウンロードして更新」または「アップデートを確認」を選ぶ
- 入れ替える前に、SHA-256 チェックサム・コード署名（`codesign --verify`）・バンドル ID・バージョンを検証する。どれかが合わなければ入れ替えない
- 開発版（`npm run dev`）では更新しない

### リリースの手順

```bash
# 1. バージョンだけ上げる（コミットとタグは作らない）
npm version patch --no-git-tag-version

# 2. package.json と package-lock.json をコミットする
#    メッセージは「英語の1行サマリ + 空行 + 日本語の本文」（例: bump version to 0.1.4）
git add package.json package-lock.json
git commit

# 3. タグを作って push する（タグは package.json のバージョンと一致させる）
git tag -a v0.1.4 -m "v0.1.4"
git push origin main v0.1.4
```

`npm version patch` をそのまま使うと、コミットメッセージがバージョン番号だけになるため使わない。タグと package.json のバージョンが一致しないと、ワークフローは失敗する。

`.github/workflows/release.yml` が macOS ランナーでテストとビルドを行い、`naniyaru-mac-arm64.zip` とそのチェックサムを Release に添付する。使う権限は `GITHUB_TOKEN` だけで、secret は不要。

## 動作確認の手順

1. `npm test` が通る（循環依存・ブロッカー closed・別リポジトリのケースを含む）
2. `npm run dev` で起動すると、メニューバーに「着手 N」が出る（N は着手可能の件数）
   - メニューバーの項目をクリックすると、最後に開いたウィンドウが開閉する。右クリックで、プロジェクト一覧・新しいプロジェクト…・今すぐ更新・終了
   - `Cmd+Shift+T`（`shortcut`）でウィンドウを呼び出せる
3. 紐づけ: タスクを作り、対象リポジトリの Issue を紐づける
   - Issue だけのカードはボードに出ない。紐づけたタスクのカードに、Issue の番号（リンク）・担当者・ブロッカー・PR が載る。タスクのステージは Issue の状態から自動で決まる
4. 依存関係: 対象リポジトリで Issue A に「blocked by B」を設定する（Issue 画面の Relationships）。A・B それぞれのタスクを作って Issue を紐づけておく
   - A のタスクが「待機」に入り、ブロッカー B の番号・タイトル・ステージが出る
   - B のタスクのカードに「このIssueが待たせているタスク: #A」が出る
   - ブロッカーの番号をクリックすると、B を紐づけたタスクのカードへスクロールしてハイライトする
   - B を close すると、次のポーリング（または「今すぐ更新」）で A のタスクが「着手可能」に移り、デスクトップ通知が出る
5. 循環: A と B を互いに blocked by にすると、両方のタスクのカードに循環依存の警告が出る
6. マージ待ち: Issue を `Closes #n` で参照する PR を作ると、紐づけたタスクが「マージ待ち」に入り、ゴール・PR 番号・CI・レビュー・コンフリクトが出る
7. メモ: タスクのカードの「＋ メモ」から入力し、欄の外をクリックすると保存され、📝 アイコンが付く（メモはタスクのもの。Issue を紐づけ・付け替えても変わらない）
   - `https://` の URL はリンクになり、既定ブラウザで開く（`http://` などはリンクにしない）
   - アプリを再起動してもメモが残っている
8. エラー表示: `config.json` を壊す、ネットワークを切る、`gh auth logout` すると、画面上部にエラーが出る（`config.json` を消してもエラーにはならず、既定値で動く）

## 設計メモ

```
src/
  main/       Electron メインプロセス
    index.ts    トレイ・ウィンドウ・ポーリング・通知・IPC
    gh.ts       gh を execFile（シェルなし）で実行し、エラーを分類する
    ghParse.ts  gh の JSON を型ガードで検証して読む
    fetcher.ts  Issue / PR / 依存関係の取得と、本文パースへのフォールバック
    config.ts   config.json の読み込みと検証（無いときは既定値）
    windows.ts  プロジェクトごとのウィンドウと作成画面、Dock の出し入れ
    appMenu.ts  アプリメニュー
    db.ts       プロジェクト・タスク（SQLite。タスクがメモを持つ）
  preload/    contextBridge で window.naniyaru を公開
  renderer/   React の画面
  shared/     型・純粋関数（ステージ計算・パーサー）とテスト
```

- セキュリティ: `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true`。メインとレンダラーは preload 経由の IPC だけでやり取りし、IPC は送り元を検証する。外部リンクは `https:` だけを `shell.openExternal` で開き、ウィンドウ内の遷移と新規ウィンドウは拒否する
- gh の引数はすべて定数か、検証済みの値を個別の要素として渡す。GraphQL の owner / name は gh の `{owner}` / `{repo}` プレースホルダを使い、値は `GH_REPO` 環境変数で渡す（文字列連結しない）
- メモ DB の中身は GitHub に送らず、ログにも出さない
- 1 リポジトリあたり open の Issue は新しい順に 100 件まで（超えたら画面に注意を出す）
