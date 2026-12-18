# naniyaru

GitHub の Issue / PR から「次にやること・マージできるもの」を一目で見る、個人用の macOS メニューバーアプリ。

- Electron + TypeScript + React + Vite（electron-vite）
- GitHub 連携は `gh` CLI（`gh auth login` 済みの認証を使う。トークンはアプリで扱わない）
- ローカルメモは better-sqlite3（`~/Library/Application Support/naniyaru/naniyaru.db`）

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
- 別リポジトリの依存は `owner/repo#番号` で表示する。ボード外の Issue は「ボード外 (open)」と表示する
- 循環依存は Tarjan 法で検出し、カードに警告を出す（無限ループしない）
- 状態が分からないブロッカーは、安全側に倒して未完了として扱う
- マージ可能の判定は厳密で、CI が `SUCCESS` かつレビューが `APPROVED` かつ `MERGEABLE` のときだけ。CI なし・レビュー不要のリポジトリでは「マージ可能」にならない

## セットアップ

```bash
gh auth status          # 認証済みであること
npm install             # postinstall で better-sqlite3 を Electron 向けにリビルドする
```

`config.example.json` をコピーして `config.json` を作る。置き場所は次のどちらか（先に見つかった方を使う）。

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

`autoUpdate`（省略時 true）: 新しいリリースを自動でダウンロードし、ウィンドウを閉じているときに入れ替えて再起動する。false にすると、通知とメニューからの手動更新だけになる。

## コマンド

| コマンド                          | 内容                                     |
| --------------------------------- | ---------------------------------------- |
| `npm run dev`                     | 開発起動（ウィンドウも開く）             |
| `npm run build`                   | 型チェック + ESLint + ビルド             |
| `npm test`                        | ユニットテスト（ステージ計算・パーサー） |
| `npm run lint` / `npm run format` | ESLint / Prettier                        |
| `npm run dist`                    | `dist/mac-arm64/naniyaru.app` を作る     |

### .app として使う

1. `npm run dist` で `dist/mac-arm64/naniyaru.app` ができる（個人用のためアドホック署名のみ）
2. `/Applications` などへコピーして起動する。Dock には出ず、メニューバーにだけ常駐する
3. パッケージ版は `~/Library/Application Support/naniyaru/config.json` だけを読む（プロジェクト直下の config.json は読まない）
4. 開発版（`npm run dev`）とは多重起動できない。同時に起動すると後から起動した方が終了する

### インストール（初回のみ）

```bash
gh release download --repo aytskmeowmeow/naniyaru --pattern 'naniyaru-mac-arm64.zip' --dir /tmp/naniyaru
ditto -x -k /tmp/naniyaru/naniyaru-mac-arm64.zip /Applications
open /Applications/naniyaru.app
```

ブラウザでダウンロードした zip は quarantine が付き、署名の無いアプリとして Gatekeeper に止められる。gh でダウンロードすると付かない。

### アップデート

アプリが起動 10 秒後と 6 時間ごとに最新リリースを gh で確認する。

- 自動（`autoUpdate: true`）: ダウンロードと検証を済ませ、ウィンドウが閉じているときに入れ替えて再起動する。再起動後はウィンドウを出さず、通知だけ出す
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
   - メニューバーの項目をクリックするとウィンドウが開閉する。右クリックで「今すぐ更新 / 終了」
   - `Cmd+Shift+T`（`shortcut`）でウィンドウを呼び出せる
3. 依存関係: 対象リポジトリで Issue A に「blocked by B」を設定する（Issue 画面の Relationships）
   - A が「待機」に入り、ブロッカー B の番号・タイトル・ステージが出る
   - B のカードに「このIssueが待たせているタスク: #A」が出る
   - ブロッカーの番号をクリックすると、B のカードへスクロールしてハイライトする
   - B を close すると、次のポーリング（または「今すぐ更新」）で A が「着手可能」に移り、デスクトップ通知が出る
4. 循環: A と B を互いに blocked by にすると、両方のカードに循環依存の警告が出る
5. マージ待ち: Issue を `Closes #n` で参照する PR を作ると「マージ待ち」に入り、ゴール・PR 番号・CI・レビュー・コンフリクトが出る
6. メモ: カードの「＋ メモ」から入力し、欄の外をクリックすると保存され、📝 アイコンが付く
   - `https://` の URL はリンクになり、既定ブラウザで開く（`http://` などはリンクにしない）
   - アプリを再起動してもメモが残っている
7. エラー表示: `config.json` を消す / 壊す、ネットワークを切る、`gh auth logout` すると、画面上部にエラーが出る

## 設計メモ

```
src/
  main/       Electron メインプロセス
    index.ts    トレイ・ウィンドウ・ポーリング・通知・IPC
    gh.ts       gh を execFile（シェルなし）で実行し、エラーを分類する
    ghParse.ts  gh の JSON を型ガードで検証して読む
    fetcher.ts  Issue / PR / 依存関係の取得と、本文パースへのフォールバック
    config.ts   config.json の読み込みと検証
    db.ts       ローカルメモ（issue_notes テーブル）
  preload/    contextBridge で window.naniyaru を公開
  renderer/   React の画面
  shared/     型・純粋関数（ステージ計算・パーサー）とテスト
```

- セキュリティ: `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true`。メインとレンダラーは preload 経由の IPC だけでやり取りし、IPC は送り元を検証する。外部リンクは `https:` だけを `shell.openExternal` で開き、ウィンドウ内の遷移と新規ウィンドウは拒否する
- gh の引数はすべて定数か、検証済みの値を個別の要素として渡す。GraphQL の owner / name は gh の `{owner}` / `{repo}` プレースホルダを使い、値は `GH_REPO` 環境変数で渡す（文字列連結しない）
- メモ DB の中身は GitHub に送らず、ログにも出さない
- 1 リポジトリあたり open の Issue は新しい順に 100 件まで（超えたら画面に注意を出す）
