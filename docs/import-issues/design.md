# 任意のタイミングで GitHub Issue をインポートしてタスクを作る

## 目的・背景

GitHub Issue #10「[P2] 任意のタイミングでGithubIssueをインポートしてタスクを作れるようにする」。

現在の naniyaru はボードにタスクのカードだけを並べ（ADR-0043）、タスクに Issue を紐づけるにはタスクを作成したうえで編集ビューから 1 件ずつ Issue を入力する必要がある。

リポジトリの open な Issue を任意のタイミングでまとめてインポートし、Issue のタイトルをそのままタスク名としたタスクを作成できるようにする。インポートの対象として「リポジトリ全件」と「自分にアサインされているもののみ」の 2 通りを使えるようにする。

## 前提

### 関係する active の ADR

- ADR-0002: 1 タスクに紐づけられる Issue・PR はそれぞれ 0〜1 件
- ADR-0003: 1 つの Issue に紐づけられる未完了のタスクは 1 件まで（完了済みは数えない。リポジトリ名の大文字小文字は区別しない）
- ADR-0004: タスクに紐づけられるのはそのプロジェクトのリポジトリの Issue だけ
- ADR-0005: タスクのステージは手動で 5 列から選べ、計算ステージが変わったときだけ自動で上書きする
- ADR-0006: 計算ステージは Issue と同じルールで決め、open の紐づけ PR は「PR あり」として数える
- ADR-0043: ボードにはタスクのカードだけを並べ、Issue を紐づけたタスクのカードにその Issue の情報を載せる
- ADR-0045: 「着手可能になりました」通知はプロジェクトごとに出し、自分の操作で着手可能になったときは通知しない
- ADR-0048: タスクの項目はタイトル・Issue・PR・メモ・関連リンクだけ
- ADR-0053: タスクの編集と操作はカードの「編集」で開く編集ビュー（モーダル）で行い、カードは表示だけにする
- ADR-0056: CLI はローカル SQLite DB を直接読み書きし、GitHub の状態取得は gh に任せる
- ADR-0057: CLI の書き込みは Unix ドメインソケットで起動中のアプリへ自動通知する

### 関係するオープン issue

- 特になし（#10 自身の実装。後続の申し送り事項は PR 作成前にユーザーの承認を得て GitHub Issue を起票する）

## スコープ

- 対象: アプリ画面（GUI）における GitHub open Issue の一括インポート機能（ヘッダーボタン・モーダル・`gh` ページネーション全件取得・計算ステージ算出・DB 一括保存・通知抑止・IPC）
- 対象外（後続 issue へ申し送り）:
  - インポート前に候補 Issue 一覧からチェックボックスで取捨選択する機能（D6）
  - CLI（`naniyaru` コマンド）へのインポートコマンド追加（D9）

## 要件

### 機能要件

- R1. ヘッダーに「Issue をインポート」ボタンを置き、クリックでモーダルを開閉できる。モーダル表示中は背後のボード・ヘッダーを操作できず、実行中でなければ閉じるボタン・Esc・背景クリックで閉じてボタンへフォーカスを戻す。リポジトリが 0 件のときはボタンを無効化し理由の案内を付ける（D3・D8）
- R2. モーダル内で「リポジトリ全件」と「自分にアサインされているもののみ」の 2 モードを選べ、候補の個別選択なしで一括インポートできる（D2・D6）
- R3. プロジェクトにリポジトリが 2 件以上あるときはチェックボックスで対象リポジトリを選択でき（初期状態は無選択、未選択時は実行ボタン無効）、1 件のみのときは対象リポジトリを表示してそのまま実行できる（D4）
- R4. 実行時に `gh` で選択リポジトリの open な Issue のみをページネーションで全件取得する（closed Issue や PR は対象外、100 件超も対象）。「自分にアサインされているもののみ」のときは認証済み `gh` ユーザー（大文字小文字無視）にアサインされた open Issue のみを対象とする（D4）
- R5. 対象 Issue ごとにタスクを作成し、その Issue をプロジェクトのリポジトリ表記で紐づける。タイトルは Issue タイトルの前後空白を除いたものをそのまま使い、200 文字超は先頭 200 文字に切り詰め、空白のみなら `<repo>#<number>` にフォールバックする（D1・D7・ADR-0004）
- R6. 未完了タスクにすでに紐づいている Issue は重複作成せずスキップする（別プロジェクト含む・リポジトリ名大文字小文字無視）。完了済みタスクのみに紐づいている open Issue は対象に含めて新規作成する（D5・ADR-0003）
- R7. 取得した Issue・PR・依存関係から計算ステージ（ADR-0006）を算出し、タスクの初期 `stage` と `last_computed_stage` に保存する（PR 一覧取得失敗など計算不能時は `stage = 'ready'`, `last_computed_stage = null`）。ボード上では最初から正しい列に表示され、矛盾警告が出ない（D7・ADR-0005・ADR-0006）
- R8. インポートによって「着手可能」に入ったタスクについて「着手可能になりました」通知を出さない（D7・ADR-0045）
- R9. インポート実行中は操作を無効化して二重実行を防ぐ。一部リポジトリの取得失敗時は成功分のみインポートして失敗リポジトリのエラーを表示する（部分成功）。致命的エラー（`gh` 未インストール / 未認証）時は全体を失敗としてエラー表示しタスクを作成しない。エラー無し完了時はモーダルを閉じてボード上にトーストで作成・スキップ件数を表示し、エラーあり時はモーダルを開いたまま結果とエラーを表示する。IPC 経由で空リポジトリや未登録リポジトリが渡された場合は拒否する（D8・ADR-0004）

### 非機能要件

- N1. 冪等性と原子性: 同一条件で連続実行しても未完了タスクになった Issue はスキップされ重複作成されない。DB 書き込み時は重複チェック・タスク作成・Issue 紐づけを 1 トランザクション内で行い、紐づけの無い半端なタスクを残さない。

## 仕様

### 画面の操作と表示

- ヘッダーのボタン配置: `＋ タスク` の近くに「Issue をインポート」ボタンを置く。リポジトリが 0 件のときは `disabled` とし、`title="プロジェクトにリポジトリを追加するとインポートできます"` 等で無効理由を案内する。
- インポートモーダル:
  - 見出し: 「Issue をインポート」
  - 対象モード（ラジオボタン、初期値「リポジトリ全件」）: 「リポジトリ全件」(`all`) / 「自分にアサインされているもののみ」(`assigned`)
  - 対象リポジトリ: 2 件以上のときはチェックボックス一覧（初期状態は全無選択）、1 件のみのときは対象リポジトリ名を表示し自動選択
  - ボタン・入力: 「インポート」（実行中は「インポート中…」で無効化、複数リポジトリで 0 件選択時も無効化）、「閉じる」（実行中は無効化）。実行中は対象モードのラジオボタンおよびリポジトリ選択チェックボックスも無効化する
  - 背後のボード・ヘッダーは `inert` で操作不可にする。Esc / 背景クリックは実行中でなければ閉じる。モーダルを閉じた後は起動ボタンへフォーカスを戻す（設定パネルを開くために閉じた場合は除く）
  - アプリメニューから「プロジェクト設定…」が呼ばれたとき、インポートモーダルが開いていて実行中でなければ閉じて設定パネルを開く
  - 結果表示:
    - エラー無し（`result.ok && result.errors.length === 0`）: モーダルを閉じてトーストを表示する
      - `createdCount > 0 && skippedCount > 0`: `${createdCount} 件をインポートしました（${skippedCount} 件は既存タスクのためスキップ）`
      - `createdCount > 0 && skippedCount === 0`: `${createdCount} 件をインポートしました`
      - `createdCount === 0 && skippedCount > 0`: `新しくインポートする Issue はありませんでした（${skippedCount} 件は既存タスクのためスキップ）`
      - `createdCount === 0 && skippedCount === 0`: `インポート対象の open Issue はありませんでした`
    - 部分成功（`result.ok && result.errors.length > 0`）: モーダルを開いたまま結果サマリー（作成件数・スキップ件数）と失敗リポジトリのエラー一覧を表示する
    - 全体失敗（`!result.ok`）: モーダルを開いたままエラー理由（`result.reason`）を表示する

### 取得・ステージ計算・保存の振る舞い

- 選択リポジトリごとに open Issue をページネーションで全件取得する（closed Issue および PR は除外）。`assigned` モード時は認証済み `gh` ユーザーの login を取得し、大文字小文字を区別せずアサイン済み Issue のみに絞り込む。
- 計算ステージの算出には、取得した Issue（ラベル・担当者・依存関係。依存関係が取得できない場合は本文の `Blocked by #n` パースで代用）と open PR 一覧、および `config.json` の `labels.inProgress` を使い、ADR-0006 と同じルール（`computeIssues` / `computeTaskStage`）で計算する。PR 一覧の取得・解釈に失敗したリポジトリの Issue は計算ステージを算出不能として `stage = 'ready'`, `last_computed_stage = null` にする。
- DB 保存後は即座にボードを再描画（`publishProject`）し、作成されたタスク ID の通知を抑止（`prevReadyKeys` と `linkSuppressKeys` に登録）したうえで `requestRefresh(projectId)` で最新カード情報を反映する。

### IPC 契約（`src/shared/ipc.ts`）

- チャンネル: `IPC.tasksImportIssues = 'tasks:importIssues'`
- `NaniyaruApi.importIssues(input: ImportIssuesInput): Promise<ImportIssuesResult>`
- `ImportMode = 'all' | 'assigned'`
- `ImportIssuesInput = { mode: ImportMode; repos: string[] }`
- `ImportIssuesResult = { ok: true; createdCount: number; skippedCount: number; errors: RepoError[] } | { ok: false; reason: string }`

### テストが依存するコードの契約

受け入れテスト（① 自動テスト）が依存する入口をここで固定する。中の作りは実装に任せる。

- `src/shared/issueImport.ts`:
  - `ImportMode`, `ImportIssuesInput`, `ImportIssuesResult`（`src/shared/types.ts` から再エクスポートしてもよい）
  - `normalizeImportedTitle(rawTitle: string, repo: string, number: number): string` — trim 後、空なら `${repo}#${number}`、200 文字（`MAX_TITLE_LENGTH`）超なら先頭 200 文字で切り詰める
  - `validateImportRepos(requestedRepos: readonly string[], projectRepos: readonly string[]): { ok: true; repos: string[] } | { ok: false; reason: string }` — 空配列を拒否、プロジェクトのリポジトリ（大文字小文字無視）に含まれないものを拒否、重複を除いてプロジェクト側の表記で返す
  - `parseImportInput(raw: unknown, projectRepos: readonly string[]): { ok: true; mode: ImportMode; repos: string[] } | { ok: false; reason: string }` — IPC 等から受け取った生の入力について `mode`（`'all' | 'assigned'`）と `repos`（`validateImportRepos`）を検証する
  - `formatImportToast(createdCount: number, skippedCount: number): string` — 上記 4 パターンのトースト文言を返す
- `src/main/db.ts` の `TaskStore`:
  - `ImportTaskItem = { title: string; issue: IssueRef; stage: Stage; lastComputedStage: Stage | null }`
  - `ImportTasksResult = { createdIds: number[]; skippedCount: number }`
  - `importIssues(projectId: number, items: readonly ImportTaskItem[]): ImportTasksResult` — 1 トランザクション内で、同じ Issue（`kind = 'issue'`、リポジトリ名大文字小文字無視、全プロジェクト対象）に紐づく未完了タスク（`done_at IS NULL`）があればスキップ、無ければ `tasks` に `(project_id, title, stage, last_computed_stage, memo = '', created_at)` を挿入し `task_github_links` に `(task_id, 'issue', repo, number)` を挿入して `createdIds` と `skippedCount` を返す。同一バッチ内の重複（リポジトリ名大文字小文字無視）も 2 件目以降をスキップ。完了済みタスクのみに紐づく Issue はスキップせず作成する。DB 制約等で例外が発生した場合はトランザクション全体をロールバックする。
- `src/main/issueImporter.ts`:
  - `RepoImportFetch = { repo: string; issues: IssueData[] | null; prs: PrData[]; prsOk: boolean; errors: RepoError[]; fatal: GhError | null }`
  - `IssueImportSource`:
    - `fetchViewerLogin(): Promise<{ ok: true; login: string } | { ok: false; error: GhError }>`
    - `fetchRepo(repo: string, assignee: string | null): Promise<RepoImportFetch>`
  - `ImportProjectIssuesParams = { projectId: number; projectRepos: readonly string[]; mode: ImportMode; repos: readonly string[]; inProgressLabel: string; taskStore: TaskStore; source?: IssueImportSource }`
  - `ImportProjectIssuesOutcome = { result: ImportIssuesResult; createdIds: number[] }`
  - `importProjectIssues(params: ImportProjectIssuesParams): Promise<ImportProjectIssuesOutcome>` — `source` を省略した場合は `src/main/gh.ts` の `runGh` を使って実際の `gh` コマンドを実行し、ページネーションで open Issue 全件（100 件超含む、PR および closed Issue を除く）を取得する。また `source` が未絞り込みの Issue を返した場合でも、`mode = 'assigned'` では認証ユーザー（大文字小文字無視）にアサインされた Issue のみに絞り込む。

- `src/shared/taskOps.ts` の通知抑止:
  - `readyKeysToSuppress` に `{ kind: 'import'; ids: number[] }` を追加し、インポートで作成されたタスクすべての `taskKey(id)` を返す（`prevReadyKeys` および `linkSuppressKeys` の両方への登録に使う）。

### 後続タスクへの申し送り事項（[dev-step-pr] で承認を得て GitHub Issue を起票）

- ① 候補 Issue を一覧表示しチェックボックスで取捨選択してからインポートできるエンハンス（D6、#41）
- ② CLI（`naniyaru task import`）による Issue インポート機能の追加（D9、#42）

## 決定事項

| ID | 決定日 | 内容 | 理由 |
|---|---|---|---|
| D1 | 2026-12-21 | インポートで作成するタスクの名前（タイトル）は GitHub Issue のタイトルをそのまま使い、その Issue をタスクに紐づける | ユーザーの指示（「イメージ的にはインポートしてタスク作る。タスク名はissue名をそのままつかう」） |
| D2 | 2026-12-21 | インポートの対象として「リポジトリ全件」と「自分にアサインされているもののみ」の 2 モードを提供する | Issue #10 の記載（「repo全件インポート」「自分にアサインされているものだけインポート」） |
| D3 | 2026-12-21 | ボード画面ヘッダー（`＋ タスク` / `今すぐ更新` / `プロジェクト設定` の並び）に「Issue をインポート」ボタンを置き、クリックでインポートモーダルを開く。モーダル内で対象モードと対象リポジトリを選んで実行する | U1 の回答（A案）。誤操作しにくく、複数リポジトリ選択やエラー表示を収めやすいため |
| D4 | 2026-12-21 | インポート対象はプロジェクトのリポジトリの open な Issue のみとし、実行時に `gh` で最新の open Issue をページネーションで全件取得する（100 件超も対象）。プロジェクトにリポジトリが複数あるときはモーダル内でチェックボックスにより対象リポジトリを選択する（デフォルトは無選択、1 件以上選択するまで実行不可）。1 件のみのときはそのリポジトリを自動対象とする | U2 の回答（「openのみ、複数あるときはチェックボックスのようなもので選択する（デフォルトは無選択）、ghで取得、全件で」） |
| D5 | 2026-12-21 | すでに未完了タスクに紐づいている Issue は重複作成せずスキップする（別プロジェクトの未完了タスクも含み、リポジトリ名の大文字小文字は区別しない、ADR-0003）。完了済みタスクのみに紐づいている open Issue は重複とみなさずインポート対象に含める | U3 の回答（A案）。ADR-0003 の「完了済みは数えない」と一貫させるため |
| D6 | 2026-12-21 | インポート前の候補 Issue 個別選択は行わず、対象モードと対象リポジトリを選んで一括インポートする。候補 Issue を一覧からチェックボックスで取捨選択する機能は後続のエンハンスタスクとして GitHub Issue に申し送る | U4 の回答（A案＋B案のやり方はエンハンスタスクとして GitHub Issue 化） |
| D7 | 2026-12-21 | インポートで作成するタスクの初期ステージは、取得した Issue・PR・依存関係から計算ステージ（ADR-0006）を算出して `stage` と `last_computed_stage` に保存する（計算不能時は `stage = 'ready'`, `last_computed_stage = null`）。タイトルは前後空白を除き 200 文字を超える場合は先頭 200 文字で切り詰め、空白のみの場合は `<repo>#<number>` にフォールバックする。インポートによって「着手可能」に入ったタスクについて「着手可能になりました」通知は出さない（ADR-0045） | U5 の回答（A, A, 通知なし） |
| D8 | 2026-12-21 | リポジトリが 0 件のプロジェクトでは「Issue をインポート」ボタンを無効化する（理由が分かる案内付き）。複数リポジトリの一部で `gh` 取得に失敗した場合は、成功したリポジトリ分のみインポートし、失敗したリポジトリのエラーを結果に併せて表示する（部分成功）。致命的エラー（`gh` 未インストール / 未認証）のときは全体を失敗としてエラー表示しタスクを作成しない | U6 の回答（推奨どおり） |
| D9 | 2026-12-21 | 今回はアプリ画面（GUI）のみ対応し、CLI へのインポートコマンド追加はスコープ外とする。CLI 追加は後続タスクとして GitHub Issue に申し送る | U7 の回答（A案＋CLI 追加は Issue 化） |

## 未決事項

なし
