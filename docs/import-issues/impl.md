# 任意のタイミングで GitHub Issue をインポートしてタスクを作る — 実装詳細

design.md: `docs/import-issues/design.md`

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| 1. 共通型・入力検証・タイトル正規化・トースト整形・通知抑止（`src/shared/types.ts`, `src/shared/issueImport.ts`, `src/shared/taskOps.ts`, `src/shared/ipc.ts`） | 完了 | typecheck / lint / format / test / build 通過 |
| 2. DB 一括インポート（`TaskStore.importIssues`、`src/main/db.ts`） | 完了 | typecheck / lint / format / test / build 通過 |
| 3. GitHub open Issue 全件ページネーション取得とインポートオーケストレーション（`src/main/ghParse.ts`, `src/main/issueImporter.ts`） | 完了 | typecheck / lint / format / test / build 通過 |
| 4. Main プロセス IPC ハンドラ・通知抑止・`WindowContext` への `repos` 同期と preload（`src/main/index.ts`, `src/preload/index.ts`） | 完了 | typecheck / lint / format / test / build 通過 |
| 5. Renderer UI: ヘッダーボタンとインポートモーダル（`src/renderer/src/Root.tsx`, `src/renderer/src/App.tsx`, `src/renderer/src/ImportIssuesModal.tsx`, `src/renderer/src/styles.css`） | 完了 | typecheck / lint / format / build 通過。一時 `--user-data-dir` 上の Electron を CDP / Inspector で実機確認済み（擬似 `gh` での全画面操作・モード・チェックボックス・実行中ロック・5 列配置・再実行スキップ・部分成功・全体失敗、および実 `gh` での 14 件インポート・再実行スキップとスクリーンショット確認）。macOS 通知センター表示のみユーザー手動確認待ち |
| 6. 単体テストの追加（`src/shared/issueImport.test.ts`, `src/shared/taskOps.test.ts`, `src/main/db.test.ts`, `src/main/ghParse.test.ts`, `src/main/issueImporter.test.ts`, `src/main/reloadHandler.test.ts`） | 完了 | 全 34 ファイル・487 件通過 |
| 7. 後続 issue 2 件（候補 Issue の個別選択エンハンス、CLI `task import` 追加）の起票（PR 作成前・ユーザー承認後） | 完了 | #41・#42 を起票済み |

## 構成

| ファイル | 役割 |
|---|---|
| `src/shared/types.ts` | `ImportMode` / `ImportIssuesInput` / `ImportIssuesResult` の型を追加し、`WindowContext` の `board` に `repos: string[]` を追加 |
| `src/shared/issueImport.ts` | 新規。`normalizeImportedTitle`・`validateImportRepos`・`buildCanonicalRepoMap`・`parseImportInput`・`formatImportToast` を実装（型は `types.ts` から再エクスポート） |
| `src/shared/taskOps.ts` | `ReadyNoticeOp` に `{ kind: 'import'; ids: number[] }` を追加し、`readyKeysToSuppress` が作成タスク全員分の `task:<id>` を返す |
| `src/shared/ipc.ts` | `IPC.tasksImportIssues` チャンネルと `NaniyaruApi.importIssues` を追加 |
| `src/main/db.ts` | `ImportTaskItem` / `ImportTasksResult` 型と `TaskStore.importIssues` を追加 |
| `src/main/ghParse.ts` | ページネーション付き open Issue クエリの応答と `viewer { login }` 応答のパーサを追加 |
| `src/main/issueImporter.ts` | 新規。`gh` による open Issue 全件ページネーション取得・PR 取得・計算ステージ算出・DB 一括保存のオーケストレーションを実装 |
| `src/main/index.ts` | `IPC.tasksImportIssues` ハンドラ登録、通知抑止登録、`windowContextFor` および `addRepo` / `removeRepo` 時の `WindowContext` 同期 |
| `src/preload/index.ts` | `window.naniyaru.importIssues` を公開 |
| `src/renderer/src/Root.tsx` | `WindowContext` の `repos` を `App` に渡す |
| `src/renderer/src/App.tsx` | ヘッダーの「Issue をインポート」ボタン（0 件時無効化＋案内）、インポートモーダルの開閉・フォーカス復帰・メニューからの設定パネル連携・トースト表示 |
| `src/renderer/src/ImportIssuesModal.tsx` | 新規。対象モード選択・リポジトリ選択（複数時チェックボックス無選択開始 / 1 件時自動対象）・実行中無効化・部分成功 / 全体失敗の結果表示 |
| `src/renderer/src/styles.css` | インポートモーダル・ラジオボタン・チェックボックス一覧・結果 / エラー表示のスタイルを追加 |
| `src/shared/issueImport.test.ts` | 新規。タイトル正規化・リポジトリ検証・入力検証・トースト整形の単体テスト |
| `src/shared/taskOps.test.ts` | `readyKeysToSuppress` の `import` ケースの単体テストを追加 |
| `src/main/db.test.ts` | `TaskStore.importIssues` の重複スキップ・完了済み再作成・ロールバック等の単体テストを追加 |
| `src/main/ghParse.test.ts` | GraphQL open Issue ページネーション / `viewer` パースの単体テストを追加 |
| `src/main/issueImporter.test.ts` | 新規。`importProjectIssues` のページネーション・絞り込み・ステージ計算・部分成功・致命的エラー等の単体テスト |
| `src/main/reloadHandler.test.ts` | `ReadyNoticeOp` への `import` バリアント追加に伴うテストダブルの型安全な分岐修正 |

## 技術的判断

### `WindowContext` への `repos` 追加と同期

- `WindowContext` の `board` に `repos: string[]` を持たせ、`windowContextFor` で `projectStore.get(projectId)?.repos ?? []` を返す。
- `addRepo`・`removeRepo` で `windows.boardWindow(projectId)?.webContents.send(IPC.windowContext, windowContextFor(...))` を再送信する。`handleReload` は既存の `syncProjectName` が毎回 `windowContextFor` を送るため、追加処理なしで同期される。
- 理由: ボード画面を開いたままプロジェクト設定や CLI `reload` でリポジトリが増減しても、ヘッダーの「Issue をインポート」ボタンの無効化状態とモーダル内の対象リポジトリ一覧を常に最新に保つため（別 IPC 往復を増やさない）。

### `gh` による open Issue 全件ページネーション取得とフォールバック（`src/main/ghParse.ts`, `src/main/issueImporter.ts`）

- `importProjectIssues` の冒頭で `validateImportRepos(params.repos, params.projectRepos)` を通し、空配列・未登録リポジトリの拒否、重複除去、および `projectRepos` 側表記への正規化を行う（DB 保存時はこの正規化済み表記を使う）。
- `source` 省略時の既定実装は `src/main/gh.ts` の `runGh` を使って実行する。
- **対象 Issue 取得**: GraphQL クエリで `issues(first: 100, after: $cursor, states: OPEN, filterBy: ...)` を `pageInfo.hasNextPage` が `false` になるまでループして全件取得する。`hasNextPage` が `true` のままカーソルが欠落または重複した場合のみ無限ループ防止のためエラーを返す（サイレント打ち切りはしない）。`owner` / `name` は既存の `fetcher.ts` と同じく `{owner}` / `{repo}` プレースホルダ＋`ghRepo` で渡す。`nodes` 内の `state` も `'OPEN'` のみを通す。
- **依存関係（`blockedBy` / `blocking`）取得失敗時**: 同じクエリで `blockedBy` / `blocking` を取得し、ネットワーク障害・致命的エラー・カーソル欠落/重複を除く失敗（権限不足や GraphQL `errors` 等）のときだけ `blockedBy` / `blocking` を除いた open Issue クエリにフォールバックし、本文の `Blocked by #n` パース（`depSource: 'body'`）で代用する。フォールバックが成功した場合は警告を `errors` に積まず正常完了として扱う（`result.errors.length > 0` を部分成功・モーダル維持の判定条件にしているため）。
- **GraphQL エラーメッセージの保持**: `extractGraphqlError` で応答の `errors[0].message` を抽出し、Issue / `viewer` 取得失敗時のエラーメッセージに含める。
- **GraphQL `filterBy` と複数リポジトリ横断の計算ステージ算出**: `assignee` が `null` のときは `filterBy` 変数を含めないクエリを使う。また `projectRepos` 全体の小文字→正規表記マップ（`buildCanonicalRepoMap`）で Issue・`blockedBy` / `blocking`・PR・`closingIssues` の表記を揃え、`prsOk === true` の全リポジトリを横断して `computeIssues` を 1 回呼んで計算ステージを算出する（`prsOk === false` のリポジトリの Issue は `stage = 'ready'`, `lastComputedStage = null`）。
- **`mode === 'assigned'` の扱い**: 最初に `gh api graphql` の `query { viewer { login } }` で認証済みユーザーの login を取得する。取得に失敗した場合（致命的・非致命的とも）はリポジトリ取得・DB 保存を行わず `{ result: { ok: false, reason: res.error.message }, createdIds: [] }` を返す。GraphQL クエリに `filterBy: { assignee: $assignee }` を渡して取得を軽くし、さらに返ってきた Issue に対しても大文字小文字を区別しないクライアント側フィルタをかける（差し替え `source` が未絞り込みで返しても仕様を満たすため）。
- **open PR 取得**: 既存の `gh pr list --repo <repo> --state open --limit 100 --json ...` を使って取得する。PR 一覧の取得・解釈に失敗したリポジトリは `prsOk = false` とし、そのリポジトリの Issue は計算ステージを算出不能として `stage = 'ready'`, `lastComputedStage = null` にする。
- **`body` フォールバック時のブロッカー状態補完**: `mode === 'all'` では取得済み open 一覧に無い同一リポジトリのブロッカーを `CLOSED` とみなす。`mode === 'assigned'` では未取得の open Issue を誤って `CLOSED` とみなさないよう `OPEN` が確定している同一リポジトリのブロッカーのみ補完し、それ以外の未解決ブロッカー（`state === null`）はそのまま既存 `computeIssues` のルール（`ref.state !== 'CLOSED'` は未完了ブロッカー扱い → `waiting`）に委ねる（ADR-0006 準拠）。別リポジトリのブロッカーに対する個別 `gh` 取得はインポート時には行わない。
- **致命的エラー**: `viewer` 取得・Issue 取得・PR 取得（`prRes`）のいずれか 1 件でも `fatal`（`not-installed` / `not-authenticated`）を返した場合は、成功済みのリポジトリ分も含めて DB へ保存せず `{ result: { ok: false, reason: fatal.message }, createdIds: [] }` を返す。

### DB 一括インポート（`src/main/db.ts`）

- `TaskStore.importIssues(projectId, items)` は既存の `countOpenLinked`（`kind = 'issue'`、リポジトリ名 `COLLATE NOCASE`、全プロジェクトの `done_at IS NULL` が対象）を流用し、1 つの `db.transaction` 内で全件を処理する。
- 同一バッチ内の重複はトランザクション内で `Set<string>`（キーは `${item.issue.repo.toLowerCase()}#${item.issue.number}`）でも検知し、2 件目以降をスキップする。
- 重複が無ければ `tasks` に `(project_id, title, stage, last_computed_stage, memo = '', created_at)` を挿入し、`task_github_links` に `(task_id, 'issue', repo, number)` を挿入する。`db.transaction` 内で例外が発生すれば全体がロールバックされる。

### Main プロセス IPC と通知抑止（`src/main/index.ts`）

- `IPC.tasksImportIssues` は `windows.requireBoardSender(event)` でプロジェクト ID を特定し、`parseImportInput(rawInput, project.repos)` で検証する。不正な場合は DB・`gh` に触れず `{ ok: false, reason }` を返す。
- `inProgressLabel` は既存の `computeStages` と同じく `config?.labels.inProgress ?? ''` を渡す（`config.json` 読み込み失敗時に拒否するのはプロジェクトの作成・変更・削除のみ。ADR-0014・ADR-0056）。
- `importProjectIssues` に `getCurrentProjectRepos`（`() => requireProjectStore().get(projectId)?.repos ?? null`）を渡し、`taskStore.importIssues` 実行直前にプロジェクト存在と対象リポジトリを再確認する（削除済みなら全体失敗、実行中に外されたリポジトリのうち取得成功分は除外してエラーに追加）。
- `importProjectIssues` に `onCreated` 同期コールバックを渡し、DB 挿入直後の同一同期フレーム内で次を順に行う（背景ポーリングの割り込みによる通知漏れを防ぐため）:
  1. `suppressReadyNotice(projectId, { kind: 'import', ids: [...createdIds] })`（`prevReadyKeys` に登録）
  2. `readyKeysToSuppress({ kind: 'import', ids: [...createdIds] })` を `linkSuppressKeys` にも登録（直後の `requestRefresh` で計算ステージが決まるまで通知を抑止）
- `await` 完了後に `createdIds.length > 0` なら `publishProject(projectId)`（即時反映）と `requestRefresh(projectId)`（カード情報の最新化）を呼び、`result` をそのまま renderer へ返す。

### Renderer UI（`src/renderer/src/App.tsx`, `src/renderer/src/ImportIssuesModal.tsx`）

- `TaskEditor` と同じモーダル構成（`.modal-backdrop` / `.modal` / 背後の `topbar`・`ProjectSettings`・`errors`・`board` へ `inert`）を踏襲する。
- ヘッダーの「Issue をインポート」ボタンは、リポジトリ 0 件時に `disabled` とし、`title` 属性でリポジトリ追加が必要な旨を案内する。
- ヘッダーの「Issue をインポート」ボタンに ref を持ち、閉じるボタン・Esc・背景クリック・エラー無し完了時の自動クローズのいずれで閉じた場合も起動ボタンへフォーカスを戻す（アプリメニューの「プロジェクト設定…」で閉じた場合のみ戻さない）。
- 対象モードのラジオボタンは初期値を `'all'`（リポジトリ全件）とする。対象リポジトリが 1 件のときはチェックボックス一覧を出さず、リポジトリ名を表示してそのまま実行できる。2 件以上のときはチェックボックス一覧を初期無選択で出し、1 件以上選ぶまで「インポート」ボタンを無効化する。
- インポート実行中フラグを state と ref の両方で保持し、実行中はラジオボタン・チェックボックス・「インポート」ボタン（「インポート中…」表示）・「閉じる」ボタンを無効化する。Esc・背景クリックによる閉じ操作も無効化し、アプリメニューから「プロジェクト設定…」が呼ばれた際は `openSettings` を早期 return してモーダルを閉じず設定パネルも開かない。
- 結果が `{ ok: true, errors: [] }` の場合はモーダルを閉じて `formatImportToast(createdCount, skippedCount)` をトースト表示する。`errors.length > 0`（部分成功）または `!result.ok`（全体失敗）の場合はモーダルを開いたまま結果サマリーとエラーを表示する。

## 既知の制約・未解決の疑問

- open PR の取得は既存の `src/main/fetcher.ts` と同じ `gh pr list --limit 100` を用いるため、1 リポジトリに 100 件超の open PR がある場合は `closingIssuesReferences` が欠け、インポート時の初期ステージが `mergeWait` にならない可能性がある（`design.md` の全件取得要件は open Issue のみが対象）。

## レビュー指摘と対応

### レビュー第 1 回（2026-12-21、ドキュメント）

- 対象: 受け入れ要件文書（詳細の引用は省略）

| # | 区分 | 件数 | 内容・対応 | 状態 |
|---|---|---|---|---|
| 1 | 網羅漏れ | 4 | 実 `gh` 取得層の検証、正規化・表記揃え、本文 `Blocked by #n` 代用、通知抑止配線・IPC 入力検証の記載を追加 | 対応済み |
| 2 | 記述漏れ | 8 | 原子性、部分成功と全体失敗の分離、OR 表現の解消、実行中の入力部品無効化、フォーカス復帰例外、境界値・大小文字重複などを明確化 | 対応済み |

### レビュー第 2 回（2026-12-21、ドキュメント）

- **指摘:** `configErrorMessage !== null` のときインポートを拒否する記述が `design.md` および ADR-0014・ADR-0056 と食い違う（高）
  - **対応:** 拒否条件を削除し、既存 `computeStages` と同じく `config?.labels.inProgress ?? ''` を渡す方針へ修正した
  - **状態:** 対応済み
- **指摘:** `mode === 'assigned'` の `body` フォールバック時の未解決ブロッカーの扱いが二択になっていた（高）
  - **対応:** 既存 `computeIssues` のルール（`state !== 'CLOSED'` は未完了ブロッカー扱い → `waiting`）に委ねる 1 案に確定し、別リポジトリの個別 `gh` 取得は行わない旨を明記した
  - **状態:** 対応済み
- **指摘:** エラー無し完了時の自動クローズ後のフォーカス復帰が漏れていた（中）
  - **対応:** 閉じるボタン・Esc・背景クリックに加え、エラー無し完了時の自動クローズでも起動ボタンへフォーカスを戻す旨を追記した
  - **状態:** 対応済み
- **指摘:** 実行中に「プロジェクト設定…」が呼ばれた際に設定パネル自体も開かないのか曖昧だった（中）
  - **対応:** `openSettings` を早期 return してモーダルを閉じず設定パネルも開かない旨を明記した
  - **状態:** 対応済み
- **指摘:** ページネーションの安全上限ページ数と到達時の挙動が未定義だった（中）
  - **対応:** 固定の上限ページ数は設けず、`hasNextPage` が `true` のままカーソルが欠落または重複した場合のみエラーを返す方針に修正した
  - **状態:** 対応済み
- **指摘:** `viewer` 取得失敗時と `prRes` の `fatal` 検知時の扱いが未記載だった（中）
  - **対応:** `viewer` 失敗時はリポジトリ取得・DB 保存を行わず全体失敗とし、`prRes` を含む各 `gh` 呼び出しの `fatal` を全体失敗とする旨を明記した
  - **状態:** 対応済み
- **指摘:** `importProjectIssues` 内で `projectRepos` に対して `validateImportRepos` を通す記述が抜けていた（中）
  - **対応:** 冒頭で `validateImportRepos` を通して拒否・重複除去・表記揃えを行う旨を追記した
  - **状態:** 対応済み
- **指摘:** open PR 取得の上限 `--limit 100` が制約として書かれていなかった（低）
  - **対応:** 「既知の制約・未解決の疑問」に追記した
  - **状態:** 対応済み
- **指摘:** `handleReload` で追加の `IPC.windowContext` 送信が必要と誤って書かれていた（低）
  - **対応:** 既存の `syncProjectName` が毎回送信するため追加処理不要と修正した
  - **状態:** 対応済み
- **指摘:** `viewer` 取得方式の二択と、初期モード `'all'`・0 件時案内への言及漏れ（低）
  - **対応:** `gh api graphql` の `query { viewer { login } }` に確定し、初期モード `'all'` と 0 件時 `title` 案内を追記した
  - **状態:** 対応済み
- **指摘:** 第 1 回レビュー記録の書式が `task-docs` の定型に沿っていなかった（低）
  - **対応:** 区分ごとの表形式に整えた
  - **状態:** 対応済み

### レビュー第 3 回（2026-12-21、コード）

- **指摘:** 複数リポジトリ横断の `closingIssues` PR がステージ計算に反映されず、表記揃えも処理中リポジトリのみだった（高）
  - **対応:** `projectRepos` 全体の表記へ正規化したうえで `prsOk === true` の全リポジトリを横断して `computeIssues` を 1 回呼ぶよう修正した（`prsOk === false` のリポジトリは従来どおり `ready` / `null`）
  - **状態:** 対応済み
- **指摘:** インポート実行中にプロジェクト削除やリポジトリ外しが起きると ADR-0004 違反や外部キー制約例外になり得る（中）
  - **対応:** `getCurrentProjectRepos` コールバックで保存直前に最新状態を再確認し、削除済みなら全体失敗、外されたリポジトリは除外してエラーに追加する形にした
  - **状態:** 対応済み
- **指摘:** `fetchOpenIssuesWithFallback` がネットワーク障害・カーソル不正でも `withDeps: false` にフォールバックしていた（中）
  - **対応:** `network`・致命的エラー・カーソル欠落/重複ではフォールバックせず、それ以外の失敗のみフォールバックするよう限定した
  - **状態:** 対応済み
- **指摘:** GraphQL 応答の `errors[0].message` が捨てられ一律の解釈失敗文言になっていた（中）
  - **対応:** `extractGraphqlError` を追加し、Issue / `viewer` 取得失敗メッセージに原因を含めるよう修正した
  - **状態:** 対応済み
- **指摘:** `await` 後のマイクロタスクで通知抑止を登録しており背景ポーリングが割り込み得る（低）
  - **対応:** `onCreated` 同期コールバックを追加し、DB 挿入直後の同一同期フレーム内で `suppressReadyNotice` と `linkSuppressKeys` へ登録する形にした
  - **状態:** 対応済み
- **指摘:** モーダル表示中にリポジトリ 0 件になると空のリストと理由なしの無効ボタンになる（低）
  - **対応:** 「このプロジェクトにリポジトリがありません」を表示するよう修正した
  - **状態:** 対応済み
- **指摘:** `App.tsx` の `onSuccess` が `closeImportModal(true)` の処理と重複していた（低）
  - **対応:** `closeImportModal(true)` を再利用するよう整理した
  - **状態:** 対応済み
- **指摘:** `createGhImportSource` 経由の異常系・フォールバック系の単体テストが不足していた（低）
  - **対応:** `src/main/issueImporter.test.ts` に横断計算・競合防止・`onCreated`・カーソル異常・ネットワーク非フォールバック・GraphQL エラー伝播・`prRes` 致命的エラー・`viewer` 異常応答のテストを追加した（受け入れテストファイルは ADR ID 追記のみに保つため変更しない）
  - **状態:** 対応済み
- **指摘:** `normalizeImportedTitle` の切り詰めが UTF-16 コード単位で絵文字境界でサロゲート割れし得る（低）
  - **対応:** 既存の `parseTitle` や入力欄 `maxLength={200}` と長さを揃えるため現行仕様を維持する
  - **状態:** 対応見送り（既存 `parseTitle` および入力欄 `maxLength={200}` と一貫性を保つため）
- **指摘:** `parseImportInput` に配列長・要素長上限が無かった（低）
  - **対応:** `createProject` と同じ上限（配列長 50・各要素長 500）のチェックを追加した
  - **状態:** 対応済み
- **指摘:** ADR-0064 の理由節の一部が出典 D1〜D9 以外の表現（矛盾警告）を補っていた（低）
  - **対応:** ADR-0064 の理由節から「矛盾警告が出ないようにする」を削り、出典 D1〜D9 の範囲に揃えた
  - **状態:** 対応済み
- lint 化の候補: `function-signature-typing` / `@typescript-eslint/explicit-function-return-type` で `allowExpressions: false` 等を検討（代入されるアロー関数の戻り値型明示漏れを防止）
- lint 化の候補: `code-review` `[review-secrets]` / テスト内の外部ホスト名チェック（`.example` / `localhost` / `github.com` 以外のドメイン混入を検出）

### レビュー第 4 回（2026-12-21、コード第 2 回）

- **指摘:** `impl.md` の「技術的判断」が第 3 回レビュー対応前の記述のままだった（高）
  - **対応:** `onCreated`・`getCurrentProjectRepos`・複数リポジトリ横断計算・フォールバック条件・`extractGraphqlError` および最新テスト件数（487 件）へ更新した
  - **状態:** 対応済み
- **指摘:** Issue 取得に失敗したリポジトリが実行中にプロジェクトから外されると、同一リポジトリのエラーが 2 件重複する（低）
  - **対応:** `fetchedRepoLowers.has(lower)` を条件に加えて取得成功分のみ「外された」エラーを追加するよう修正し、単体テストを追加した
  - **状態:** 対応済み
- **指摘:** 2 ページ目以降の `other` エラーでも 1 ページ目から `withDeps: false` で再取得している（低）
  - **対応:** 2 ページ目以降の特定 Issue でのみ `blockedBy` 権限エラーが起きる可能性を残すため現行挙動を維持する
  - **状態:** 対応見送り（2 ページ目以降での依存関係権限エラー時のフォールバックを維持するため）
- **指摘:** `buildCanonicalRepoMap` が `src/shared/issueImport.ts` の `Map` 構築と重複していた（低）
  - **対応:** `buildCanonicalRepoMap` を `src/shared/issueImport.ts` から export し両方で再利用するよう整理した
  - **状態:** 対応済み
- lint 化の候補: なし（第 3 回と同じ 2 件）

### レビュー第 5 回（2026-12-21、コード第 3 回）

- **指摘:** 構成表の `src/shared/issueImport.ts` 行に `buildCanonicalRepoMap` が記載されていなかった（低）
  - **対応:** 構成表の該当行へ `buildCanonicalRepoMap` を追記した
  - **状態:** 対応済み
- **指摘:** PR 取得のみ失敗・または Issue 0 件のリポジトリが実行中に外された場合も「インポート中にプロジェクトから外されたためスキップしました」が併記される（低）
  - **対応:** 取得したリポジトリが実行中に外された事実を明示し、PR 取得失敗という別事象との併記は問題無いため現行挙動を維持する
  - **状態:** 対応見送り（異なる事象の併記であり実害が無いため）
- lint 化の候補: なし（第 3 回と同じ 2 件）
