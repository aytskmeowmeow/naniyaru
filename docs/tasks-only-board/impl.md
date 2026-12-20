# ボードにはタスクだけを表示する — 実装詳細

design.md: `docs/tasks-only-board/design.md`

## 構成

| ファイル                                     | 変更内容                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/shared/types.ts`                        | `Card` から `kind` を消し、`task` を `TaskView`（null なし）にする。`aliasKeys` は残す。取得結果から計算した Issue ごとの情報を表す型 `ComputedIssue` を足す（カードではない）                                                                                                                                                       |
| `src/shared/stage.ts`                        | `computeCards` を `computeIssues` に改名し、戻り値を `ComputedIssue[]` にする（計算の中身と並び順は変えない）。`newlyReady` から `aliasKeys` の判定を消す                                                                                                                                                                            |
| `src/shared/task.ts`                         | `buildBoard` はタスクのカードだけを返す（入力を `issues: ComputedIssue[]` にし、Issue のカードを出さない）。`TaskStageInput.issueCard` の型を `ComputedIssue` にする。`mergeMemo` を消す。`isCardMergeable` は `task` が null にならない前提にする                                                                                   |
| `src/shared/taskOps.ts`                      | `shouldShowTrayAlert` を消す。`ReadyNoticeOp` から `unlinkIssue` / `complete` を消す。新しい純粋関数 `remainingLinkSuppressed` を足す（D9）                                                                                                                                                                                          |
| `src/shared/project.ts`                      | `shouldShowProjectsTrayAlert` の入力を `{ fetchFailed, cards }` にし、条件を D8 にする。`excludeSuppressedRepos` / `remainingSuppressedRepos` を消す                                                                                                                                                                                 |
| `src/shared/ipc.ts` / `src/preload/index.ts` | `notesGetAll` / `notesSet`・`getNotes` / `setNote` を消す                                                                                                                                                                                                                                                                            |
| `src/main/fetcher.ts`                        | `RepoFetch` に `failed`、`FetchResult` に `fetchFailed` を足す（D8）。PR 一覧の解釈の失敗をエラー欄に出す。`lookupLinked` の失敗を `RepoError[]` で返し、`FetchResult.errors` に足す。`FetchResult.issueRepos` を消す（通知抑止の解除にしか使っていない）                                                                            |
| `src/main/index.ts`                          | `computeStages` / `composeBoard` を `computeIssues` と新しい `buildBoard` に合わせる。`updateTrayTitle` を D8 の条件にする（`globalError` があれば「取得の失敗」）。`ProjectRuntime.suppressRepos` を消し、`linkSuppressKeys` を足す（D9）。notes の IPC と `openNotesStore` の呼び出しを消す                                        |
| `src/main/db.ts`                             | ファイル名は `naniyaru.db` のまま。古い DB の見分けと削除はアプリでは行わない（D10）。`MIGRATIONS` を新しい版 1 の 1 段だけにする（`migrateToV1` / `migrateToV2` / `backupBeforeV2` / `hadTasksTable` を消す。`Migration` の `before` と `migrate` の仕組みは残す）。`NotesStore` / `openNotesStore` と、`linkTx` のメモの移動を消す |
| `src/renderer/src/App.tsx`                   | `notes` の state、`getNotes` / `setNote` の呼び出し、紐づけ後のメモの取り直しを消す。`memo` は `card.task.memo`、`saveMemo` は `setTaskMemo` だけにする。ハイライトの `aliasKeys` はそのまま                                                                                                                                         |
| `README.md`                                  | D11: ボードの説明と動作確認の手順を、タスクに Issue を紐づけて確かめる形にする。古い DB を消す手順は書かない。`db.ts` の説明の 1 行も D3 に合わせて直した                                                                                                                                                                            |
| `src/renderer/src/CardView.tsx`              | `task` が null のときの分岐（タイトルだけの見出し、`card-num` の空文字）を消す。`aliasKeys` の `registerRef` はそのまま                                                                                                                                                                                                              |
| テスト                                       | 「テスト計画」の節                                                                                                                                                                                                                                                                                                                   |

## 技術的判断

### Card 型の整理

- `kind` は消す。ボードのカードは全部タスクになり、`kind` を見ていたのは `shouldShowTrayAlert` だけで、それも D8 で消えるため
- `task` は null なしにする。renderer の「Issue のカード」用の分岐（`CardView` の見出し、`App` の `notes`）が型の上で消え、残しても到達しないコードになるのを防げる
- `aliasKeys` は残す。ブロッカーや「待たせているタスク」は Issue の key（`owner/repo#n`）で持っていて、ジャンプ（`App.jumpTo`）とハイライトは `aliasKeys` を経由して、その Issue を紐づけたタスクのカードを見つけているため。中身は今と同じく「紐づけた Issue が open 一覧にあるとき、その Issue の key を 1 つ」にする（今の表示と同じ条件。ジャンプできる範囲を変えない）
- `repo` / `number` / `url` は今どおり null ありのまま（Issue のないタスク）
- `buildBoard` の `replaced`（同じ Issue を 2 つのタスクが紐づけたとき最初のタスクだけが Issue の情報を受ける処理）は廃止する。Issue に紐づく未完了のタスクは 1 件まで（ADR-0003）を `linkTx` が守っていて起きないため

### computeCards の残し方

- `computeIssues(input): ComputedIssue[]` として残す。中身（open の Issue ごとの計算ステージ・未完了のブロッカー・待たせている Issue・循環・PR）は変えない。使うのは 2 か所: タスクの計算ステージ（`computeTaskStage` の `issueCard`）と、タスクのカードに載せる Issue の情報（`buildBoard`）
- 改名するのは、戻り値がもうカードではないため。`ComputedIssue` は今の `Card` のうち Issue 由来の項目（`key` / `repo` / `number` / `title` / `url` / `stage` / `labels` / `assignees` / `openBlockers` / `blocking` / `prs` / `goal` / `inCycle` / `depSource`）だけを持ち、`repo` / `number` / `url` は null なし
- 並び順の処理は残す（テストがあり、消すと変更が広がる。表示の並びは `buildBoard` が決めるので影響しない）
- `buildBoard` の「統合した Issue をブロッカーとして出すときの現在位置はタスクのステージ」（`relocate`）は残す。タスクのカードのブロッカーの表示が変わらないようにするため
- タスクになっていない Issue がブロッカーのときの現在位置は、今どおりその Issue の計算ステージ（`placeOf`）。ジャンプは「ボードにありません」のトーストになる（D6。新しい表示は作らない）

### D7: 「着手 N」とボード外のブロッカーの件数

- D1 でボードのカードがタスクだけになるので、`sumReady`（`Pick<Card, 'stage'>`）と `countOffBoardBlockerCards`（`Pick<Card, 'openBlockers'>`）はコードを変えずに D7 を満たす。どちらも `kind` を見ておらず、渡されるカードの絞り込みは `buildBoard` が受け持つ
- テストは、`project.test.ts` の `card` の fixture から `kind` を外し、Issue のカードとして作っていたもの（`sumReady` の `a#1` など）を Issue を紐づけたタスクのカードに読み替えるだけで足りる。「タスクになっていない Issue を数えない」ことは `buildBoard` のテスト（カードにならない）で確かめる

### D8: 「gh での取得が失敗した」の判定

取得結果のエラーは今どれも `RepoError`（文言だけ）で区別が無いので、「失敗」を印として別に持たせる（`fetchRepo` の分岐は `RepoFetch.failed`、個別取得は `lookupLinked` が返すエラーの有無）。

| 状況                                                                                                          | エラー欄                                                                         | 分類                                                     |
| ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 致命的な gh エラー（未インストール・未認証。`FetchResult.fatal` → `globalError`）                             | 全ウィンドウにそのメッセージだけ                                                 | 失敗（`globalError` で見る）                             |
| config.json の読み込みエラー（`configErrorMessage`。取得そのものをしない）                                    | `globalError` として出る（今どおり）                                             | 失敗（`updateTrayTitle` で数える）                       |
| `gh issue list` の失敗（「Issue を取得できません」）                                                          | 出る。`issues: null`                                                             | 失敗（`failed`）                                         |
| Issue 一覧の解釈の失敗（「Issue 一覧の形式を解釈できませんでした。」）                                        | 出る。`issues: null`                                                             | 失敗（`failed`）                                         |
| `gh pr list` の失敗（「PR を取得できません」）                                                                | 出る。`prsOk: false`                                                             | 失敗（`failed`）                                         |
| PR 一覧の解釈の失敗                                                                                           | 今は出ない。「PR 一覧の形式を解釈できませんでした。」を足す。`prsOk: false`      | 失敗（`failed`）                                         |
| 紐づけ Issue / PR の個別取得（`lookupLinked`）の失敗: `gh issue view` / `gh pr view` の失敗、出力の解釈の失敗 | 今は出ない。下の文言を足す。そのタスクが状態不明になる扱い（ADR-0008）は今どおり | 失敗（`fetchFailed`）                                    |
| 別のリポジトリにあるブロッカーの個別取得（`resolveUnknownStates`）の失敗                                      | 出ない（今どおり。そのブロッカーは状態不明）                                     | 数えない（D8）                                           |
| open の Issue の 100 件超                                                                                     | 出る                                                                             | 警告                                                     |
| 依存関係の取得の失敗（本文の「Blocked by」で代用）                                                            | 出る                                                                             | 警告                                                     |
| 個別取得の上限超過（`lookupOverflow`）・ステージの矛盾（`buildBoardErrors`）                                  | 出る                                                                             | 警告（取得に失敗したのではなく、取りに行かなかっただけ） |
| ボード外のブロッカー                                                                                          | 出る                                                                             | 別の条件（今どおり「!」）                                |

- `RepoFetch.failed` を、表の `failed` の分岐で true にする（`issues: null` で返す 2 か所、`gh pr list` の失敗、PR 一覧の解釈の失敗。致命的の回は返り値が `fatal` を持つので false のまま）
- `fetchRepo` の PR 一覧の解釈の失敗は、`parsePrList` が null のとき `errors` に `{ repo, message: 'PR 一覧の形式を解釈できませんでした。' }` を足し、`failed = true` にする（`prsOk` は今どおり false）
- `lookupLinked` は `RepoError[]` を返すようにし、`fetchAll` が `errors` に足す。失敗の判定は 2 つで、`runGh` が `!res.ok`（存在しない番号の紐づけもここ）と、`parseIssueView` / `parsePrView` が null（解釈の失敗）
  - 文言と、同じ文言を 1 件にまとめるかは、D8 で実装に任せられている。エラー欄は `RepoError.repo` を「repo: 」と前に付けて出す（`App.tsx` で確認済み）ので、文言には repo を繰り返さず、番号だけを入れる。この実装では次の文言にする（`RepoError.repo` は紐づけの repo）:
    - `紐づけた Issue #${number} を取得できません: ${gh のメッセージ}` / `紐づけた PR #${number} を取得できません: ${gh のメッセージ}`（表示は「owner/repo: 紐づけた Issue #3 を取得できません: …」）
    - 解釈の失敗: `紐づけた Issue #${number} の形式を解釈できませんでした。`（PR も同様）
  - 同じ Issue / PR を複数のタスクが紐づけていると同じ文言が並ぶので、文言が同じものは 1 件にする
  - `REPO_NAME_RE` に合わない repo の早期 return は、gh を呼んでいない（保存値の不正）ので失敗に数えない（今どおり黙って状態不明）
  - 個別取得の gh エラーの種類（未認証など）は区別せず、すべて通常の失敗として扱う。致命的エラーは一覧取得の段階で拾われ、ここまで来ないため
- `resolveUnknownStates`（別のリポジトリにあるブロッカーの個別取得）は変えない。失敗しても `errors` にも `fetchFailed` にも入れない（D8）
- `FetchResult.fetchFailed = results.some((r) => r.failed) || lookupErrors.length > 0`（致命的の回は false。致命的は `globalError` で見る）。`prListFailed`（PR の状態不明の判定に使う既存の値）は変えない
- 存在しない番号を紐づけたままだと、紐づけを外すかなおすまで毎回の取得で失敗になり、「着手 !」が出続ける。これは D8 で受け入れた挙動（design.md D8）
- プロジェクトの「取得の失敗」は `updateTrayTitle` で `globalError !== null || (rt.lastFetch?.fetchFailed ?? false)` とする（D8。config.json の読み込みに失敗している間はプロジェクトが 1 件以上あっても「!」）
  - `globalError` に入るのは gh の致命的エラー（`doRefreshProject` の `setGlobalError`）と config.json の読み込みエラー（起動時の代入）の 2 つだけ（`index.ts` で確認済み）。読み込みエラーの間は `doRefreshProject` が `!config` で `'skipped'` を返して取得しないので、`globalError` が致命的エラーで上書きされたり `null` に戻されたりすることはない。そのため 2 つを場合分けせず、どちらも「取得の失敗」として 1 つの条件で足りる
  - ショートカットの登録失敗は `persistentErrors` 側なので `globalError` に入らない（プロジェクトが 1 件以上あるときは「!」にならない。D8 の「プロジェクトが 0 件で、全体のエラーがある」の条件でだけ効く）
  - `lastFetch` は致命的の回には上書きされず、それ以外の回には毎回上書きされる。リポジトリを外した直後は、外したリポジトリの失敗が次の取得まで残るが、外した直後に取得し直すので受け入れる（エラー欄の `result.errors` も今同じ動き）
- `shouldShowProjectsTrayAlert(projects: { fetchFailed: boolean; cards: Pick<Card, 'openBlockers'>[] }[], globalErrorCount)`: 0 件なら `globalErrorCount > 0`（config.json の読み込みエラー・ショートカットの登録失敗もここに入る。呼び出し側の数え方は今どおり）、1 件以上なら `fetchFailed || countOffBoardBlockerCards(cards) > 0` のプロジェクトが 1 つでもあれば真。呼び出し側（`updateTrayTitle`）が、各プロジェクトの `fetchFailed` に上の「取得の失敗」を渡す。エラーの件数は入力から外す（警告では出さないため）
- 印を `RepoError` に持たせず `FetchResult` の boolean にするのは、エラー欄の表示（文言の並び・`persistentErrors` との合成）に触れずに済むため

### D9: Issue の紐づけで着手可能になったときは通知しない

- 紐づけの直後にはステージは変わらず、次の取得の `reconcileTasks` で計算ステージが入って「着手可能」に動く。今の `suppressReadyNotice`（`prevReadyKeys` に足す）は、足した後の最初の取得で `prevReadyKeys` が作り直されて消える。紐づけが取得の途中に入ると、その取得では紐づけた Issue の状態が取れず（`fetchAll` に渡したタスクに紐づけが無い）状態不明になり、次の取得で着手可能になって通知されてしまう
- そのため `ProjectRuntime.linkSuppressKeys: Set<IssueKey>` を持ち、計算ステージが決まるまで抑止を続ける
  - `linkTask` で `kind === 'issue'`・`ref !== null`・結果が ok のとき、`taskKey(id)` を足す
  - `doRefreshProject` で、通知の判定を `newlyReady(prevReadyKeys ∪ linkSuppressKeys, cards)` にし、その後 `linkSuppressKeys = remainingLinkSuppressed(linkSuppressKeys, cards)` にする
  - `remainingLinkSuppressed(pending, cards)`: カードがあり、`card.task.unknown` が true（まだ計算ステージが決まっていない）key だけを残す。計算ステージが決まった回には、同じ回の `reconcileTasks` でステージが動き済みなので、そこで抑止を外してよい。カードが無い（完了した）key も外す
  - 致命的の回は `doRefreshProject` が通知の判定の前に返るので、抑止は残る
  - 前回が null（初回の取得前）の間は今どおり通知しない
- PR の紐づけは対象にしない（D9 は Issue の紐づけだけ。PR を付けて着手可能になることは無い）
- 消す抑止: `unlinkIssue` / `complete`（`readyKeysToSuppress`）、リポジトリの追加・プロジェクトの作成の `suppressRepos`（`excludeSuppressedRepos` / `remainingSuppressedRepos` / `newRuntime` の引数 / `addRepo` / `projectsRemoveRepo` の処理）。どれも Issue のカードが現れるのを抑える仕組みで、Issue のカードが無くなると働く先が無いため
- 残す抑止: `create` / `setStage`（今どおり）
- `newlyReady` の `aliasKeys` の判定は消す。`prevReadyKeys` はカードの key（`task:<id>`）だけから作られ、Issue の key が入らなくなるため

### D10: DB の作り直し

**古い DB の扱い**

DB のファイル名は `naniyaru.db` のまま（D10）。古い DB の見分けと削除はアプリでは行わない。ユーザー（使っているのは 1 人だけ）が、アプリを消して入れ直すときに、古い DB を手で消す（手順は design.md D10）。古い DB を消さずに起動したときの振る舞いは考えない（基本方針）ので、`openDatabase` は今の流れ（開く → `journal_mode = WAL` → `foreign_keys = OFF` → `migrate` → `foreign_keys = ON`）のままにする。

**移行の段**

- `Migration`（`before?` / `run`）・`migrate`・段ごとのトランザクション・`foreign_keys` の OFF → ON は残す（ADR-0039。今後の移行のため）
- `MigrationContext` は `{ db, userDataDir }` にする。`hadTasksTable` はバックアップの判定にしか使っていなかったので消す
- `MIGRATIONS = [{ run: createV1 }]`。`createV1` は今の版 2 のスキーマ（`stages` と 5 値、`projects`、`project_repos`、`tasks`、`task_github_links` と索引、`task_urls` と索引、`archived_projects`、`archived_tasks`、`archived_task_github_links`、`archived_task_urls`、`app_state`）を `CREATE TABLE`（`IF NOT EXISTS` なし）でこの順に作る（`app_state` が最後。移行の失敗のテストが、先に置く `app_state` との衝突で最後の文を失敗させるため）。`issue_notes` は作らない
  - 版 2 の段にあった、旧テーブルからの写し・`sqlite_sequence` の引き継ぎ・`foreign_key_check` は要らない（空の DB に作るだけ）
- `readStageNames` と起動時のステージの突き合わせ（ADR-0034）は今どおり
- 古い DB を手で消した後の空の DB には `app_state` の `configReposImported` が無く、プロジェクトも 0 件なので、config.json の `repos` の取り込み（ADR-0014）が今の処理のまま働く（D4）

### D3: Issue のメモ

- `NotesStore` / `openNotesStore`、`notes` の IPC・preload、renderer の `notes`、`linkTx` の `selectNote` / `deleteNote` とメモの移動、`mergeMemo` を消す
- `TaskStore.linkIssue` のコメント（「Issue のメモをタスクのメモへ移す」）を直す。タスクのメモ（`setTaskMemo`）は変えない

## 実装ステップとコミット分割案

各コミットで typecheck・lint・テストが通る順にする。

1. メニューバーの「着手 !」の条件（D8）: `fetcher.ts` の `failed` / `fetchFailed`、PR 一覧の解釈の失敗と `lookupLinked` の失敗のエラー欄への追加、`shouldShowProjectsTrayAlert` の新しい条件、`shouldShowTrayAlert` の削除、`updateTrayTitle`（config.json の読み込みエラー中も「!」）、テスト。`kind` を見る唯一の処理を先に消すので、次のコミットで `kind` を消せる
2. ボードにはタスクのカードだけ（D1・D2）: `Card` の整理と `ComputedIssue`、`computeIssues`、`buildBoard`、`computeStages` / `composeBoard`、renderer の `task` が null の分岐と `notes` の state、テスト
3. 通知の抑止（D9）: `linkSuppressKeys` と `remainingLinkSuppressed`、`unlinkIssue` / `complete` / `suppressRepos` の削除、`newlyReady` の `aliasKeys` の判定の削除、`FetchResult.issueRepos` の削除、テスト
4. Issue のメモの廃止（D3）: `NotesStore`、notes の IPC・preload、`linkTx` のメモの移動、`mergeMemo`、テスト（DB の `issue_notes` テーブルはこの時点では残る。読み書きしなくなるだけ）
5. DB の作り直し（D4・D10）: 新しい版 1 の段（`MIGRATIONS` を 1 段だけにし、版 2 用の処理を消す）、`db.test.ts` の書き換え

## テスト計画

### 足すテスト

- `remainingLinkSuppressed`（`src/shared/taskOps.test.ts`、新しい関数）: 状態不明のタスクの key は残す / 計算ステージが決まった（`unknown` が false）key は外す / カードが無い key は外す / 空なら空
- D9 の流れ（同じファイル）: 紐づけで抑止中の key を `prevReadyKeys` と合わせて `newlyReady` に渡すと、着手可能になったそのタスクを返さない
- `fetchAll` の失敗の判定（`src/main/fetcher.test.ts`、新しいファイル。今 fetcher のテストは無い。`vi.mock('./gh')` で `runGh` を差し替え、引数の先頭（`issue list` / `pr list` / `issue view` / `pr view` / `api graphql`）で返す結果を分ける）:
  - 全部成功なら `fetchFailed` が偽で `errors` が空
  - `issue list` の失敗 / Issue 一覧の解釈の失敗 / `pr list` の失敗 / PR 一覧の解釈の失敗（不正な JSON）で、それぞれ `fetchFailed` が真になり、`errors` に該当の文言が入る。PR 一覧の解釈の失敗は新しいケース
  - 紐づけ Issue が open 一覧に無く、`issue view` が失敗すると `fetchFailed` が真、`errors` に「紐づけた Issue …を取得できません」が入り、`linkedIssues` にその key が無い。同様に `pr view` の失敗、`issue view` / `pr view` の出力の解釈の失敗
  - 同じ Issue を 2 つのタスクが紐づけて失敗しても、エラー欄の文言は 1 件
  - 警告だけ（open の Issue が上限件数、依存関係の取得の失敗、個別取得の上限超過）では `fetchFailed` が偽
  - 別のリポジトリにあるブロッカーの個別取得（`resolveUnknownStates`）が失敗しても `fetchFailed` が偽で、`errors` に何も足されない（D8）
  - 致命的（未認証）の回は `fatal` が入り `fetchFailed` が偽
- `shouldShowProjectsTrayAlert`（`src/shared/project.test.ts`、条件の書き換え）: `fetchFailed` のプロジェクトがあれば真 / 警告だけ（`fetchFailed` が偽、ボード外のブロッカーなし）なら偽 / ボード外のブロッカーがあれば真 / 1 件以上あるときは全体のエラーだけでは偽 / 0 件のときは全体のエラーの有無（今どおり）
- `buildBoard`（`src/shared/task.test.ts`）: タスクになっていない Issue はカードにならない / Issue を紐づけたタスクのカードに Issue の情報（ラベル・担当者・ブロッカー・PR・ゴール・循環・依存の取得元）と `aliasKeys` が載る / 紐づけ Issue が open 一覧に無ければ Issue の情報も `aliasKeys` も無い
- 新しい版 1（`src/main/db.test.ts`。`openDatabase` の流れ）:
  - 新しい DB に `issue_notes` が無い（D3）
  - 「開き直してもデータが消えない」「空のフォルダで版 1 の空の DB になる」は、既存の `describe('版ごとの移行（ADR-0039）')` のテスト（`LATEST_VERSION = 1` にして残す）で足りるので、足さない
- Issue を紐づけてもタスクのメモが変わらない（`src/main/db.test.ts`。D3。ADR-0012 の describe の置き換え）

### 書き換え・削除する既存のテスト

- `src/shared/stageAlias.test.ts`: ファイルごと消す（`aliasKeys` で新しくないとみなす判定が無くなる。残りのケースは `stage.test.ts` の `describe('newlyReady')` と重なる）
- `src/shared/stage.test.ts`: `computeCards` → `computeIssues`（describe の名前も）。`kind` / `aliasKeys` / `task` を見ている期待を外す
- `src/shared/task.test.ts`:
  - `describe('mergeMemo')` を消す
  - `describe('buildBoard')`: 「Issue のカードを置き換え」「Issue カードはそのままでタスクも別に出る」を、上の「足すテスト」の形に書き換える。並び順のテストから Issue のカードを外す。入力を `issues: ComputedIssue[]` にする
  - `describe('computeTaskStage')` / `describe('isCardMergeable')`: 引数の型（`ComputedIssue`、`task` が null なし）に合わせる
- `src/shared/taskOps.test.ts`: `describe('shouldShowTrayAlert')` を消す。`describe('readyKeysToSuppress')` の「Issue を外す」「完了」を消す
- `src/shared/project.test.ts`: `describe('excludeSuppressedRepos')`・`describe('remainingSuppressedRepos')` を消す。`describe('shouldShowProjectsTrayAlert')`・`describe('shouldShowProjectsTrayAlert（ボード外のブロッカー）')` を新しい入力（`fetchFailed`）で書き換える。カードの fixture から `kind` / `aliasKeys` を外す
- `src/main/db.test.ts`:
  - `V1_SCHEMA`・`createV1Db`・`BACKUP_NAME`・`openNotesStore` / `mergeMemo` の import を消す。`dbPath()` は `naniyaru.db` のまま、`LATEST_VERSION` を 1 にする。古い DB（旧スキームの版 1・2）を作って `openDatabase` に渡していたテストは、古い DB を扱わなくなるので、新しい DB を前提にしたものに直す
  - `describe('版ごとの移行（ADR-0039）')`: 「版 1 の DB を最新の版まで移行する」と「版 2 の段の前処理も走らない」の確認を消す。残りは今のまま（`LATEST_VERSION = 1` にして、「空のフォルダで最新の版の DB になる」「開き直してもデータが消えない」の確認が新しい版 1 の分を兼ねる）
  - `describe('版 2 への移行で使えない行を片付ける（ADR-0040）')`・`describe('版 2 への移行の前のバックアップ（ADR-0041）')`: 消す
  - `describe('移行の失敗（ADR-0042）')`: 失敗の起こし方を「版 0 の DB（`user_version` 0）に、段の中で最後に作られる `app_state` だけを先に置く（版 1 の段の最後の `CREATE TABLE app_state` で失敗する。最初の文で失敗させると、先に作ったテーブルの巻き戻しを確かめられない。今は旧版 1 の DB に `stages` を置いて版 2 の段を失敗させている）」にし、`openDatabase` が例外になること、`user_version` が 0 のままであること、段で先に作られるはずの `stages` / `tasks` などが残らない（先に置いた `app_state` だけが残る）ことを見る。「`tasks` の行が残る」「`tasks_v1` が無い」「`issue_repo` 列がある」の確認は、旧スキームの前提なので消す
  - `describe('stages マスタ（ADR-0033）')`・`describe('tasks.project_id は必須（ADR-0036）')`: 「版 1 からの移行後」の半分を消す
  - `describe('リンク用のテーブル（ADR-0037）')` の「版 1 の 4 列が写る」: 「`tasks` / `archived_tasks` に Issue / PR の列が無く、紐づけが `task_github_links` に入って一覧で取れる」に書き換える
  - `describe('メモの移し替え（ADR-0012）')`: 消し、上の D3 のテストに置き換える

### 動作確認

- design.md D10 の手順で古い DB を手で消してから起動し、空の状態（プロジェクト 0 件）から始まり、config.json の `repos` が取り込まれること（`repos` があれば「default」が作られる）。もう一度起動してもデータが消えないこと
- タスクになっていない Issue がボードに出ず、Issue を紐づけたタスクのカードに Issue の情報が載ること。ブロッカーのジャンプで紐づけたタスクのカードへ飛び、ハイライトされること
- gh を未ログインにする、またはリポジトリごとの取得を失敗させる（ネットワークを切るなど）と「着手 !」になり、open Issue の 100 件超や本文代用の警告だけでは「着手 N」のままなこと
- タスクに存在しない Issue 番号を紐づけると、エラー欄に「紐づけた Issue …を取得できません」が出て「着手 !」になり、紐づけを外すと次の取得で「着手 N」に戻ること
- config.json を壊して（プロジェクトが 1 件以上ある状態で）起動すると「着手 !」になり、直すと戻ること。ショートカットの登録だけを失敗させたときは、プロジェクトが 1 件以上あれば「!」にならないこと（`updateTrayTitle` は手で確かめるしかないので、ここで見る）
- Issue を紐づけて着手可能になったときに通知が出ないこと（取得中に紐づけた場合も）。紐づけ済みのタスクが GitHub 側の変化で着手可能になったときは通知が出ること

## ADR の扱い（結果。メインが書いた）

- 置き換えて archive に移した
  - ADR-0001 → ADR-0043、ADR-0012 → ADR-0044、ADR-0024 → ADR-0045、ADR-0029 → ADR-0046
  - ADR-0040・ADR-0041 → ADR-0047
- 見直した active の ADR: 0006・0008・0011・0014・0017・0023・0030・0033・0035・0036・0037・0038・0039・0042
- 見直した索引: `docs/adr/active/README.md` と `docs/adr/archive/README.md`
- 新しく書いた ADR（`docs/adr/active/README.md` の索引で確認）
  - ADR-0043: ボードにはタスクのカードだけを並べ、Issue を紐づけたタスクのカードにその Issue の情報を載せる
  - ADR-0044: メモはタスクだけが持ち、Issue のメモは持たない
  - ADR-0045: 「着手可能になりました」通知はプロジェクトごとに出し、自分の操作で着手可能になったときは通知しない
  - ADR-0046: メニューバーの「着手 !」は、gh での取得の失敗・config.json の読み込みの失敗・ボード外のブロッカーで出し、警告では出さない
  - ADR-0047: DB は今のスキーマを版 1 として作り直し、それより前の DB からの移行は持たない

## 実装状況

- ステップ 1（D8）: 完了（`fetcher.test.ts` を新規追加。typecheck・lint・test 通過）
- ステップ 2（D1・D2）: 完了。`buildBoard` の「同じ Issue を 2 つのタスクが紐づけたときは最初のタスクだけが Issue の情報を受ける」処理（`replaced`）は消した（Issue に紐づく未完了のタスクは 1 件まで（ADR-0003）を、`db.ts` の `linkTx` が紐づけの前に数えて守っていて、起きないため）。`mergeMemo` は step 4 で消すので残している。renderer は `getNotes` / `setNote` を呼ばなくなったが、IPC・preload の定義は step 4 で消す
- ステップ 3（D9）: 完了（`stageAlias.test.ts` は step 2 では `kind` を外すだけの修正にとどめ、step 3 で消した）
- ステップ 4（D3）: 完了（`NotesStore` / `openNotesStore`、notes の IPC・preload、`linkTx` のメモの移動、`mergeMemo` とそのテストを削除。ADR-0012 の describe は「Issue のメモは無い（D3）」に置き換え）。方針どおりで、技術判断の変更なし
- ステップ 5（D4・D10）: 完了。`MIGRATIONS` は `createV1` 1 段（`issue_notes` なし、`app_state` が最後）。`migrateToV1` / `migrateToV2` / `backupBeforeV2` / `hadTasksTable` と `fs` の import を削除。`Migration.before` と `migrate` の仕組みは残した。`db.test.ts` は `LATEST_VERSION = 1`、旧版のテストを削除・書き換え、ADR-0042 の失敗は「版 0 の DB に `app_state` だけを置く」方式、`issue_notes` が無いことの確認を追加。README の `db.ts` の説明（「ローカルメモ」）を直した。typecheck・lint・test（256 件）通過、src/ は prettier 通過
- D11: 完了（レビュー第 1 周の指摘から）
- ADR: ADR-0043〜ADR-0047 を作成、6 件を archive へ移動、索引を更新（メインが作業）
- 未決: なし

## レビュー指摘と対応

### レビュー第 1 周（2026-12-20）

- **指摘:** コードのコメントがタスク文書の決定番号（D8・D9・D3）を参照していた（規約は ADR の ID）
  - **出所:** code（3b 由来）
  - **対応方針:** ADR を書いた後に、ADR-0046・ADR-0045・ADR-0044 などの ID に置き換えた。置き換えた ADR を指していたテストのコメントも新しい ID に直した
  - **状態:** 対応済み
- **指摘:** README のボードの説明と動作確認の手順が、Issue だけのカードがあった頃のまま
  - **出所:** code（3b 由来）
  - **対応方針:** design.md D11 のとおり、タスクに Issue を紐づけて確かめる形に直した
  - **状態:** 対応済み
- **指摘:** impl.md の replaced の廃止の根拠が、存在しない索引になっていた
  - **出所:** code（3b 由来。採点の過程で見つかった）
  - **対応方針:** 根拠を linkTx（ADR-0003）に直し、技術的判断にも書いた
  - **状態:** 対応済み

### レビュー第 2 周（2026-12-20）

第 2 周のコードの変更はコメント・README・ADR だけだったので、5 レンズではなく 1 体のレビュー（ADR と design.md の照合、ID の置き換え、README と画面の照合）で見た。

- **指摘:** ADR の書き方（ADR-0046 のショートカットの登録失敗の扱いの食い違い、ADR-0023 のタイトル、ADR-0043・ADR-0045・ADR-0047 が出典の決定の範囲を超えていた、出典・テスト欄・書式の崩れなど）
  - **出所:** code（3b 由来）・docs（3a 由来）
  - **対応方針:** メインが ADR を直した。design.md の前提と D10 の記録を、実際の ADR の扱い（置き換え）に合わせた
  - **状態:** 対応済み
- **指摘:** README の手順 3・4 が画面と合わない（ラベルは出ない、手順の中で起きない分岐）
  - **出所:** code（3b 由来）
  - **対応方針:** 画面に出るものだけを書き、手順 4 の前提と括弧書きを直した
  - **状態:** 対応済み
- **指摘:** db.test.ts のコメントに「カードの統合」が残り、ADR-0047 の ID がテストに無い
  - **出所:** code（3b 由来）
  - **対応方針:** コメントを直し、ADR-0047 の ID を足した
  - **状態:** 対応済み
- **指摘:** impl.md の「ADR の扱い」が計画のまま、D11 と ADR の作業が構成・実装状況に無い
  - **出所:** docs（3a 由来、即修正）
  - **対応方針:** 結果に書き換え、構成と実装状況に足した
  - **状態:** 対応済み
- **指摘:** README の手順 8 に「着手 !」の確認を足すか、fetcher のコメントに ADR-0046 の ID を付けるか
  - **出所:** code（3b 由来）
  - **対応方針:** D11 の範囲外・任意なので見送った
  - **状態:** 対応見送り（D11 はボードの説明と動作確認の手順の書き換えに限る。コメントの ID は規約上必須ではない）

### レビュー第 3 周（2026-12-20）

コード（README・db.test.ts）の指摘は 0 件。指摘は ADR と design.md の記録だけだった。

- **指摘:** design.md の「前提」の分類が実際の ADR の扱いと合わない（「廃止」の見出し、変えていない ADR-0007・ADR-0009、ADR-0008 の変更内容）
  - **出所:** docs（3a 由来、即修正）
  - **対応方針:** メインが design.md の「前提」を直した
  - **状態:** 対応済み
- **指摘:** ADR の書き方（ADR-0046 の「数えないもの」の見出しと項目の食い違い、ADR-0043・ADR-0046・ADR-0047 の出典に基本方針や置き換え元の出典が無い、ADR-0044 で今も有効な決定（完了してもメモが残る・完了したタスクを見る画面は作らない）が消えていた、ADR-0037 の決定の言い方、archive の ADR-0029 の理由）
  - **出所:** code（3b 由来）
  - **対応方針:** メインが ADR と索引を直した
  - **状態:** 対応済み
- **指摘:** ADR-0035・ADR-0038 の出典・決定日の揃え方、ADR-0046 のタイトルに 4 つ目の条件が無い、ADR-0047・ADR-0023・ADR-0043 のテスト欄で触れていないテスト
  - **出所:** code（3b 由来、確度低）
  - **対応方針:** 規約上の違反ではなく、読み違いも起きにくいので見送った
  - **状態:** 対応見送り（ルールに反しない表記の揃え方・補足の範囲）

## 既知の制約・TODO

- 通知の抑止（D9 の `linkSuppressKeys`）は `task.unknown` が true の間続くので、紐づけ以外の理由（PR の個別取得の失敗、個別取得の上限超え、存在しない番号）で状態不明が続いた後に着手可能になったときの通知も抑止される
- タスクになっていない Issue がブロッカーのとき、その現在位置は Issue の計算ステージで出て、ジャンプは「ボードにありません」になる（D6。新しい表示は作らない）
