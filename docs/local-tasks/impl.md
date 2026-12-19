# ローカルタスク — 実装詳細

仕様は `docs/local-tasks/design.md`。ここには実現方法と現在地だけを書く。

## 構成

| ファイル | 変更内容 |
| --- | --- |
| `src/shared/types.ts` | `PrState`、`LinkedPrView`、`LinkedIssueView`、`TaskView` を追加。`Card` に `kind` / `aliasKeys` / `task` を追加し、`repo` / `number` / `url` を nullable に。`PrData` / `PrView` は変えない |
| `src/shared/parse.ts` | `parseGithubRef(text, kind)` を追加 |
| `src/shared/task.ts`（新規） | タスクの純粋関数（下記「純粋関数の一覧」） |
| `src/shared/taskOps.ts`（新規） | `index.ts` から切り出した純粋関数（入力検証・エラー欄の組み立て・通知抑止の判定。下記「純粋関数の一覧」） |
| `src/shared/stage.ts` | `newlyReady` が `aliasKeys` も見るようにする。`computeCards` は `kind: 'issue'` と空の `aliasKeys` を付けるだけ。`toPrView` を export する（fetcher が open 一覧の PR を `LinkedPrView` に変換するため） |
| `src/main/db.ts` | `tasks` テーブルと `TaskStore` を追加。notes と同じ DB 接続を使う。`NotesStore.close()` は廃止し、DB は main の `will-quit` で `db.close()` する |
| `src/main/ghParse.ts` | `parsePrView` を追加。`parseIssueView` が url も返すようにする |
| `src/main/fetcher.ts` | `fetchAll(repos, tasks)`。タスク id・紐づけ Issue・PR を受け、open 一覧に無い紐づけ Issue / PR を個別に取得する |
| `src/main/index.ts` | タスクの IPC、取得後の reconcile と DB 反映、ボード組み立て、通知の抑止 |
| `src/shared/ipc.ts` / `src/preload/index.ts` | タスク操作の API |
| `src/renderer/src/App.tsx` / `CardView.tsx` / `TaskSection.tsx`（新規） / `PrRow.tsx`（新規） / `styles.css` | タスク作成 UI、タスクカードの表示と編集。`PrRow` と `refLabel` は `CardView.tsx` から `PrRow.tsx` に切り出す（`TaskSection.tsx` との循環 import を避けるため） |
| `src/shared/taskOps.test.ts` / `task.test.ts` / `parseRef.test.ts` / `stageAlias.test.ts` / `src/main/ghParse.test.ts`（すべて新規） | 新しい関数のテスト（下記「テスト」） |

## 技術的判断

### データモデル（SQLite）

> 版 2 以降のスキーマは `docs/db-review/impl.md` が正（この節は経緯として残す）。

```
tasks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  stage TEXT NOT NULL,              -- 保存済みステージ（5 値のどれか）
  last_computed_stage TEXT,         -- 前回の計算ステージ。計算ステージなしは NULL
  memo TEXT NOT NULL DEFAULT '',
  issue_repo TEXT, issue_number INTEGER,   -- 紐づけ Issue（0〜1 件）
  pr_repo TEXT, pr_number INTEGER,         -- 紐づけ PR（0〜1 件）
  created_at TEXT NOT NULL,
  done_at TEXT                      -- 完了日時。NULL なら未完了
)
CREATE UNIQUE INDEX tasks_open_issue ON tasks(issue_repo, issue_number)
  WHERE done_at IS NULL AND issue_repo IS NOT NULL;
CREATE UNIQUE INDEX tasks_open_pr ON tasks(pr_repo, pr_number)
  WHERE done_at IS NULL AND pr_repo IS NOT NULL;
```

- 1 Issue / 1 PR に未完了タスク 1 件まで、を部分ユニークインデックスで守る。違反は制約エラーを捕まえて「すでに別のタスクに紐づいています」に変換する
- 既存の `issue_notes` と同じ DB に `CREATE TABLE IF NOT EXISTS` で足す。既存データの移行は不要
- 完了は `done_at` を入れるだけで行は消さない。メモはタスクに残し、Issue 側へは戻さない
- Issue を紐づけるとき、同じトランザクションで `issue_notes` の該当メモをタスクのメモへ移し、`issue_notes` から消す。合わせ方は純粋関数 `mergeMemo`（タスク側が空なら Issue のメモ、両方あれば空行を挟んで後ろに足す）
- 合わせたメモが `MAX_MEMO_LENGTH` を超えても切り詰めずに保存する（メモを失わないため）。その後そのメモを編集して保存するときは、既存の長さ制限でエラーになるので短くしてもらう
- DB を開く処理を `openDatabase(userDataDir)` に切り出し、`openNotesStore(db)` と `openTaskStore(db)` に同じ接続を渡す。メモの移し替えは `TaskStore` 側で `db.transaction` を使う
- ステージの更新は 2 種類の SQL に分ける: 手動変更は `stage` だけ、reconcile は `stage` と `last_computed_stage` だけを更新する（行全体を書き戻さない）

### 型（`PrData` を変えない理由）

- 既存テスト `stage.test.ts` の `pr()` ヘルパーが `PrData` を組み立てているため、`PrData` に必須項目を足すと型チェックが落ちる。既存テストは直さない方針なので、PR の状態は紐づけ PR 用の別の型 `LinkedPrView`（`PrView` + `state: PrState`）にだけ持たせる
- `Card.repo` / `number` / `url` は Issue を統合したタスクでは Issue の値、Issue のないタスクでは `null`。既存の利用箇所は次のように分ける
  - メモ保存（`App.tsx`）: `kind === 'task'` ならタスクのメモ API、それ以外は既存の notes API
  - 通知本文（`index.ts`）: `repo` が null ならタスクのタイトルだけ
  - ヘッダー表示・`refLabel`（`CardView.tsx`）: Issue のないタスクはヘッダーに番号を出さない。`refLabel` の比較元は `card.repo ?? ''`
  - 並び替え: 下記「ボードの組み立て」

### 計算ステージと自動上書き（`src/shared/task.ts`）

- 計算ステージ（`computeTaskStage`）。紐づけ Issue / PR のどれかの状態が `unknown` なら結果も `'unknown'`
  - Issue が open でボード上にある → 既存の `decideStage` に、その Issue の未完了ブロッカー数・inProgress ラベル・担当者数と、PR 数 =「Issue を closing 参照する open PR」と「紐づけ PR（open のとき）」の和集合の件数を渡す
  - Issue が open だがボード上にない（open が 100 件を超えて一覧に入らず、個別取得で状態だけ分かった）→ `'unknown'`
  - Issue が closed、または Issue なし → 紐づけ PR が open なら `mergeWait`、それ以外は `null`
  - Issue を紐づけたタスクは、その回にどれかのリポジトリで PR 一覧の取得に失敗していたら `'unknown'`。`FetchResult` はリポジトリごとの成否を返さず、`prListFailed`（どれかのリポジトリで失敗なら true）の 1 つに集約する。PR 一覧の「失敗」には、PR 一覧の gh 呼び出しの失敗に加えて、PR 一覧の形式を解釈できなかった場合と、Issue 一覧が失敗して PR 一覧を捨てた場合も含める（`fetchRepo` の戻り値に成否フラグを足すだけで、PR を返すように作り替えはしない）
  - 依存関係が本文の「Blocked by」行で代用された Issue は、代用した結果をそのまま使う（unknown にしない）
- 状態が `unknown` になるのは次の場合だけ
  - 最後に成功した取得結果に含まれない紐づけ: 取得に失敗したリポジトリの Issue / PR、open 一覧に無く個別取得もしなかったもの（上限超過、個別取得の失敗、存在しない番号）、取得後に紐づけた新しい番号
  - PR 一覧の取得失敗（上記。Issue を紐づけたタスク）
  - 一度も取得に成功していないとき（取得前）
  - open 一覧にある Issue / PR を紐づけた場合は、紐づけ直後の組み直しで状態が分かる（open 一覧の結果は `linkedIssues` / `linkedPrs` に入っているため）
- `stageOf(computed, id)`: `Map.get(id) ?? 'unknown'` と書くと、計算ステージなしの `null` まで `'unknown'` になってしまう。`null`（計算ステージなし）と、マップに無い `'unknown'` を区別するために、`undefined` のときだけ `'unknown'` にする `stageOf` を足した
- reconcile（`reconcileStage`）: `computed === 'unknown'` なら何もしない。`computed !== last_computed_stage` のときだけ `last_computed_stage = computed` にし、さらに `computed !== null` なら `stage = computed` にする
- 矛盾（`isConflict`）: 計算ステージが 5 値のどれかで、保存済みステージと違うとき
- 新規タスクのステージは `ready`。紐付けを変えても `last_computed_stage` は触らない。紐づける前は NULL なので、紐づけで計算ステージができれば次の取得で「変わった」とみなされ自動で移る（design.md の決定どおり）

### reconcile を走らせる場所と、操作との競合

- reconcile と DB への書き込みは、ポーリング（と「今すぐ更新」）の取得完了時だけに行う。操作後の組み直しでは reconcile しない（design.md「ポーリングで変わったときだけ」）
- 取得完了後は、`await` の後に同期処理だけで「DB からタスクを読み直す → reconcile → 書き込み → ボード組み立て」を行う。better-sqlite3 は同期 API で、IPC ハンドラーもこの間には割り込めないので、取得中に手動で変えたステージは読み直しで反映され、上書きの判断はその値に対して行われる
- 取得中に紐づけた Issue / PR のうち、その取得の結果（open 一覧を含む）に入っていない新しい番号は `unknown` 扱いになり、その回は動かない。入っているものは状態が分かる
- 紐付けを変えた操作のあとは `refresh()` を呼ぶ。取得中なら、今の取得が終わった後にもう 1 回取得する（フラグで 1 回だけ予約する）。今の `refresh()` は取得中だと合流するだけなので、ここを変える
- main は最後に成功した `FetchResult` を持つ。一度も成功していない（起動直後・設定の読み込み失敗）ときは、紐づけを全部状態不明としてタスクカードだけを並べる
- gh の致命的エラー（未インストール・未認証）の回は、reconcile・通知の判定・`FetchResult` の保存をしない。エラー欄には致命的エラーのメッセージだけを出す（矛盾件数・上限超過件数は足さない）。Issue のカードは既存どおり前回の取得結果から組み立てたままにし、タスクの紐づけは全部状態不明として扱う（design.md「リポジトリの取得に失敗した」に当たるため、矛盾の警告を出さない）。致命的エラーが解消して取得に成功したら通常に戻る。状態不明として組み立てるため、致命的エラーの間はタスクカードに紐づけ Issue / PR の表示（PR の行・merged / closed のバッジ、統合していない Issue のタイトル・状態）と「完了にできます」が出ない。統合カードの Issue 側の情報（ブロッカー・担当者など）は前回の結果のまま出る
- メニューバーの「着手 !」の条件は既存と同じ意味に保つ。既存は「エラーがあり、かつカードが 0 件」。タスクカードは DB から常に出るので、カード数には GitHub 由来のカード（Issue カードと、Issue を統合したタスクカード）だけを数える
- 操作のあとは、最後に成功した取得結果と DB の最新のタスクからボードを組み直して `board:updated` を送る。エラー欄も組み直しのたびに作り直す（取得結果のエラー + 矛盾件数 + 個別取得の上限超過件数）。ただし致命的エラー・設定エラーがある間はそのメッセージだけにする（ショートカット登録失敗などの持続エラーは既存どおり前に付く）

### 「完了にできます」（`isCompletable`）

- 紐づけ Issue が closed、または紐づけ PR が merged / closed のとき true

### ボードの組み立て（`buildBoard`）

- `computeCards`（既存）で Issue のカードを作ったあと、`buildBoard` で:
  - 紐づけ Issue が open でボード上にあるタスクは、その Issue カードを置き換える。最後の取得の open 一覧にあれば、紐づけ Issue の状態が不明でも置き換える。その間のカードは保存済みステージに置き、「状態を取得できません」を出す。Issue 側の情報（ブロッカー・待たせているタスク・担当者・循環依存・依存の取得元・ゴール・Issue の closing PR）を引き継ぎ、`key` を `task:<id>`、`aliasKeys` を `[Issue の key]`、`title` をタスクのタイトル、`stage` を保存済みステージにする
  - それ以外のタスクは新しいカードとして足す。repo / number / url は紐づけ Issue があればその値、なければ null
  - 紐づけ PR が Issue の closing PR にも入っている場合は `prs` から除き、紐づけ PR の欄にだけ出す（「外す」ボタンは紐づけ PR にだけ付く）
  - 統合した Issue をブロッカー / 待たせているタスクとして表示するときの「現在位置」は、タスクの保存済みステージに差し替える
- 並び順: 既存のキー（ステージ → マージ可能な PR あり → リポジトリ → 番号）で並べる。統合カードは Issue の repo / number で並ぶ。Issue のないタスクは同じステージ・同じマージ可能区分の中で Issue のあるカードの後ろに、タスク id 順で並ぶ。マージ可能の判定には紐づけ PR も含める（open のものだけ）
- `buildBoard` は全カードを並べ直すので、`computeCards` の並び替えは今の Issue データ（repo が必ずある）で行ったままでよい。ただし `Card.repo` が nullable になると `a.repo.localeCompare(b.repo)` が型エラーになるため、`computeCards` の並び替えは `?? ''` で受ける。`computeCards` は `kind: 'issue'`、`aliasKeys: []`、`task: null` を付ける
- renderer は `aliasKeys` も ref に登録し、ブロッカーのリンクから統合カードへジャンプできるようにする

### メニューバーと通知

- 「着手 N」は stage が `ready` のカード全部（タスクを含む）
- `newlyReady` は、カードの `key` と `aliasKeys` のどれかが前回の「着手可能」集合にあれば新しくないとみなす。Issue をタスクに紐づけてカードの key が変わっても、alias に前の key があるので通知しない
- 手動で「着手可能」に移したとき、またはタスクを作ったとき（新規は `ready`）は、main が `task:<id>` を前回の「着手可能」集合に足す。次の取得で通知されない
- Issue の紐付けを外したとき・タスクを完了したときは、main がその Issue の key を前回の「着手可能」集合に足す。Issue のカードが「着手可能」で戻っても通知されない
- 初回の取得前（前回の集合が null）は、集合に足す処理は何もしない（初回は通知しないため）
- reconcile で `ready` に上書きされた場合は通知する（GitHub 側の変化なので）
- 通知はポーリングの取得完了時だけ判定する（操作後の組み直しでは判定しない）

### 取得（`fetcher.ts`）

- `fetchAll(repos, tasks)` に、未完了タスクの `{ id, issue, pr }[]`（タスク id・紐づけ Issue・PR）を渡す。`planLookups` がタスク id 順に並べるため、id も渡す
- 個別取得の対象は純粋関数 `planLookups` で決める: open 一覧に無く、Issue は Issue 一覧の取得に成功したリポジトリ、PR は PR 一覧の取得に成功したリポジトリのもの。Issue と PR を合わせて 1 回あたり 30 件まで。対象はタスク id の昇順（同じタスクは Issue → PR の順）に並べて先頭から取り、毎回同じタスクが選ばれるようにする。超えた分は取得せず件数を返す
  - Issue: `gh issue view <n> --repo <repo> --json number,title,state,url`
  - PR: `gh pr view <n> --repo <repo> --json number,title,url,state,statusCheckRollup,reviewDecision,mergeable`
- `FetchResult` の追加フィールド
  - `linkedIssues` / `linkedPrs`: 紐づけ Issue / PR ごとの解決結果（状態・タイトル・url、PR は CI / レビュー / コンフリクトも）を key 付きで返す。個別取得したものに加えて、open 一覧にある紐づけ Issue / PR も入る。入っていないものは `unknown`
  - `lookupOverflow`: 上限を超えて個別取得しなかった件数
  - `prListFailed`: どれかのリポジトリで PR 一覧の取得に失敗したか（「計算ステージ」節）
- open 一覧の PR は state を `OPEN` として `LinkedPrView` に変換する（`stage.ts` の `toPrView` を使う）

### IPC と入力の検証

- 追加する操作: `tasks:create(title)` / `tasks:rename(id, title)` / `tasks:setStage(id, stage)` / `tasks:linkIssue(id, text | null)` / `tasks:linkPr(id, text | null)` / `tasks:setMemo(id, memo)` / `tasks:complete(id)`。null は紐付けを外す
- タスクは `BoardSnapshot.cards` に載せて送る（タスクのメモも `TaskView` に入れる）。Issue を紐づけた操作のあとは、renderer が notes を取り直す（Issue のメモが移って消えるため）
- main 側で既存の IPC と同じく送り元を検証し、引数を検証する: id は正の整数、title は trim 後 1〜200 文字、stage は 5 値、memo は既存の `MAX_MEMO_LENGTH` 以下
- 紐付けの入力は純粋関数 `validateLinkInput(text, kind, repos)` で検証する: `parseGithubRef` → `REPO_NAME_RE` → `config.repos` に含まれるか。`owner/repo#123` は Issue / PR どちらにも使え、URL は Issue なら `/issues/`、PR なら `/pull/` だけを受ける。失敗したら理由を返し、renderer がカード内に出す
- Issue / PR が実在するかは紐づけ時には確認しない（design.md R5）
- すでに Issue（PR）が紐づいているタスクに別の Issue（PR）を紐づける呼び出しは main で拒否する（先に外してもらう。UI も「外すボタン、なければ入力欄」なので付け替えの経路はない）

### UI

- 上部バーに「＋ タスク」。押すとタイトル入力欄が出て、Enter で作成、Esc で取り消し
- `TaskSection.tsx` は、タスクカードの中に出すタスク固有の部分（タイトル編集・ステージ選択・紐付け・警告・完了ボタン）をまとめたコンポーネント。`CardView` が `card.task` があるときに描画する。タスク用の別の列やセクションは作らない
- タスクカード: タイトル（クリックで編集）、ステージの選択（5 値の select）、紐づけ Issue（番号・タイトル・状態、外すボタン、なければ入力欄）、紐づけ PR（既存の PR 行 + 状態バッジ「merged」「closed」+ 外すボタン、なければ入力欄）、矛盾の警告（「GitHub の状況では『〇〇』です」）、「状態を取得できません」、「完了にできます」、「完了」ボタン、メモ（既存の `Memo` コンポーネント）
- Issue を統合したタスクカードは、既存の Issue カードの表示（ブロッカーなど）も出す
- Issue カードには変更を入れない（タスク化のボタンは今回作らない）

### 純粋関数の一覧（テスト対象）

| 関数 | 場所 |
| --- | --- |
| `parseGithubRef` | `src/shared/parse.ts` |
| `validateLinkInput` / `mergeMemo` / `computeTaskStage` / `reconcileStage` / `isConflict` / `isCompletable` / `buildBoard` / `planLookups` | `src/shared/task.ts` |
| `isStage` / `stageOf` / `taskKey` / `isCardMergeable` | `src/shared/task.ts` |
| `isTaskId` / `parseTitle`（不正なら null。index.ts が例外に変える）/ `buildBoardErrors`（致命的エラーならそのメッセージだけ。それ以外は取得エラー + 矛盾件数 + 上限超過件数）/ `readyKeysToSuppress`（作成・手動で着手可能へ → `task:<id>`、Issue を外す・完了 → その Issue の key）/ `shouldShowTrayAlert`（エラーがあり、`kind === 'issue'` または `aliasKeys` ありのカードが 0 件なら「着手 !」）/ `selectBoardComputed`（致命的エラーの回は紐づけありを unknown、紐づけなしを null にする。それ以外は計算結果のまま） | `src/shared/taskOps.ts` |
| `newlyReady` の alias 対応（既存関数の変更） | `src/shared/stage.ts` |
| `parsePrView` / `parseIssueView` の url 対応（既存関数の変更） | `src/main/ghParse.ts` |

`planLookups` は fetcher から使うが、gh に依存しないので `src/shared/task.ts` に置く。`taskKey` と `taskOps.ts` の関数のテストは `src/shared/taskOps.test.ts` に書いた。

### テスト

- 新しいテストは新しいファイルに書く。既存のテストファイルは変更しない
  - `src/shared/task.test.ts`: task.ts の関数
  - `src/shared/parseRef.test.ts`: `parseGithubRef`
  - `src/shared/stageAlias.test.ts`: `newlyReady` の alias 対応
  - `src/main/ghParse.test.ts`: `parsePrView`、`parseIssueView` の url
  - `src/shared/taskOps.test.ts`: taskOps.ts の関数と `taskKey`
- テストファイルも `tsconfig.node.json` の型チェック対象なので、確認は `npm test` と `npm run typecheck` と `npm run lint` の 3 つ
- DB の読み書き・gh の呼び出し・IPC・画面はテストせず、動作確認で見る（design.md R7。整備は後続の GitHub Issue #1）

## 実装状況

- 完了: 「構成」表の全ファイルの実装、純粋関数のユニットテスト（`task.test.ts` / `parseRef.test.ts` / `stageAlias.test.ts` / `ghParse.test.ts`）。`npm run typecheck` / `npm run lint` / `npm test` は通過
- 未完了: アプリを起動しての動作確認（実装時は未実施）
- 完了（レビュー第 1 周の対応）: `taskKey` と `taskOps.ts` のテスト、致命的エラーの回の組み立て、メニューバー「着手 !」の判定
- 動作確認で見る点
  - タスクの作成・タイトル編集・ステージ変更・完了、Issue / PR の紐付けと外し（別リポジトリの Issue と PR、repos 外・形式違い・重複の拒否理由の表示）
  - Issue 紐づけでカードが統合され、Issue のメモがタスクへ移ること（notes の取り直し）
  - 計算ステージが変わったときだけ自動で列が移ること、矛盾の警告（カードとエラー欄の件数）
  - PR 一覧の取得失敗時・存在しない番号・100 件超のときに「状態を取得できません」になり列が動かないこと
  - 個別取得が 30 件を超えたときのエラー欄
  - 通知: 作成時・手動で着手可能に移したとき・Issue の紐づけ / 紐づけ解除 / 完了では通知されず、GitHub 側の変化では通知されること
  - メニューバーの「着手 N」にタスクが含まれること
  - merged / closed の PR のバッジと「完了にできます」
  - 既存の DB（issue_notes のみ）で起動して tasks テーブルが追加されること
  - gh 未認証（`gh auth logout`）にしたとき: エラー欄が gh のエラーだけになり、紐づけのあるタスクカードが「状態を取得できません」になること（紐づけの無いタスクには出ない）。起動直後から未認証なら「着手 !」、取得に成功した後に未認証になったら「着手 N」のままであること（既存と同じ）

## 既知の制約・TODO

- 完了したタスクを戻す・一覧で見る UI はない
- 個別取得は 1 回あたり 30 件まで。超えた分のタスクは自動移行しない
- 紐づけた後で config.json の `repos` からそのリポジトリを外すと、そのタスクはずっと「状態を取得できません」のまま（外すまで）
- open 一覧に無い Issue / PR や、取得後に紐づけた新しい番号は、再取得が終わるまでカードに「状態を取得できません」が出る（「取得中」との出し分けはしない）。open 一覧にあるものは紐づけ直後に状態が分かる
- README の更新は今回の範囲に入れていない

## レビュー指摘と対応

### 実装第 1 周（2026-12-18）

方針からの差分と、その対応（「技術的判断」に反映済み）。

- **差分:** `fetchAll(repos, tasks)` は `{ issues, prs }` ではなく `{ id, issue, pr }[]` を受ける。`planLookups` がタスク id 順に並べるため
- **差分:** `FetchResult` に `prListFailed` / `linkedIssues` / `linkedPrs` / `lookupOverflow` を追加。リポジトリごとの成否は main へ出さず `prListFailed` に集約した
- **差分:** `PrRow` / `refLabel` を `CardView.tsx` から新規 `PrRow.tsx` に切り出した（`TaskSection.tsx` との循環 import を避けるため）
- **差分:** `NotesStore.close()` を廃止し、DB は `will-quit` で `db.close()`
- **差分:** `task.ts` に `isStage` / `stageOf` / `taskKey` / `isCardMergeable` を追加。`stageOf` は null（計算ステージなし）と unknown を区別するため
- **差分:** `stage.ts` の `toPrView` を export（fetcher が open 一覧の PR を `LinkedPrView` にするため）
- **差分:** 紐づけ Issue が open 一覧にあれば、状態が不明でもカードを置き換え、「状態を取得できません」を出す

### レビュー第 1 周（2026-12-18）

lint = pass / typecheck = pass / test = pass（107 件）。docs 指摘 5 件（すべて即時修正）、code 指摘 44 件中、閾値以上 2 件 + 閾値未満の採用 1 件（仕様関連 0 件）

- **指摘:** 「方針」の旧記述（`fetchAll(repos, links)` / `{ issues, prs }`、リポジトリごとの成否を返す、FetchResult の追加フィールド未記載）が実装と食い違う
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 構成表・「計算ステージ」「取得」を実装に合わせて書き直した
  - **状態:** 対応済み
- **指摘:** `PrRow.tsx`、`toPrView` の export、`NotesStore.close()` 廃止、`isStage` / `stageOf` / `taskKey` / `isCardMergeable` が構成表・純粋関数の一覧に無い。`stageOf` の理由と `taskKey` のテスト未整備も未記載
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 構成表・純粋関数の一覧・「計算ステージ」に追記。`taskKey` のテストは次の実装周で追加（既知の制約に記載）
  - **状態:** 対応済み
- **指摘:** 「状態不明」の記述が実装より広い（open 一覧にある紐づけは直後に状態が分かる）
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 「計算ステージ」「reconcile を走らせる場所」「既知の制約」の 4 か所を直した
  - **状態:** 対応済み
- **指摘:** 「ボードの組み立て」の置き換え条件に、open 一覧にあれば状態不明でも置き換える旨が無い
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 置き換え条件に追記
  - **状態:** 対応済み
- **指摘:** 既知の制約の「`IssueKey` 型の説明コメントを直す」は `types.ts` で対応済み
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 既知の制約から削除
  - **状態:** 対応済み
- **指摘（code, 採点 80）:** design.md「新しく追加する関数にはテスト / 判定処理は純粋関数に切り出してテスト」に対し、`index.ts` の `parseTitle`・`isTaskId`・エラー欄メッセージの組み立て・通知抑止の判定（どの操作でどの key を抑止するか）が切り出されておらず、テストもない。`taskKey` のテストもない
  - **出所:** code（3b 由来）
  - **対応方針:** 純粋関数として `src/shared/task.ts`（または新しい shared モジュール）に切り出し、テストを書く。DB・IPC は対象外のまま
  - **状態:** 対応済み（新しい `src/shared/taskOps.ts` に切り出し、`taskOps.test.ts` で `taskKey` とともにテスト。通知抑止は操作の種類を渡す `readyKeysToSuppress`）
- **指摘（code, 採点 75）:** 致命的エラーの回も、前回の取得結果から作った矛盾件数・上限超過件数がエラー欄に出る。タスクカードにも古い矛盾警告が出る（コメントの「エラー欄にこれだけを出す」とも食い違う）
  - **出所:** code（3b 由来）
  - **対応方針:** 致命的エラーの回はタスクの紐づけを全部状態不明として組み立て、エラー欄は致命的エラーのメッセージだけにする（「reconcile を走らせる場所」節を更新済み）
  - **状態:** 対応済み（`composeBoard` が致命的エラーの回に computed と linkedIssues / linkedPrs を空にして組み立て、`buildBoardErrors` がメッセージだけを返す）
- **指摘（code, 採点 70・閾値未満だが採用）:** メニューバーの「着手 !」が、タスクが 1 件でもあると致命的エラー時に出なくなる（既存挙動の退行）
  - **出所:** code（3b 由来）
  - **対応方針:** 閾値未満だが、既存の挙動を壊す退行のためオーケストレーター判断で採用。既存と同じ意味（エラーがあり GitHub 由来のカードが 0 件）に保つ
  - **状態:** 対応済み（第 2 周で、エラーの有無だけで判定する形から既存と同じ意味の判定に直した。下記「レビュー第 2 周」）
- **閾値（75）未満で採用しなかった指摘:** 41 件。主なもの: タスク作成入力が blur で取り消される（45）、Draft PR を区別しない（50。既存の Issue カードも区別していない）、URL の末尾 `/files` やリポジトリ名の大文字小文字を受けない（50）、種別違いの番号を紐づけると理由なく状態不明になる（50）、TaskSection のエラー表示が成功時に消えない（50）、doRefresh の例外で読み込み中のまま（50）、保守性の指摘 22 件（最高 60）。design.md / impl.md で意図的に決めた挙動への指摘（付け替え時の `last_computed_stage`、長いメモ、完了時のメモ、PR 一覧失敗時の範囲、「完了にできます」の条件、README）は 0 点
- **採点の進め方:** 指摘 44 件を 1 件ずつ Haiku で採点する代わりに、観点のグループごとに 3 体の Haiku でまとめて採点した（起動数を抑えるため）

### レビュー第 2 周（2026-12-18）

- **指摘:** 「着手 !」の新しい条件（エラーの有無だけ）が既存の挙動を正しく写しておらず、design.md にない振る舞いを新しく決めていた（取得成功後の致命的エラーで「!」になる、持続エラーでカード 0 件でも「着手 0」になる）
  - **出所:** docs（3a 由来）
  - **対応方針:** 既存と同じ意味（エラーがあり GitHub 由来のカードが 0 件）に戻す。`updateTrayTitle` を 1 行修正（オーケストレーターが直接編集）し、impl.md の記述を直した
  - **状態:** 対応済み
- **指摘:** エラー欄の組み直しの記述に、致命的エラー時の例外が無い
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 「reconcile を走らせる場所」節に追記
  - **状態:** 対応済み
- **指摘:** 致命的エラー時に紐づけ表示と「完了にできます」が消えることが読み取れない
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 同節に追記し、動作確認で見る点にも加えた
  - **状態:** 対応済み
- **指摘（軽微）:** 「テスト」節の一覧に `taskOps.test.ts` が無い
  - **出所:** docs（3a 由来、3a-fix で即修正済み）
  - **対応方針:** 追記
  - **状態:** 対応済み
- **指摘（code, 確度 85）:** 致命的エラーの回と設定エラーの間、`composeBoard` が computed を空の Map にするため、紐づけの無いタスクにも「状態を取得できません」が出る（`stageOf` が Map に無い id を unknown にする）。第 2 周で入った退行
  - **出所:** code（3b 由来。第 2 周は差分が小さいので 5 レンズではなく 1 体の簡易レビューにした）
  - **対応方針:** 致命的エラーの回は、紐づけのあるタスクだけを unknown、紐づけの無いタスクは null（計算ステージなし）にする
  - **状態:** 対応済み（`selectBoardComputed` を `composeBoard` から呼ぶ）
- **指摘（code, 確度 60・閾値未満だが採用）:** 第 2 周で直した判定（「着手 !」の条件、致命的エラーの回の計算ステージの選び方）が index.ts の中にあり、テストが無い。上の退行もこのテストの無い分岐で起きた
  - **出所:** code（3b 由来）
  - **対応方針:** design.md「判定処理は純粋関数に切り出してテスト」に当たるため採用。2 つの判定を `taskOps.ts` に純粋関数として切り出してテストする
  - **状態:** 対応済み（`shouldShowTrayAlert` / `selectBoardComputed` を `taskOps.ts` に切り出し、`taskOps.test.ts` にテストを追加）

### レビュー第 3 周（2026-12-18）

lint = pass / typecheck = pass / test = pass（130 件）。docs レビューは skip（impl.md は「純粋関数の一覧」への関数名の追記と状態の更新だけで、方針の節は変えていない）。code レビューは差分が小さいので 1 体の簡易レビューにした。指摘 0 件

### upfront レビュー（2026-12-18）

- **指摘:** Issue のないタスクカードで `Card.repo` / `number` の扱いが未定（メモ保存・通知本文・並び替え・ヘッダーが前提にしている）
  - **出所:** docs
  - **対応方針:** nullable にし、利用箇所ごとの分け方を「型」に記載
  - **状態:** 対応済み
- **指摘:** `PrData.state` を必須にすると既存テストの型チェックが落ちる
  - **出所:** docs
  - **対応方針:** `PrData` は変えず、紐づけ PR 用の `LinkedPrView` にだけ state を持たせる
  - **状態:** 対応済み
- **指摘:** 操作後の組み直しで reconcile するか、取得との競合、refresh の合流、エラー欄の作り直しが未記載
  - **出所:** docs
  - **対応方針:** 「reconcile を走らせる場所と、操作との競合」に記載
  - **状態:** 対応済み
- **指摘:** open なのに一覧に無い Issue（100 件超）の扱いが未記載
  - **出所:** docs
  - **対応方針:** 計算ステージを `'unknown'` にする（design.md R5 の決定）
  - **状態:** 対応済み
- **指摘:** 同じ PR の重複、closing PR と紐づけ PR の重複の扱いが未記載
  - **出所:** docs
  - **対応方針:** 前者は design.md R2（1 PR に未完了タスク 1 件まで）。後者は「ボードの組み立て」に記載
  - **状態:** 対応済み
- **指摘:** 並び順の書き方が矛盾している
  - **出所:** docs
  - **対応方針:** 「ボードの組み立て」の並び順を書き直した
  - **状態:** 対応済み
- **指摘:** 紐づけでメモを移した後、renderer が notes を取り直す方針がない
  - **出所:** docs
  - **対応方針:** Issue を紐づけた操作のあとに notes を取り直す
  - **状態:** 対応済み
- **指摘:** テストファイルの置き場所と型チェックの扱いが未記載
  - **出所:** docs
  - **対応方針:** 「テスト」に記載
  - **状態:** 対応済み
- **指摘:** 仕様の判断が必要なもの（1 Issue 1 タスク、同じ PR の重複、閉じない PR の数え方、通知、状態不明の扱い、完了時のメモ、テスト範囲）
  - **出所:** docs
  - **対応方針:** design.md の未決事項 R1〜R7 でユーザーが決定済み
  - **状態:** 対応済み

### upfront 再レビュー（2026-12-18）

- **指摘:** 仕様の判断が必要なもの（PR 一覧の取得失敗時の扱い、紐づけ直後の自動移行、Issue カードが戻ったときの通知、作成時の通知、上限超過のエラー欄表示、Issue closed + PR open）
  - **出所:** docs
  - **対応方針:** ユーザーに確認し design.md に転記。impl.md の「計算ステージ」「メニューバーと通知」に反映
  - **状態:** 対応済み
- **指摘:** `Card.repo` を nullable にすると `computeCards` の並び替えが型エラーになる。`task: null` の付与も未記載
  - **出所:** docs
  - **対応方針:** 「ボードの組み立て」に記載
  - **状態:** 対応済み
- **指摘:** 合わせたメモが長さ上限を超えたときの扱いが未定
  - **出所:** docs
  - **対応方針:** 切り詰めずに保存する（メモを失わない）
  - **状態:** 対応済み
- **指摘:** 個別取得が上限を超えたとき、どれを取るかが未定
  - **出所:** docs
  - **対応方針:** タスク id 昇順で固定
  - **状態:** 対応済み
- **指摘:** NotesStore と TaskStore で DB 接続を共有する方法が未記載
  - **出所:** docs
  - **対応方針:** `openDatabase` を切り出して両 store に渡す
  - **状態:** 対応済み
- **指摘（軽微）:** マージ可能の判定は open の PR だけ、テストファイルの分け方、`IssueKey` の説明、紐づけ直後の「状態を取得できません」表示
  - **出所:** docs
  - **対応方針:** それぞれ該当節・既知の制約に記載
  - **状態:** 対応済み
- **指摘（軽微）:** Issue カードにタスク化ボタンを作らないことを design.md に記録するとよい
  - **出所:** docs
  - **対応方針:** 対応見送り。要件に無い機能を作らないだけで、design.md の決定事項にする性質のものではないため、impl.md の UI 節の記載にとどめる
  - **状態:** 対応見送り

### upfront 第 3 レビュー（2026-12-18）

- **指摘:** PR 一覧の成否の判定範囲（Issue 一覧失敗で PR を捨てる経路・解釈失敗）と、`planLookups` の「成功したリポジトリ」の意味が未記載
  - **出所:** docs（3a-fix で即修正）
  - **対応方針:** 「計算ステージ」「取得」に記載
  - **状態:** 対応済み
- **指摘:** 取得に一度も成功していないとき・gh の致命的エラーのときの組み立てが未記載
  - **出所:** docs（3a-fix で即修正）
  - **対応方針:** 最後に成功した結果を持つ。致命的エラーの回は reconcile・通知・保存をしない
  - **状態:** 対応済み
- **指摘:** 紐づけ済みのタスクに別の番号を紐づける IPC 呼び出しの扱い
  - **出所:** docs（3a-fix で即修正）
  - **対応方針:** main で拒否（UI と一致し、仕様判断が要らない）
  - **状態:** 対応済み
- **指摘（軽微）:** `parseIssueView` の url 対応のテスト、repos から外したリポジトリの制約、`TaskSection.tsx` の役割、初回取得前の集合
  - **出所:** docs（3a-fix で即修正）
  - **対応方針:** それぞれ該当節に記載
  - **状態:** 対応済み
