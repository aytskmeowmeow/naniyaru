# 実装方針と現在地 — AI エージェント向けの CLI を整備する

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| 1. DB・共有バリデーション拡張（`taskUrl`, `db.ts`, `gh.ts`） | 完了 | `task_urls` 操作・`openCliTaskStore`・`gh` の `env`/`cwd` 引き継ぎ、単体テスト追加・全パス |
| 2. リロード用ローカル IPC・ハンドラ（`reloadServer.ts`, `reloadHandler.ts`, `index.ts`） | 完了 | Unix ドメインソケット（0600）・`applyReload`・`index.ts` 統合、単体テスト追加・全パス |
| 3. CLI 本体（`src/cli/*`） | 完了 | 引数パース・git remote 解決・出力フォーマット・全サブコマンド実装、単体・受け入れテスト全パス |
| 4. ビルド・`.app` 同梱・`README.md` | 完了 | `out/cli/index.js`、`resources/cli/naniyaru`、`npm run dist` とシステム Node 除外での symlink 実行、`README.md` 確認済み |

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
- `package.json` — `build:cli`（`vite build -c vite.cli.config.ts`）・`cli`（`ELECTRON_RUN_AS_NODE=1 electron out/cli/index.js` でビルド済み CLI を Electron 同梱ランタイムで直接実行し、ABI 不一致を防ぎつつ stdout の JSON をビルドログで汚さない）を追加し、`build` スクリプトで `out/cli/index.js` も生成する
- `electron-builder.yml` — `extraResources` に `resources/cli` → `cli` を追加
- `README.md` — CLI のセットアップ（シンボリックリンク手順）、開発時実行、基本コマンドと出力形式の説明を追記

## 技術的判断

1. **CLI ビルドを `vite.cli.config.ts` で独立させる**
   - `electron-vite` の `main` 設定は単一エントリ `out/main/index.js` を前提としており、出力先ディレクトリをまたぐ複数エントリは設定が複雑になる。既存の `vite`（devDependencies 導入済み）をそのまま使って `vite.cli.config.ts` で `out/cli/index.js`（CJS、`better-sqlite3` と Node 組み込みモジュールのみ external）を生成すれば、`electron-builder.yml` の既存の `files: ["out/**", "package.json"]` でそのまま `.app` に同梱され、開発時の `npm run cli`（`ELECTRON_RUN_AS_NODE=1 electron out/cli/index.js`）実行も追加依存なしで完結する。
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
7. **既存 `db.ts` の互換性維持と `CliTaskStore` の分離**
   - 既存の `TaskStore` メソッド（`list` / `create` / `rename` / `setStage` / `setMemo` / `linkIssue` / `linkPr` / `complete` / `applyReconcile`）と `ProjectStore` のシグネチャ・振る舞いを壊さず、#18 契約に当たる `addUrl` / `updateUrl` / `removeUrl` と `list` の `urls` を追加した。CLI 専用の完了済み含むクエリ・1 トランザクション一括作成（`createWithOptions`）・付け替え（`replaceLink`、`DELETE` 前に `t.id != ?` で重複チェック）は `openCliTaskStore(db)` として分離した。
8. **稼働確認プローブ（`isReloadServerRunning`）の無害化と相対 `--data-dir` 解決**
   - `reloadServer` 側で 0 バイトのまま接続終了（`end`）した場合は `onReload` を呼ばず静かに閉じることで、`status` の稼働確認がアプリ側リロードを発火させないようにした。
   - `--data-dir` / `NANIYARU_DATA_DIR` に相対パスが渡された場合は `options.cwd` 基準で `path.resolve` する。
   - `gitRemote.ts` も `gh.ts` と同様に渡された `env.PATH` のみから `git` バイナリを解決して `execFile` を呼ぶ。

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

### レビュー第 7 回（2026-12-20、コード）

| # | 指摘 | 対応 | 状態 |
|---|---|---|---|
| 1 | `src/cli/args.ts` の `needsStdin` が併用不可オプション指定時にも `true` を返し、実プロセス実行で EOF 待ちハングする | `needsStdin` で併用不可条件（`memo` と `--memo-stdin`、`text`/`--clear` と `--stdin`）を除外するよう修正 | 対応済み |
| 2 | `src/main/reloadServer.ts` が既定の `allowHalfOpen: false` のため、末尾改行なしで half-close したクライアントへの非同期応答が破棄される | `net.createServer({ allowHalfOpen: true }, ...)` に修正し回帰テストを追加 | 対応済み |
| 3 | ADR-0048・0049・0052 のテスト欄に単体テストのファイル名のみ記載されており `describe` 名と `// ADR-xxxx` コメントが不足 | 各 ADR のテスト欄を `// ADR-xxxx` コメントを付与済みのテストの正確な `describe` 名に統一 | 対応済み |
| 4 | `src/cli/args.ts` で `--help=foo`・`--version=1` 指定時に `scanError` がデッドコードになり終了コード `0` で通る | `inlineValue !== undefined` 時は `help`/`version` フラグを立てず `scanError` で `INVALID_ARGUMENT` を返すよう修正 | 対応済み |
| 5 | `src/cli/args.ts` の `formatHelp` がサブコマンド付き `--help`（例: `task create --help`）をグループヘルプではなくトップレベルへフォールバックする | `topic` のプレフィックス一致（`'task url'` / `'task '` / `'project '`）で該当グループのヘルプを返すよう修正 | 対応済み |
| 6 | `package.json` の `"cli": "node out/cli/index.js"` がシステム `node` を使うため、Electron 向け `better-sqlite3` との ABI 不一致を起こし得る | `ELECTRON_RUN_AS_NODE=1 electron out/cli/index.js` に変更し、`design.md`・`impl.md`・`README.md` も整合 | 対応済み |
| 7 | `src/cli/run.ts` の `executeWithDb` が約 510 行の単一関数で、`parseRepoInput` / `isStage` のエラー処理も重複している | `requireRepoInput`・`requireStage` を抽出し、`executeProjectCommand`・`executeTaskCommand`・`executeTaskUrlCommand` に分割 | 対応済み |
| 8 | `resolveGitPath` / `resolveGhPath` が `existsSync` のみでディレクトリや実行不可ファイルを誤採用し得る | `statSync(candidate).isFile()` と `accessSync(candidate, constants.X_OK)` を確認するよう修正 | 対応済み |
| 9 | `src/cli/index.ts` の `main()` で `readAllStdin()` が reject すると未処理の Promise Rejection になる | `main()` を `try/catch` で保護し、失敗時は CLI のエラー形式（JSON/text）で stderr 出力して終了コード `1` を設定 | 対応済み |
| 10 | `src/main/reloadHandler.test.ts` の一部モック関数で戻り値型が省略されている | 戻り値型を明示 | 対応済み |
| 補足 | `naniyaru reload` でアプリへ接続後にリロード処理が失敗した場合に未起動向けのヒントが出る | `res.kind === 'error'` 時は未起動向けヒントを出さずエラー内容をそのまま返すよう修正 | 対応済み |

- lint 化の候補: function-signature-typing / 関数・メソッドの引数型および戻り値型の明示（`@typescript-eslint/explicit-function-return-type` に `{ allowExpressions: true }` を指定し、`eslint.config.mjs` の `src/**/*.{ts,tsx}` へ追加。あわせて `globals: globals.node` の対象に `src/cli/**/*.ts` を含める） / 指摘 #10 の戻り値型省略を lint で機械検出するため

### レビュー第 8 回（2026-12-20、コード第 2 回）

| # | 指摘 | 対応 | 状態 |
|---|---|---|---|
| 1 | `docs/cli/impl.md` 技術的判断 1 に旧表現 `node out/cli/index.js` が残っていた | `npm run cli`（`ELECTRON_RUN_AS_NODE=1 electron out/cli/index.js`）に修正 | 対応済み |
| 2 | `src/cli/run.ts` の `openCheckedDb` で `readStageNames(db)` が例外を投げた際に `db.close()` が呼ばれずハンドルがリークし得る | `readStageNames(db)`・`stageMismatchMessage`・ストア初期化を `try/catch` で囲み、失敗時は `db.close()` したうえで `CliError('DB_ERROR', ...)` を投げるよう修正し回帰テストを追加 | 対応済み |

- lint 化の候補: なし（第 7 回と重複）

### レビュー第 9 回（2026-12-20、コード第 3 回）

| # | 指摘 | 対応 | 状態 |
|---|---|---|---|
| 1 | `src/cli/run.test.ts` の `stages` 欠損回帰テストが `Database.prototype.close` の呼び出しを検証しておらず、クローズ漏れを検知できない | `vi.spyOn(Database.prototype, 'close')` で `close` 呼び出し（および `try/finally` の `mockRestore`）を検証するよう補強 | 対応済み |

- lint 化の候補: なし
