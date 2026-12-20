# 実装方針と現在地 — AI エージェント向けの CLI を整備する

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| 1. DB・共有バリデーション拡張（`taskUrl`, `db.ts`, `gh.ts`） | 未着手 | `task_urls` 操作・CLI 向けトランザクション操作・`gh` の `env` 引き継ぎ |
| 2. リロード用ローカル IPC・ハンドラ（`reloadServer.ts`, `reloadHandler.ts`, `index.ts`） | 未着手 | Unix ドメインソケットサーバー・クライアント・アプリ側反映ロジック |
| 3. CLI 本体（`src/cli/*`） | 未着手 | 引数パース・git remote 解決・出力フォーマット・全サブコマンド実装 |
| 4. ビルド・`.app` 同梱・`README.md` | 未着手 | `out/cli/index.js` ビルド、`resources/cli/naniyaru` ラッパー、`electron-builder.yml`、`package.json`、`README.md` |

## 構成

### 追加するファイル

- `src/shared/taskUrl.ts` — 関連リンク（`task_urls`）の URL・ラベル検証と件数上限（5 件）の純粋関数・定数
- `src/main/reloadServer.ts` — `<data-dir>/naniyaru.sock` の Unix ドメインソケットサーバー（`startReloadServer`）、クライアント送信（`sendReloadRequest`）、稼働確認（`isReloadServerRunning`）、および `ReloadRequest` 型定義
- `src/main/reloadHandler.ts` — アプリ側リロード適用ロジック（`applyReload`・`ReloadHandlerDeps`）
- `src/cli/types.ts` — CLI 固有のエラー型（`CliError`・エラーコード・終了コード対応）、出力 DTO（`ProjectSummary`, `TaskDetail`）
- `src/cli/args.ts` — グローバルオプション（コマンド前後配置対応）とサブコマンド引数のパーサー、ヘルプテキスト生成
- `src/cli/gitRemote.ts` — `cwd` と `env` を受け取り、`execFile('git', ..., { cwd, env, shell: false })` で remote 一覧・URL を取得し、GitHub `owner/repo` を抽出する（`origin` 優先、無ければ名前順）
- `src/cli/format.ts` — JSON / text フォーマッター
- `src/cli/run.ts` — `runCli(options: CliRunOptions): Promise<CliRunResult>`（全サブコマンドの実行、プロジェクト自動解決、`config.json` / `stages` 検証、リロード通知）
- `src/cli/index.ts` — 実プロセス用エントリ（`process.argv.slice(2)`・`process.env`・`process.cwd()`・stdin 読み取り → `runCli` → 出力・終了コード設定）
- `vite.cli.config.ts` — `src/cli/index.ts` を `out/cli/index.js`（Node CJS、ネイティブ依存 `better-sqlite3` は external）としてビルドする Vite 設定
- `resources/cli/naniyaru` — `.app` に同梱する実行権限付き POSIX `sh` ラッパースクリプト（シンボリックリンク解決 + `ELECTRON_RUN_AS_NODE=1` で `.app` 内 Electron バイナリから `app.asar/out/cli/index.js` を起動）

### 変更するファイル

- `src/shared/task.ts` — `TaskUrlRecord` 型追加、`TaskRecord` に `urls: TaskUrlRecord[]` を追加（`src/shared/task.test.ts` などの既存テストフィクスチャの型追従を含む）
- `src/main/db.ts` — `TaskStore` に `addUrl` / `updateUrl` / `removeUrl` 追加、`list` に `urls` を含める。あわせて CLI で必要な操作（完了済み含むタスク一覧・単体取得、1 トランザクションでの一括タスク作成、1 トランザクションでの Issue / PR `--replace` 付け替え、タスク単位の `projectId` 解決）を提供
- `src/main/gh.ts` — `RunGhOptions` と `checkRepoExists` に任意の `env?: NodeJS.ProcessEnv`・`cwd?: string` を受け取れるようにする。`env` 指定時は `cachedGhPath`・`process.env`・`EXTRA_PATHS` を混ぜず、渡された `env`（および `env.PATH`）のみから `gh` を検索・実行する
- `src/main/index.ts` — アプリ起動時に `startReloadServer` で `<userData>/naniyaru.sock` を待ち受け、`applyReload` 経由でボード・ウィンドウ・メニュー・通知抑止・GitHub 再取得を反映する。`will-quit` でソケットを閉じる
- `tsconfig.node.json` — `include` に `src/cli/**/*.ts` と `vite.cli.config.ts` を追加し、`package.json` のバージョン参照のため `resolveJsonModule: true` を有効にする
- `package.json` — `build:cli`（`vite build -c vite.cli.config.ts`）・`cli`（ビルド済み `node out/cli/index.js` を直接実行し、stdout の JSON をビルドログで汚さない）を追加し、`build` スクリプトで `out/cli/index.js` も生成する
- `electron-builder.yml` — `extraResources` に `resources/cli` → `cli` を追加
- `README.md` — CLI のセットアップ（シンボリックリンク手順）、開発時実行、基本コマンドと出力形式の説明を追記

## 技術的判断

1. **CLI ビルドを `vite.cli.config.ts` で独立させる**
   - `electron-vite` の `main` 設定は単一エントリ `out/main/index.js` を前提としており、出力先ディレクトリをまたぐ複数エントリは設定が複雑になる。既存の `vite`（devDependencies 導入済み）をそのまま使って `vite.cli.config.ts` で `out/cli/index.js`（CJS、`better-sqlite3` と Node 組み込みモジュールのみ external）を生成すれば、`electron-builder.yml` の既存の `files: ["out/**", "package.json"]` でそのまま `.app` に同梱され、開発時の `node out/cli/index.js` 実行も追加依存なしで完結する。
2. **`.app` ラッパーでの `ELECTRON_RUN_AS_NODE=1` とシンボリックリンク解決**
   - ラッパースクリプト `resources/cli/naniyaru` は `/usr/bin/python3` や GNU `readlink -f`（`realpath`）に頼らず、POSIX `sh` のループ（`[ -L "$target" ]` + macOS 標準の `readlink` + `dirname` で 1 段ずつ解決）でシンボリックリンク先を解決して `.app` のルートを特定し、`ELECTRON_RUN_AS_NODE=1 exec "$APP_DIR/Contents/MacOS/naniyaru" "$APP_DIR/Contents/Resources/app.asar/out/cli/index.js" "$@"` を実行する。これにより `PATH=/usr/bin:/bin` でも確実に Electron 同梱ランタイムと Electron 向け `better-sqlite3` で動作する。
3. **古いソケットファイルの安全な掃除と終了時の確実な後始末**
   - `startReloadServer` 起動時に `socketPath` が既に存在する場合、`lstatSync` でソケットであることを確認したうえで接続を試行する。`ECONNREFUSED` / `ENOENT`（誰も待ち受けていない古いソケット）のときだけ `unlinkSync` で削除してから `listen` する。通常ファイルや別プロセスが稼働中のソケットは誤削除しない。
   - `close()` では最初に同期的にソケットファイルを `unlinkSync`（存在しなければ無視）してからサーバーを閉じることで、Electron の同期的な `will-quit` ハンドラ内から呼んでも終了時にソケットファイルが残留しないようにする。
4. **`--stdin` / `--memo-stdin` の標準入力読み取りと `--version` 取得**
   - `src/cli/index.ts` では引数パーサーでオプション解析したうえで、ヘルプ・バージョン要求でなく、かつ実際に `--stdin` または `--memo-stdin` オプションが有効なときだけ `process.stdin` を読み込んで `runCli({ ..., stdin })` に渡す。これにより通常コマンド・ヘルプ表示・位置引数に `"--stdin"` を含むケースでのハングを防ぐ。
   - `--version` / `-v` のバージョンは `tsconfig.node.json` で `resolveJsonModule: true` を有効にして `package.json` から import する（Vitest 直接実行・Vite バンドル・`.app` 内 `app.asar` のすべてで同一の値が確実に取れる）。
5. **リロードで新設されたプロジェクトの初期 `loading` 状態**
   - `src/main/index.ts` の `applyReload` 用 `ensureRuntime` で作成するランタイムは `snapshot.loading: false` で初期化する。リポジトリが 1 件以上ある新規プロジェクトは続く `requestRefresh` で `loading: true` に遷移し、リポジトリ 0 件の新規プロジェクトは `loading: true` のまま残留しないようにする。
6. **型安全とシグネチャ規約**
   - `ts-type-safety`（`as` / `any` / `@ts-ignore` / `@ts-expect-error` 禁止）および `function-signature-typing`（全関数の引数・戻り値型明示）を全ファイルで守る。ソケット受信 JSON や外部出力のパースは型ガード関数で検証する。
7. **既存 `db.ts` の互換性維持**
   - 既存の `TaskStore` メソッド（`list` / `create` / `rename` / `setStage` / `setMemo` / `linkIssue` / `linkPr` / `complete` / `applyReconcile`）と `ProjectStore` のシグネチャ・振る舞いを壊さず、必要な拡張（`urls`、CLI 用の完了済み含む参照・一括作成・付け替え）を追加する。`TaskStore` の `addUrl` / `updateUrl` / `removeUrl` の契約は `design.md` に合わせる。

## 既知の制約・未解決の疑問

- なし（`design.md` の未決事項はすべて解決済み）

## レビュー指摘と対応

### レビュー第 1〜5 回（2026-12-20、ドキュメント・acceptance.md）

- **指摘（要約）:** プロジェクト外リポジトリ紐づけ・同一プロジェクト内リポジトリ重複のエラーコード明確化、`status` / `reload` の DB 未作成時扱いと `reload --refresh` 用の `refreshAll` 契約追加、`applyReload` の `ReloadHandlerDeps` 型と実行順序の明記、コマンド別リロード通知ペイロード規則の明記、外部コマンド非シェル実行の観測性確保等
  - **対応:** `design.md` の仕様・契約と `acceptance.md` の各 AC に反映済み
  - **状態:** 対応済み

### レビュー第 6 回（2026-12-20、ドキュメント・impl.md）

- **指摘（要約）:** `readlink` 表現の自己矛盾、`gh.ts` / `gitRemote.ts` の `env`（`EXTRA_PATHS` 抑止含む）・`cwd` 引き継ぎ、`npm run cli` 実行方式と `--version` 取得方針、`will-quit` の同期的ソケット削除と新設ランタイムの `loading` 初期値、引数パース後の `stdin` 読み取り、`design.md` の前提 ADR 補足、既存テストフィクスチャ追従の記載漏れ
  - **対応:** 全 8 件を `impl.md` および `design.md` に反映済み
  - **状態:** 対応済み
