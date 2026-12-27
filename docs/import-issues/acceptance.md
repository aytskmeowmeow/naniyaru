# 受け入れ要件: 任意のタイミングで GitHub Issue をインポートしてタスクを作る

- 状態: 承認済み（2026-12-21）

出典の R・N・D は `design.md` の要件・決定事項。

## 入力検証・整形・文言（① 自動テスト）

### AC-1. Issue タイトルの正規化（`normalizeImportedTitle`）

- 種別: 機能
- 出典: R5、D1、D7
- 確認方法: ① 自動テスト
- Given `normalizeImportedTitle(rawTitle, repo, number)` を呼び出す（`repo = 'acme/app'`, `number = 42`）
- When (a) 通常のタイトル `'バグを直す'`、(b) 前後に空白を含むタイトル `'  前後空白  '`、(c) ちょうど 200 文字のタイトル、(d) 201 文字以上のタイトル、(e) 空文字または空白のみのタイトル `'   '` をそれぞれ渡す
- Then (a) `'バグを直す'`、(b) `'前後空白'`、(c) 切り詰められず 200 文字のまま、(d) 先頭 200 文字に切り詰められた文字列、(e) `'acme/app#42'` が返る

### AC-2. 対象リポジトリと IPC 入力の検証（`validateImportRepos`・`parseImportInput`）

- 種別: 機能
- 出典: R3、R5、R9、D4、D8
- 確認方法: ① 自動テスト
- Given プロジェクトのリポジトリ一覧が `['Acme/App', 'acme/api']`
- When `validateImportRepos(requestedRepos, projectRepos)` に (a) `[]`、(b) プロジェクトに無い `['other/repo']`、(c) 一部のみ未登録の `['acme/app', 'other/repo']`、(d) 大文字小文字違いと重複を含む `['acme/app', 'ACME/APP', 'ACME/API']` をそれぞれ渡し、さらに `parseImportInput(raw, projectRepos)` に (e) 不正な `mode`（例: `'invalid'`）や非オブジェクト、(f) `{ mode: 'assigned', repos: ['acme/app'] }` を渡す
- Then (a)・(b)・(c)・(e) は `{ ok: false, reason }` が返り、(d) は `{ ok: true, repos: ['Acme/App', 'acme/api'] }`（重複が除かれ、プロジェクト側の表記に揃えられた配列）、(f) は `{ ok: true, mode: 'assigned', repos: ['Acme/App'] }` が返る

## DB 一括インポート（① 自動テスト）

### AC-3. DB 一括インポートの重複防止・完了済み再インポート・冪等性（`TaskStore.importIssues`）

- 種別: 機能・非機能
- 出典: R5、R6、N1、D1、D5
- 確認方法: ① 自動テスト
- Given プロジェクト P1 と別プロジェクト P2 があり、以下に紐づくタスクが存在する（`TaskStore.importIssues` は渡された `items` の `repo` 表記を保存する）:
  - P1 の未完了タスクに `Acme/App#1` が紐づいている
  - P2 の未完了タスクに `Acme/App#2` が紐づいている
  - P1 の完了済みタスク（`done_at` 設定済み）に `Acme/App#3` が紐づいている
- When `TaskStore.importIssues(P1, items)` に `acme/app#1`（大文字小文字違い）、`ACME/APP#2`（別プロジェクト未完了）、`Acme/App#3`（完了済みのみ）、`Acme/App#4`（新規、`stage = 'waiting', lastComputedStage = 'waiting'`）、および同一バッチ内で大文字小文字違いの重複 `acme/app#4` の計 5 件を渡して実行し、さらにもう一度同じ `items` で実行する
- Then 1 回目の戻り値は `createdIds` が 2 件（`#3` と `#4` のみ）・`skippedCount` が 3（`#1`・`#2`・`acme/app#4`）となり、作成された `#4` のタスクには指定した `title`・`stage`・`last_computed_stage`・空の `memo` が保存され、`task_github_links` に `(task_id, 'issue', 'Acme/App', 4)` が紐づく。2 回目の実行では `createdIds` が空配列・`skippedCount` が 5 となり、タスクも紐づけも増えない（冪等性）

### AC-4. DB 一括インポートの原子性（`TaskStore.importIssues`）

- 種別: 非機能
- 出典: N1
- 確認方法: ① 自動テスト
- Given プロジェクト P1 に未完了タスク 0 件の DB があり、バッチの 2 件目で DB 制約違反が起きる状態（例: 1 件目は正常な `Acme/App#1`、2 件目は `stages` テーブルに存在しない `stage` を指定して外部キー制約違反を起こす）を用意する
- When `TaskStore.importIssues(P1, [item1, item2])` を実行する
- Then 例外が投げられ、トランザクション全体がロールバックされて 1 件目を含め `tasks` と `task_github_links` に 1 件も追加されない（紐づけの無い半端なタスクも残らない）

## 取得・ステージ計算・エラー処理（① 自動テスト）

### AC-5. モード別インポート・タイトル正規化・リポジトリ表記揃え（`importProjectIssues`）

- 種別: 機能
- 出典: R2、R4、R5、D1、D2、D4、D7
- 確認方法: ① 自動テスト
- Given `projectRepos = ['Acme/App']` で `IssueImportSource` のモックを用意する:
  - `mode = 'all'` では `acme/app`（小文字指定）に対して、前後空白のあるタイトル・205 文字のタイトル・空白のみのタイトルを含む計 105 件の open Issue（`#1`〜`#105`）を返す
  - `mode = 'assigned'` では `fetchViewerLogin()` が `'Alice'` を返し、`fetchRepo` モックは未絞り込みの open Issue 4 件（アサイン先 `['alice']` の 2 件、他ユーザーのみの 1 件、未アサインの 1 件）を返す
- When `importProjectIssues` を (a) `mode = 'all'`, `repos = ['acme/app']`、(b) `mode = 'assigned'`, `repos = ['acme/app']` でそれぞれ実行する
- Then (a) では 105 件すべてがタスクとして作成され（`result = { ok: true, createdCount: 105, skippedCount: 0, errors: [] }`）、保存されたタイトルが正規化済み（前後空白除去・200 文字切り詰め・空白のみは `'Acme/App#<number>'`）であり、`task_github_links.repo` が `projectRepos` 側の表記 `'Acme/App'` に揃えられている。(b) では `fetchRepo` に `assignee = 'Alice'` が渡されたうえで、モックが未絞り込みを返しても `importProjectIssues` が大文字小文字を区別せず `'alice'` にアサインされた 2 件のみをタスクとして作成する

### AC-6. 実 `gh` 経路でのページネーション全件取得と closed / PR 除外（`importProjectIssues` + `gh` モック）

- 種別: 機能
- 出典: R4、D4
- 確認方法: ① 自動テスト
- Given `src/main/gh.ts` の `runGh` をモックし、`importProjectIssues` に `source` を渡さず既定の `gh` 取得経路を使う。モックは 2 ページにわたる計 105 件の open Issue に加えて、closed 状態の Issue と `pull_request` を含む PR 要素（REST API `/issues` の場合）を返す
- When `importProjectIssues` を `mode = 'all'`, `repos = ['acme/app']` で実行する
- Then 複数ページの `gh` 呼び出し（ページネーション）で 105 件すべての open Issue がタスクとして作成され、closed Issue と PR は 1 件も作成されない（また `gh` 呼び出し時に `state=open` 等で open のみを要求している）

### AC-7. 初期ステージの計算と本文 `Blocked by #n` 代用（`importProjectIssues`）

- 種別: 機能
- 出典: R7、D7（ADR-0006）
- 確認方法: ① 自動テスト
- Given `inProgressLabel = 'doing'` の設定で、`acme/app` から以下の open Issue を返すモックを用意する:
  - `#1`: 同一プロジェクト内（`acme/app#2`）の open のブロッカーあり（期待: `waiting` / `waiting`）
  - `#2`: ブロッカー・PR・`doing` ラベル・担当者なし（期待: `ready` / `ready`）
  - `#3`: 担当者あり、ブロッカー・PR・`doing` ラベルなし（期待: `assigned` / `assigned`）
  - `#4`: `doing` ラベルあり、ブロッカー・PR なし（期待: `inProgress` / `inProgress`）
  - `#5`: closing PR（open）あり、ブロッカーなし（期待: `mergeWait` / `mergeWait`）
  - `#6`: 依存関係の GraphQL 取得に失敗（`depSource: 'body'`）し、本文に `Blocked by #2`（同一プロジェクト内の open Issue）がある（期待: `waiting` / `waiting`）
  - 別リポジトリ `acme/api`（`prsOk = false`）の `#10`: PR 一覧の取得に失敗したリポジトリの Issue（期待: `stage = 'ready'`, `lastComputedStage = null`）
- When `importProjectIssues` を `repos = ['acme/app', 'acme/api']`・`mode = 'all'` で実行する
- Then DB に保存された各タスクの `stage` と `lastComputedStage` が、上記それぞれの期待値と一致している

### AC-8. 部分成功・致命的エラー・認証ユーザー取得失敗・不正リポジトリ拒否（`importProjectIssues`）

- 種別: 機能
- 出典: R9、D8
- 確認方法: ① 自動テスト
- Given プロジェクトのリポジトリ一覧が `['acme/app', 'acme/api']`
- When `importProjectIssues` を以下で実行する:
  - (a) `acme/app` は open Issue 2 件で成功、`acme/api` は取得失敗（`issues: null`, `errors: [{ repo: 'acme/api', message: '取得失敗' }]`, `fatal: null`）
  - (b) 1 リポジトリ目 `acme/app` が成功した後、2 リポジトリ目 `acme/api` が致命的エラー（`fatal: { kind: 'not-authenticated', message: '未認証' }`）を返す
  - (c) `mode = 'all'` で `fatal: { kind: 'not-installed', message: 'gh なし' }` を返す
  - (d) `mode = 'assigned'` で `fetchViewerLogin()` が `{ ok: false, error: { kind: 'not-installed', message: 'gh なし' } }` を返す
  - (e) `repos = []` または未登録リポジトリ `['other/repo']` を渡す
- Then (a) は `result.ok === true`、`createdCount === 2`、`skippedCount === 0`、`createdIds` の長さが 2、`result.errors` に `acme/api` のエラーが含まれ、`acme/app` の 2 件のみが DB に作成される（部分成功）。(b)・(c)・(d)・(e) はいずれも `result.ok === false` で `result.reason` を持ち、`createdIds` は空配列で DB にタスクが 1 件も作成されない

## 通知抑止とトースト文言（① 自動テスト）

### AC-9. `createdIds` の返却・通知抑止キー生成・トースト文言整形（`importProjectIssues`・`readyKeysToSuppress`・`formatImportToast`）

- 種別: 機能
- 出典: R8、R9、D7（ADR-0045）
- 確認方法: ① 自動テスト
- Given `importProjectIssues` が新規 2 件を作成して既存 1 件をスキップする条件、および `readyKeysToSuppress`・`formatImportToast`
- When (a) `importProjectIssues` を実行して返った `createdIds` を `readyKeysToSuppress({ kind: 'import', ids: createdIds })` に渡し、(b) `formatImportToast` に `(2, 1)`・`(2, 0)`・`(0, 3)`・`(0, 0)` を渡す
- Then (a) `createdIds` に作成された 2 タスクの ID が含まれ、`readyKeysToSuppress` がその 2 タスクの `task:<id>` を返す。(b) はそれぞれ次を返す:
  - `(2, 1)` → `'2 件をインポートしました（1 件は既存タスクのためスキップ）'`
  - `(2, 0)` → `'2 件をインポートしました'`
  - `(0, 3)` → `'新しくインポートする Issue はありませんでした（3 件は既存タスクのためスキップ）'`
  - `(0, 0)` → `'インポート対象の open Issue はありませんでした'`

## 画面の操作と表示（② Claude がローカル環境で確認）

`npm run dev` で起動したアプリで、確認用プロジェクト（または既存のテスト用プロジェクト）を用いて確かめる。

### AC-10. ヘッダーボタン・モーダル開閉・背面ロック・フォーカス復帰・リポジトリ 0 件時の無効化

- 種別: 機能
- 出典: R1、D3、D8
- 確認方法: ② Claude がローカル環境で確認
- Given (a) リポジトリが 0 件のプロジェクトのウィンドウ、(b) リポジトリが 1 件以上あるプロジェクトのウィンドウ
- When (a) ヘッダーを見る。(b) ヘッダーの「Issue をインポート」ボタンを押してモーダルを開き、背後のボード・ヘッダーをクリックまたは Tab で操作しようとしてから、閉じるボタン・Esc・背景クリックのそれぞれでモーダルを閉じる。さらにモーダルを開いた状態で（実行中でないときと実行中のとき）アプリメニューから「プロジェクト設定…」を選ぶ
- Then (a) 「Issue をインポート」ボタンが無効化されており、`title` 属性等でリポジトリ追加が必要な旨の案内が付いている。(b) モーダルが表示されて見出し「Issue をインポート」が出ており、表示中は背後のボード・ヘッダーを操作できない。閉じるボタン・Esc・背景クリックのいずれでもモーダルが閉じて「Issue をインポート」ボタンへフォーカスが戻る。実行中でないときに「プロジェクト設定…」を選んだときはモーダルが閉じてプロジェクト設定パネルが開き、「Issue をインポート」ボタンへフォーカスは戻らない。実行中に「プロジェクト設定…」を選んだときはモーダルが閉じない

### AC-11. 対象モード切替とリポジトリ選択（複数件 / 1 件）

- 種別: 機能
- 出典: R2、R3、D4、D6
- 確認方法: ② Claude がローカル環境で確認
- Given (a) リポジトリが 2 件以上あるプロジェクト、(b) リポジトリが 1 件のみのプロジェクト
- When それぞれ「Issue をインポート」モーダルを開く
- Then どちらでも対象モードのラジオボタン（「リポジトリ全件」/「自分にアサインされているもののみ」）が選べ（初期値は「リポジトリ全件」）、候補 Issue の個別選択リストは表示されない。(a) ではリポジトリのチェックボックス一覧が表示され、初期状態はすべて無選択で「インポート」ボタンは無効化されている。1 件以上チェックすると「インポート」ボタンが有効になる。(b) では対象リポジトリ名が表示され、初期状態から「インポート」ボタンが有効である

### AC-12. GUI からのインポート実行・二重実行防止・ボード反映・トースト・連続実行・エラー表示

- 種別: 機能・非機能
- 出典: R1、R2、R4、R5、R6、R7、R9、N1
- 確認方法: ② Claude がローカル環境で確認
- Given open Issue が存在するリポジトリを持つプロジェクト（確認用のタスクは確認後に完了にする）
- When (a) モーダルからインポートを実行し、実行中にモーダル内の操作部品を観察する。(b) エラー無しで完了した後、同じ条件でもう一度インポートを実行する。(c) 部分成功を起こして結果を観察する（例: 成功するリポジトリと取得失敗するリポジトリを選択して実行する。ローカル確認で失敗リポジトリが用意できない場合はテスト用差し替えで確認）。(d) 全体失敗を起こして結果を観察する（例: `PATH` を空にするか未認証状態で実行して `gh` 失敗を再現する）
- Then (a) 実行中は「インポート」ボタンが「インポート中…」で無効化され、対象モードのラジオボタン・リポジトリ選択チェックボックス・「閉じる」ボタンも無効化され、Esc・背景クリックでも閉じない。(b) 1 回目はモーダルが閉じてトーストに作成件数（およびスキップ件数）が表示され、作成されたタスクが Issue タイトルをそのままタイトルとし計算ステージに応じた列に矛盾警告なしで表示される。2 回目は新規作成が 0 件となり既存タスクとしてスキップされた旨のトーストが表示され、重複タスクが増えない。(c) 部分成功時はモーダルが開いたままとなり、作成件数・スキップ件数と失敗リポジトリのエラー一覧が表示される。(d) 全体失敗時はモーダルが開いたままとなり、エラー理由が表示される

## 通知（③ ユーザーの手動確認）

### AC-13. インポートで「着手可能」に入ったタスクの通知が出ない

- 種別: 機能
- 出典: R8、D7（ADR-0045）
- 確認方法: ③ ユーザーの手動確認（Claude は macOS の通知・通知センターを確実には確かめられないため）
- Given 「着手可能」になる open Issue（未タスク化）が 1 件以上あるプロジェクト
- When ヘッダーの「Issue をインポート」モーダルからインポートを実行し、完了後に「今すぐ更新」で取得を 1 回終える
- Then その間にインポートしたタスクについて「着手可能になりました」の macOS 通知が出ず、通知センターにも残らない
