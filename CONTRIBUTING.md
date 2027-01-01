# 開発ガイド

利用者向けドキュメントは [README.md](README.md) を参照してください。

- Electron + TypeScript + React + Vite（electron-vite）
- GitHub 連携は `gh` CLI（`gh auth login` 済みの認証を使う。トークンはアプリで扱わない）
- ローカルデータ（プロジェクト・タスク・メモ・関連リンク）は `better-sqlite3`（`~/Library/Application Support/naniyaru/naniyaru.db`）

## 開発環境のセットアップ

```bash
gh auth status          # 認証済みであること
npm install             # postinstall で better-sqlite3 を Electron 向けにリビルドする
```

`config.json` は任意です。無いときは [config.example.json](config.example.json) と同じ既定値で動きます（`repos` は空）。

設定を変えるときは [config.example.json](config.example.json) をコピーして `config.json` を作ります。コピーしたら、起動前に `repos` を自分のリポジトリに書き換えるか消してください。`owner/name` のまま起動すると、`gh` の確認なしに「default」プロジェクトへ取り込まれ、プロジェクト設定で外す必要があります。置き場所は次のどちらか（先に見つかった方を使う）です。

1. `~/Library/Application Support/naniyaru/config.json`（リポジトリ外。推奨）
2. 開発時のみ: プロジェクト直下の `config.json`（`.gitignore` 対象）

## コマンド

| コマンド                   | 内容                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `npm run dev`              | 開発起動（ウィンドウも開く）                                                       |
| `npm run build`            | 型チェック + ESLint + `lint:adr` + アプリ・CLI ビルド                              |
| `npm run build:cli`        | CLI（`out/cli/index.js`）のみビルド                                                |
| `npm run cli -- <args...>` | ビルド済み CLI（`ELECTRON_RUN_AS_NODE=1 electron out/cli/index.js`）を実行         |
| `npm run preview`          | ビルド済みアプリのプレビュー起動（`electron-vite preview`）                        |
| `npm test`                 | テスト実行（Vitest: ユニットテスト・受け入れテスト・lint ルールテスト）            |
| `npm run typecheck`        | TypeScript 型チェック（`tsconfig.node.json` / `tsconfig.web.json`）                |
| `npm run lint`             | ESLint + `lint:adr`（ADR 整合チェック）                                            |
| `npm run lint:adr`         | `scripts/check-adr.mjs` による ADR 整合チェック単体実行                            |
| `npm run format`           | Prettier で整形                                                                    |
| `npm run format:check`     | Prettier のフォーマットチェック                                                    |
| `npm run dist`             | `dist/mac-arm64/naniyaru.app` を作成（ビルド + electron-builder + アドホック署名） |

`postinstall` は `npm install` 時に `better-sqlite3` を Electron 向けにリビルドするライフサイクルフックです。

## .app のビルドと開発版の注意点

1. `npm run dist` で `dist/mac-arm64/naniyaru.app` ができます（個人用のためアドホック署名のみ）
2. `/Applications` などへコピーして起動すると、ウィンドウを開いている間だけ Dock とアプリメニューが出て、全部閉じるとメニューバーにだけ常駐します
3. パッケージ版は `~/Library/Application Support/naniyaru/config.json` だけを読みます（プロジェクト直下の `config.json` は読みません）
4. 開発版（`npm run dev`）とは多重起動できません。同時に起動すると後から起動した方が終了します
5. 開発版（`npm run dev`）では自動アップデートを行いません

## リリースの手順

リリースはリリース用 PR をマージして行います。リリース用 PR は [.github/workflows/release-pr.yml](.github/workflows/release-pr.yml) が自動で作ります。

1. main に PR がマージされると、`release/next` ブランチから `bump version to <version>` というリリース用 PR が作られます。バージョンは main のバージョンの patch を 1 つ上げたものです
2. リリース用 PR が開いている間にほかの PR がマージされると、新しい PR は作られず、同じ PR が main の最新の内容で更新されます（本文の変更の一覧も更新されます）
3. リリース用 PR をマージすると、タグ `v<version>` が作られ、[.github/workflows/release.yml](.github/workflows/release.yml) が macOS ランナーでテストとビルドを行い、`naniyaru-mac-arm64.zip` とそのチェックサム（`naniyaru-mac-arm64.zip.sha256`）を添付した Release を作ります
4. リリースが作られた直後は、新しいリリース用 PR はできません。次に main へ PR がマージされたときに作られます

使う権限は `GITHUB_TOKEN` だけで、secret は不要です。

### 必要なリポジトリ設定

- Settings → Actions → General → Workflow permissions の「Allow GitHub Actions to create and approve pull requests」を有効にする（無効だとリリース用 PR を作れません）
- `release/next` にブランチ保護を付けない（ワークフローが毎回 main から作り直して force push するため）

### minor / major に上げるとき

リリース用 PR のブランチの上でバージョンを上げて push します。push すると、PR のタイトルと本文が新しいバージョンに合わせて自動で直ります（main のバージョン以下を push すると、直さずにワークフローが失敗します）。main にほかの PR がマージされても、PR のバージョンが patch より大きければそのまま保たれます。

```bash
git fetch origin release/next
git switch -C release/next origin/release/next   # 手元に古い release/next があっても、リモートの最新に合わせる
npm version minor --no-git-tag-version   # major なら npm version major
git add package.json package-lock.json
git commit                               # 例: bump version to <version>
git push origin release/next
```

`release/next` はリリース用 PR の更新のたびに main から作り直されるので、バージョン以外の変更はこのブランチに積まないでください（次の更新で消えます）。

### 注意

- 普通の PR で `package.json` のバージョンを変えないでください。main のバージョンの Release が無いと判断され、マージした時点でそのバージョンがリリースされます
- `npm version` は `--no-git-tag-version` を付けて使ってください。付けないと、コミットメッセージがバージョン番号だけのコミットとタグが手元にできます

### 失敗したときの復旧

- **テストやビルドで Release の作成が落ちた**: タグ `v<version>` は作られたまま残ります。一時的な失敗なら、失敗した run を Actions の画面から再実行してください。復旧するまでは、main に PR をマージしてもリリース用 PR は作られず、そのタグでのリリースのやり直しだけが走ります。タグのコミットのままでは直らないときは、タグを消して（`git push origin :refs/tags/v<version>`）、直したコミットを main に入れてください。そのとき、main の先頭に新しくタグが作られます
- **リリース用ブランチの作り直しが拒まれた**（ワークフローが `release/next` を読んだ後に、人が `release/next` に push したとき）: 失敗した run を Actions の画面から再実行してください。新しいバージョンを読み直して作り直します。その後に main の run が成功していれば、再実行は要りません（古い run を再実行しても、main が先に進んでいれば何もせずに終わります）
- **下書きの Release が残った**（アセットのアップロード中に落ちたとき）: `release.yml` は下書きを見つけると失敗します。GitHub の Releases の画面か `gh release delete v<version>` で下書きを消してから、ワークフローを再実行してください
- **リリース用 PR の更新が `release/next` の push で拒まれた**（`GITHUB_TOKEN` には `.github/workflows/` を変える権限が無いため、ワークフローを変える PR が入った後に起こりうる）: リリース用 PR を閉じて `release/next` ブランチを消してください。次に main へ push されると作り直されます
- **手でタグを push してリリースする**: 自動の流れが使えないときは、今までどおりタグを push してもリリースできます。タグは、タグを付けるコミットの `package.json` のバージョンと一致させてください（一致しないとワークフローは失敗します。`<commit>` には普通は main の先頭を指定します）。自動の流れと同じタグで重なっても、同じタグのリリースは順に動き、後の方は Release が既にあれば何もせずに終わります

  ```bash
  git tag -a v<version> -m "v<version>" <commit>
  git push origin v<version>
  ```

## 動作確認の手順

始める前の注意: 開発版のアプリ（`npm run dev`）と CLI は、何も指定しないと普段使いの DB を開き、DB の移行があれば移行します。移行した DB は、インストール済みの古い版では開けなくなることがあり、起動中の古い版ではタスクが見えなくなることがあります（ADR-0034）。DB の移行を含む変更を確かめるときは、`npm run build` 後に次の形で起動し、別のデータを使ってください。

- アプリ: `./node_modules/.bin/electron . --user-data-dir=<別のディレクトリ>`（`npm run dev` の代わり）
- CLI: `npm run cli -- --data-dir <同じディレクトリ> ...`

1. `npm test` と `npm run build` が通る（ステージ計算・DB の移行・別リポジトリ・CLI・lint ルールのケースを含む）
2. `npm run dev` で起動すると、メニューバーに「着手 N」が出る（N は「着手前」にあってブロック中でない件数）
   - メニューバーの項目をクリックすると最後に開いたウィンドウが開閉し、右クリックでプロジェクト一覧・「新しいプロジェクト…」・「今すぐ更新」・バージョン表示・アップデート操作・「終了」が出る
   - `Cmd+Shift+T`（`shortcut`）でウィンドウを呼び出せる
3. 紐づけ: タスクを作り、カードの「編集」から開く編集モーダルで対象リポジトリの Issue を紐づける
   - Issue だけのカードはボードに出ない。紐づけたタスクのカードに、Issue の番号（リンク）・担当者・PR が載り、タスクのステージが計算ステージに応じて更新される（「バックログ」のタスクは、計算ステージが「着手前」の間は移らない）
4. バックログ: 「＋ タスク」で作ったタスクは「バックログ」に入る
   - open の PR も作業中ラベルも無い Issue を紐づけても「バックログ」に残り、GitHub の状況と違うという警告は出ない
   - 編集モーダルで「着手前」に移すと「着手 N」が 1 増える（通知は出ない）
5. マージ待ち: Issue を `Closes #n` で参照する PR を作ると、紐づけたタスクが「マージ待ち」に入り、ゴール・PR 番号・CI・レビュー・コンフリクトが出る
6. 通知: 「マージ待ち」のタスクの PR（5 の PR）をマージせずに close すると、次のポーリング（または「今すぐ更新」）でタスクが「着手前」に戻り、デスクトップ通知が出る
7. リリース待ち: 6 で close した PR を reopen し、編集モーダルでタスクにも紐づけてからマージする（Issue も closed になる）
   - 次のポーリング（または「今すぐ更新」）でタスクが「リリース待ち」に移り、カードに「リリースしたら完了にしてください」と出る
   - カードを別の列へドラッグすると、文言が「完了にできます」に変わり、GitHub の状況と違うという警告が出る
8. メモと関連リンク: タスクのカードの「編集」から開く編集モーダルで操作する
   - メモを入力して欄の外をクリックすると保存され、カードに 📝 アイコンとメモが表示される（メモはタスク固有で、Issue を紐づけ・付け替えても変わらない）
   - メモ内の `https://` の URL はリンクになり既定ブラウザで開く（`http://` などはリンクにしない）
   - 関連リンク（最大 5 件、`https://` のみ、ラベル省略時はホスト名表示）を追加・編集・削除でき、アプリを再起動してもメモと関連リンクが残っている
9. CLI 連携: `npm run build` 後、`npm run cli -- status` やタスクの作成・更新を実行すると、起動中のアプリのボードへ即時反映される
10. エラー表示: `config.json` を壊す、ネットワークを切る、`gh auth logout` すると、画面上部にエラーが出てメニューバーが「着手 !」になる（`config.json` を消してもエラーにはならず、既定値で動く）
11. ブロック: 「着手前」にタスクを 2 つ用意し、片方の編集モーダルの「依存関係」で、もう片方を相手に追加する
    - 追加した側のカードがグレーになって「ブロック中」のバッジが出て、「着手 N」が 1 減る
    - 相手の編集モーダルで、最初のタスクを相手に追加すると、循環になる理由が出て登録されない
    - 相手を「リリース待ち」に移すか完了にすると、ブロックが外れて「着手 N」が戻る（通知は出ない）
    - `npm run cli -- task show <id>` の出力に `blocked` と `dependencies` が出る

## 設計メモ

```
src/
  main/             Electron メインプロセス
    index.ts        トレイ・IPC・ポーリング・通知・更新起動制御
    gh.ts           gh を execFile（シェルなし）で実行し、エラーを分類する
    ghParse.ts      gh の JSON を型ガードで検証して読む
    exec.ts         外部コマンド実行ヘルパー
    fetcher.ts      Issue / PR の取得
    config.ts       config.json の読み込みと検証（無いときは既定値）
    windows.ts      プロジェクトごとのウィンドウと作成画面、Dock の出し入れ
    appMenu.ts      アプリメニュー
    db.ts           プロジェクト・タスク・メモ・関連リンク・依存関係・app_state（SQLite）
    autoUpdate.ts   更新確認・ダウンロード・入れ替えの状態遷移
    updater.ts      リリース取得・SHA-256 / codesign / バンドル検証・.app 入れ替え
    reloadServer.ts CLI からのリロード通知を受け取る Unix ドメインソケットサーバー
    reloadHandler.ts リロード要求の適用処理
  preload/
    index.ts        contextBridge で window.naniyaru を公開
  renderer/         React の画面
    index.html
    src/
      App.tsx / Root.tsx / main.tsx / styles.css
      CardView.tsx / TaskSection.tsx / PrRow.tsx / Memo.tsx / Linkified.tsx / ReasonLines.tsx
      TaskEditor.tsx / editFocus.ts
      ProjectSettings.tsx / CreateProject.tsx
      env.d.ts
  shared/           型・純粋関数とテスト
    types.ts / ipc.ts
    stage.ts        ステージ計算（純粋関数）
    parse.ts        リポジトリ/参照パース・ゴールの抽出・URL 判定
    task.ts / taskOps.ts / taskUrl.ts
    dependency.ts   依存関係の判定（ブロック・循環・選択肢）
    project.ts / projectForm.ts
    version.ts
  cli/              同梱 CLI（ローカル SQLite 直接読み書き）
    index.ts / args.ts / run.ts / format.ts / gitRemote.ts / types.ts
resources/
  cli/naniyaru      .app 同梱の CLI ラッパースクリプト
scripts/
  check-adr.mjs     ADR 整合チェックスクリプト（npm run lint:adr）
  lint-rules.test.mjs
tests/
  acceptance/       受け入れテスト（cli / main / shared は src/ の分け方に合わせる）
```

- **テストの置き場所**: 単体テスト（`*.test.ts`）は実装の隣に、受け入れテスト（`*.acceptance.test.ts`）は `tests/acceptance/` に置く。実装するエージェントに受け入れテストを見せないため、`src/` の下には置かない
- **ステージ計算**: `src/shared/stage.ts` の純粋関数で計算する。計算ステージは PR・作業中ラベル・Issue の状態だけで決め、紐づく PR は `closingIssuesReferences` で取得する。「バックログ」は計算ステージには無い列で、「バックログ」のタスクは計算ステージが「着手前」の間は動かさない（`src/shared/task.ts`）。マージ可能判定は CI が `SUCCESS` かつレビューが `APPROVED` かつ `MERGEABLE` のときだけ
- **CLI とアプリの連携**: CLI はローカル SQLite DB を直接読み書きする。アプリが起動中なら書き込み後に `reloadServer.ts` の Unix ドメインソケット経由でボードへ即時反映する。`.app` 同梱の `resources/cli/naniyaru` は `.app` 内の Electron バイナリを `ELECTRON_RUN_AS_NODE=1` で起動するためシステム Node.js に依存しない
- **セキュリティ**: `contextIsolation: true` / `nodeIntegration: false` / `sandbox: true`。メインとレンダラーは preload 経由の IPC だけでやり取りし、IPC は送り元を検証する。外部リンクは `https:` だけを `shell.openExternal` で開き、ウィンドウ内の遷移と新規ウィンドウは拒否する
- **gh の実行**: 引数はすべて定数か、検証済みの値を個別の要素として渡す。GraphQL の owner / name は `gh` の `{owner}` / `{repo}` プレースホルダを使い、値は `GH_REPO` 環境変数で渡す（文字列連結しない）
- **プライバシー・データ**: メモやタスク DB の中身は GitHub に送らず、ログにも出さない
- **取得上限**: 1 リポジトリあたり open の Issue は新しい順に 100 件まで（超えたら画面に注意を出す）

## 仕様書・ADR

このプロジェクトの仕様の正は `docs/adr/` にあります。

- [有効な ADR の索引](docs/adr/active/README.md) — 現在の仕様一覧
- [ADR 運用概要](docs/adr/README.md) — 運用の概要とテンプレート
- `docs/<slug>/` — 各タスクの設計・実装経緯の記録（`design.md` / `impl.md` など）
