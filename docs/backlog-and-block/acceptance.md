# 受け入れ要件: 「待機」を無くしてバックログを足し、GitHub の blocked by に頼るのをやめる

- 状態: 承認済み（2026-12-29）

出典の R・N・D は `design.md` の要件・決定事項。

## ① 自動テスト

### AC-1. ステージの一覧と表示名

- 種別: 機能
- 出典: R1、D2
- 確認方法: ① 自動テスト
- Given `STAGES` と `STAGE_LABEL`
- When 並びと表示名を見る
- Then `backlog`（バックログ）・`ready`（着手前）・`inProgress`（作業中）・`mergeWait`（マージ待ち）・`releaseWait`（リリース待ち）の 5 つが、この順に並ぶ。`waiting` は無い

### AC-2. 計算ステージ

- 種別: 機能
- 出典: R2、D8
- 確認方法: ① 自動テスト
- Given 紐づけた Issue が open で、(a) PR・作業中ラベルなし、(b) 作業中ラベルあり、(c) `Closes #n` の open の PR あり、(d) 紐づけた PR が open、(e) 作業中ラベルと open の PR の両方あり。(f) Issue が closed で紐づけた PR が merged、(g) Issue の状態を取得できない
- When `computeTaskStage` で計算する
- Then (a) は `ready`、(b) は `inProgress`、(c)(d)(e) は `mergeWait`、(f) は `releaseWait`、(g) は `'unknown'`

### AC-3. GitHub のブロッカーを使わない

- 種別: 機能
- 出典: R2、R3、D8
- 確認方法: ① 自動テスト
- Given `gh` の代役が、本文に「Blocked by #2, other/repo#3」と書かれた open の Issue #1 と、open の Issue #2 を返す。#1 を紐づけたタスクがある。other/repo はプロジェクトに入っていない
- When `fetchAll` で取得し、`computeIssues` → `computeTaskStage` → `buildBoard` の順に通す。また、#1 のタスクがまだ無い別の DB で、同じ Issue を `importProjectIssues` でインポートする
- Then 計算ステージは `ready`。インポートした #1 のタスクは `backlog` で作られ、前回の計算ステージは `ready`。取得とインポートのどちらでも、`gh` への問い合わせに `blockedBy`・`blocking` が含まれず、other/repo への問い合わせも無い。取得のエラーは 0 件で、カードにブロッカーに関する項目が無い

### AC-4. バックログのタスクの自動の移動と矛盾

- 種別: 機能
- 出典: R5、D5
- 確認方法: ① 自動テスト
- Given 保存済み `backlog` のタスクで、前回の計算 → 今回の計算が、(a) なし → `ready`、(b) `ready` → `inProgress`、(c) `ready` → `mergeWait`、(d) `mergeWait` → `releaseWait`、(e) `mergeWait` → `ready`、(f) `mergeWait` → `mergeWait`（手動で戻した）、(g) `ready` → 状態不明
- When `reconcileStage` に渡し、その結果のステージと今回の計算を `isConflict` に渡す
- Then (a)(e) は `backlog` のままで、前回の計算ステージが `ready` になり、矛盾ではない。(b)(c)(d) は計算ステージの列に移る。(f) は `backlog` のままで矛盾になる。(g) は何も変わらず、矛盾ではない

### AC-5. ほかの列の自動の移動は変わらない

- 種別: 機能
- 出典: D5（ADR-0065）
- 確認方法: ① 自動テスト
- Given (a) 保存済み `mergeWait`・前回の計算 `mergeWait`、(b) 保存済み `inProgress`・前回の計算 `ready` のタスク
- When 今回の計算 `ready` を `reconcileStage` と `isConflict` に渡す
- Then (a) は `ready` に移る。(b) は `inProgress` のまま変わらず、矛盾になる

### AC-6. 「着手 N」と通知の対象

- 種別: 機能
- 出典: R6、D6
- 確認方法: ① 自動テスト
- Given 5 つのステージのカードが 1 枚ずつあり、前回の通知の対象の集合は空
- When `sumReady` と `newlyReady` に渡す
- Then 件数は 1 で、通知の対象は `ready` のカードだけ

### AC-7. 「着手 !」の条件

- 種別: 機能
- 出典: R3（ADR-0046）
- 確認方法: ① 自動テスト
- Given `shouldShowProjectsTrayAlert`
- When (a) すべてのプロジェクトで取得に成功、(b) 1 つのプロジェクトで取得に失敗、(c) プロジェクトが 0 件で全体のエラーが 1 件、を渡す
- Then (a) は `false`、(b)(c) は `true`

### AC-8. 新しいタスクの初期ステージ

- 種別: 機能
- 出典: R4、D4
- 確認方法: ① 自動テスト
- Given 空のプロジェクト
- When (a) `TaskStore.create`、(b) CLI の `task create "x"`、(c) CLI の `task create "x" --stage ready`、(d) `importProjectIssues` で、何も無い Issue・作業中ラベルのある Issue・open の PR のある Issue をインポートする、(e) PR 一覧の取得に失敗する状態で Issue をインポートする
- Then ステージは (a)(b) が `backlog`、(c) が `ready`。(d) は順に `backlog`・`inProgress`・`mergeWait` で、前回の計算ステージは `ready`・`inProgress`・`mergeWait`。(e) は `backlog` で、前回の計算ステージは無し

### AC-9. 既存の DB の移行

- 種別: 機能・非機能
- 出典: R7、N1、D3
- 確認方法: ① 自動テスト
- Given 次の 2 つの DB。どちらにも、メモ・Issue と PR のリンク・関連リンク・依存関係と、`stage` と `last_computed_stage` が `waiting` の、完了済みのタスクと `archived_tasks` の行がある
  - (a) 版 3: `stage` と `last_computed_stage` がどちらも `waiting`、`stage` だけが `waiting`、`last_computed_stage` だけが `waiting` のタスクと、ほかの 4 つのステージのタスク
  - (b) 版 2: `waiting` と `assigned` のタスク
- When `openDatabase` で開き、閉じてもう一度開く
- Then DB の版は 4 で、`stages` は AC-1 の 5 つになる。`tasks` の `waiting`（(b) は `assigned` も）はすべて `ready` に変わり、ほかのステージの値と、ほかのデータは変わらない。`archived_tasks` の `waiting` は残る。2 回目に開いても中身は変わらない

### AC-10. 新しい DB と、移行の失敗

- 種別: 非機能
- 出典: R1、N1
- 確認方法: ① 自動テスト
- Given (a) DB ファイルが無い、(b) 版 3 の DB に `waiting` のタスクがあり、`stages` の行の削除を失敗させるトリガーを置いてある
- When `openDatabase` で開く
- Then (a) は版 4 で作られ、`stages` は AC-1 の 5 つになる。(b) は例外が投げられ、DB は版 3 のまま、`stages` に `backlog` は増えず、`waiting` のタスクも変わらない

### AC-11. CLI でのステージの指定

- 種別: 機能
- 出典: R1、R8、R9、D2
- 確認方法: ① 自動テスト
- Given CLI と、`ready` のタスク 2 件
- When (a) 1 件目に `task stage <id> backlog`、(b) `task list --stage backlog`、(c) `task stage <id> waiting`・`task create "x" --stage waiting`・`task list --stage waiting`、(d) ステージの一覧が載っているヘルプの表示を実行する
- Then (a) は成功し、(b) は 1 件目だけを返す。(c) は 3 つとも不正なステージのエラーで、指定できる値に新しい 5 つが出て、タスクは変わらず、増えない。(d) には新しい 5 つが載り、`waiting` は載らない

### 直す既存の受け入れテスト

この変更で仕様が変わるため、受け入れテストを作る段階でメインが直す。直すのは、`waiting`・初期ステージ `ready`（`--stage` なしの `task create` で通知の抑止を送ることを含む。`--stage ready` での確認に変える）・DB の版 3・5 つのステージの並び・GitHub のブロッカーを期待している箇所と、無くなる型の項目を渡している箇所だけで、ほかの期待値は変えない。

- `src/shared/releaseWaitStage.acceptance.test.ts`
- `src/main/releaseWaitStage.acceptance.test.ts`
- `src/cli/releaseWaitStage.acceptance.test.ts`
- `src/cli/cli.acceptance.test.ts`
- `src/main/issueImport.acceptance.test.ts`
- `src/main/taskDeps.acceptance.test.ts`

## ② Claude がローカル環境で確認

普段使いの DB を移行しないよう、CONTRIBUTING の「動作確認の手順」の冒頭のとおり、別のデータディレクトリで確かめる（アプリは `--user-data-dir`、CLI は `--data-dir`）。

### AC-12. ボードと編集ビュー

- 種別: 機能
- 出典: R1、R3、R4、R5、R6、D4、D5、D8、D11
- 確認方法: ② Claude がローカル環境で確認
- Given 確認用のデータにプロジェクトが 1 つだけあり、実在の open の Issue を紐づけた「バックログ」のタスクと、「着手前」のタスクがある。紐づけた Issue には open の PR も作業中ラベルも無く、GitHub で open の blocked by が設定されている（できれば相手はプロジェクトの外のリポジトリ。使える Issue が無ければ、GitHub に設定を足す前にユーザーの了承を取る）
- When アプリを開いて取得を待ち、画面でタスクを作り、「着手前」へドラッグし、編集ビューを開く
- Then
  - 列が バックログ / 着手前 / 作業中 / マージ待ち / リリース待ち の順に 5 つ並び、崩れていない。編集ビューの選択肢も同じ 5 つ
  - 画面で作ったタスクは「バックログ」に入り、「着手前」へ動かせる。動かした後に「今すぐ更新」しても、通知は出ない
  - Issue を紐づけた「バックログ」のタスクは、取得の後も動かず、カードにもエラー欄にも矛盾の警告が無い
  - カードに「ブロッカー」「待たせているタスク」・循環やボード外の警告の欄が無い。エラー欄にもブロッカーに関する表示が無く、メニューバーが「着手 !」にならない
  - 「着手 N」と、ツールチップの「着手可能: N 件」は、「着手前」の列の件数と同じ

### AC-13. 説明の文書

- 種別: 機能
- 出典: R9
- 確認方法: ② Claude がローカル環境で確認
- Given README・CONTRIBUTING・同梱する CLI スキル（`resources/skills/naniyaru/SKILL.md`）
- When ステージ・「着手 N」・新しいタスク・GitHub との連携の説明を読む
- Then design.md の仕様と一致し、ステージとしての「待機」「着手可能」と `waiting`、GitHub の blocked by と「Blocked by」行を使う説明が残っていない

## ③ ユーザーの手動確認

### AC-14. 普段使いのボードでの移行

- 種別: 機能
- 出典: R7、N1、D3
- 確認方法: ③ ユーザーの手動確認（普段使いの DB が要るため）
- Given リリース用 PR をマージする前に、アプリを終了して、普段使いの `naniyaru.db` を、`-wal` と `-shm` のファイルがあれば一緒に控え直してある。その後、リリース版が出ている
- When 新しい版に更新して起動し、取得を待つ
- Then エラーなく起動し、既存のタスクが残っている。今「着手可能」と「Ready（担当者あり）」にあるタスクは「着手前」の列にある（取得の後に、GitHub の状況で「作業中」「マージ待ち」「リリース待ち」へ移ったものを除く）
