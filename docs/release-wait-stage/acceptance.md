# 受け入れ要件: リリース待ちのステージを足し、「Ready（担当者あり）」を無くす

- 状態: 承認済み（2026-12-28）

出典の R・N・D は `design.md` の要件・決定事項。

## ① 自動テスト

### AC-1. ステージの一覧と表示名

- 種別: 機能
- 出典: R1、D4、D5
- 確認方法: ① 自動テスト
- Given `STAGES` と `STAGE_LABEL`
- When 並びと表示名を見る
- Then `waiting`（待機）・`ready`（着手可能）・`inProgress`（作業中）・`mergeWait`（マージ待ち）・`releaseWait`（リリース待ち）の 5 つが、この順に並ぶ。`assigned` は無い

### AC-2. マージ済みの PR で「リリース待ち」になる

- 種別: 機能
- 出典: R2、D1
- 確認方法: ① 自動テスト
- Given 紐づけた PR と Issue の状態が次のタスク:
  - (a) PR merged・Issue closed、(b) PR merged・Issue なし
  - PR merged・Issue open で、(c) ブロッカー・ほかの PR・作業中ラベルなし、(d) open のブロッカーあり、(e) `Closes #n` の別の open の PR あり、(f) 作業中ラベルあり
  - (g) PR がマージせずに closed・Issue closed、(h) PR がマージせずに closed・Issue なし、(i) PR の紐づけなし・Issue closed
  - (j) PR open・Issue closed、(k) PR の状態が取得できない・Issue closed、(l) PR merged・Issue の状態が取得できない
- When `computeTaskStage` で計算する
- Then (a)(b) は `releaseWait`、(c) は `ready`、(d) は `waiting`、(e) は `mergeWait`、(f) は `inProgress`、(g)(h)(i) は `null`、(j) は `mergeWait`、(k)(l) は `'unknown'`

### AC-3. 自動で移るのは計算ステージが変わったときだけ

- 種別: 機能
- 出典: R2、D1（ADR-0005・ADR-0007）
- 確認方法: ① 自動テスト
- Given 計算ステージが `releaseWait` になったタスクで、(a) 保存済み `mergeWait`・前回の計算 `mergeWait`、(b) 保存済み `mergeWait`・前回の計算 `null`（導入前にマージ済み）、(c) 保存済み `inProgress`・前回の計算 `releaseWait`（移った後に手動で戻した）
- When `reconcileStage` と `isConflict` に渡す
- Then (a)(b) はステージが `releaseWait` に変わる。(c) は `inProgress` のまま変わらず、矛盾になる

### AC-4. 担当者の有無で計算ステージが変わらない

- 種別: 機能
- 出典: R3、D5、D7
- 確認方法: ① 自動テスト
- Given 担当者のいる open の Issue で、(a) ブロッカー・PR・作業中ラベルなし、(b) 作業中ラベルあり、(c) open のブロッカーあり
- When `computeIssues` と `computeTaskStage` のそれぞれで計算する。(a) はさらに `importProjectIssues` でインポートする
- Then どちらの計算でも (a) は `ready`、(b) は `inProgress`、(c) は `waiting`。(a) のインポートで作られたタスクの `stage` と `lastComputedStage` はどちらも `ready`

### AC-5. 担当者のいるタスクも「着手 N」と通知の対象になる

- 種別: 機能
- 出典: D7（ADR-0023・ADR-0045）
- 確認方法: ① 自動テスト
- Given 担当者がいて、ブロッカー・PR・作業中ラベルの無い open の Issue を紐づけたタスク（保存済み・前回の計算とも `waiting`）
- When `computeIssues` → `computeTaskStage` → `reconcileStage` → `buildBoard` の順に通してカードを作り、`sumReady` で件数を、`newlyReady`（前回の集合にそのカードが無い）で通知の対象を求める
- Then 件数は 1 で、通知の対象にそのカードが含まれる

### AC-6. カードの完了の文言

- 種別: 機能
- 出典: R4、D3
- 確認方法: ① 自動テスト
- Given `completionNotice(stage, completable)`
- When 5 つのステージと `completable` の true / false のすべての組み合わせを渡す
- Then `releaseWait` はどちらでも「リリースしたら完了にしてください」。ほかの 4 つは、true なら「完了にできます」、false なら `null`

### AC-7. 既存の DB の移行

- 種別: 機能・非機能
- 出典: R5、N1、D5、D7
- 確認方法: ① 自動テスト
- Given 版 2 の DB に、`stage` が `assigned` の未完了タスクと完了済みタスク、`last_computed_stage` だけが `assigned` のタスク、ほかの 4 つのステージのタスク、メモ・Issue と PR のリンク・関連リンク・依存関係、`stage` と `last_computed_stage` が `assigned` の `archived_tasks` の行がある
- When `openDatabase` で開き、閉じてもう一度開く
- Then DB の版は 3 で、`stages` は AC-1 の 5 つになる。`tasks` の `assigned` はすべて `ready` に変わり、ほかのステージの値と、タイトル・メモ・Issue と PR のリンク・関連リンク・依存関係・作成日時・完了日時は変わらない。`archived_tasks` の `assigned` はそのまま残る。2 回目に開いても中身は変わらない

### AC-8. 新しい DB と、移行の失敗

- 種別: 非機能
- 出典: R1、N1
- 確認方法: ① 自動テスト
- Given (a) DB ファイルが無い、(b) 版 2 の DB に `assigned` のタスクがあり、`stages` の行の削除を失敗させるトリガーを置いてある（移行の最後の段階で失敗させる）
- When `openDatabase` で開く
- Then (a) は版 3 で作られ、`stages` は AC-1 の 5 つになる。(b) は例外が投げられ、DB は版 2 のまま、`stages` に `releaseWait` は増えておらず、`assigned` のタスクも変わらずに残る

### AC-9. CLI でのステージの指定

- 種別: 機能
- 出典: R1、R6、R7
- 確認方法: ① 自動テスト
- Given CLI と、`ready` のタスク 2 件
- When (a) 1 件目だけに `task stage <id> releaseWait`、(b) `task create "x" --stage releaseWait`、(c) `task list --stage releaseWait`、(d) `task stage <id> assigned`、(e) `task create "x" --stage assigned`、(f) `task list --stage assigned`、(g) ステージの一覧が載っているヘルプの表示を実行する
- Then (a)(b) は成功し、`task show` の `stage` が `releaseWait` になる。(c) は `releaseWait` のタスクだけを返し、`ready` のままの 2 件目は含まれない。(d)(e)(f) は不正なステージのエラーになり、指定できる値に新しい 5 つが出て、タスクは変わらず、増えない。(g) には新しい 5 つが載り、`assigned` は載らない

### 期待値を直す既存の受け入れテスト

この変更で仕様が変わるため、受け入れテストを作る段階でメインが直す。インポートのモード名の `assigned`（`ImportMode`）は別のものなので変えない。

- `src/cli/cli.acceptance.test.ts`: `assigned` を受け付けることを期待している箇所
- `src/main/issueImport.acceptance.test.ts`: 担当者のいる Issue のステージが `assigned` になることを期待・保存している箇所
- `src/main/taskDeps.acceptance.test.ts`: 移行後の DB の版が 2 であることを期待している箇所

## ② Claude がローカル環境で確認

普段使いの DB を移行しないよう、確認用のデータディレクトリの開発用ボードで確かめる。

- アプリには CLI 用の `NANIYARU_DATA_DIR` と `--data-dir` が効かない。別の方法（Electron の `--user-data-dir` が候補。効くかは未確認）で切り替え、普段使いの DB を開かないことを確かめてから起動する。確かめられなければ、起動せずにユーザーに相談する
- 新しいコードの CLI は、必ず `--data-dir` を付けて実行する
- 移行前の開発用ボードは原本として残す。確認のたびにコピーを作り、アプリと新しいコードの CLI ではコピーのほうを開く（一度開くと移行されて、やり直せなくなるため）

### AC-10. ボードと編集ビュー

- 種別: 機能
- 出典: R1、R2、R4、R5、D1、D2
- 確認方法: ② Claude がローカル環境で確認
- Given 移行前の版で作った開発用ボードに、(a) 「Ready（担当者あり）」のタスク、(b) 「作業中」のタスク、(c) merged の PR と closed の Issue を紐づけた「マージ待ち」のタスクがある
- When 新しい版で開いて取得を待つ。(c) を「作業中」の列へドラッグし、「リリース待ち」の列へ戻す。(b) の編集ビューのステージの選択で「リリース待ち」を選び、アプリを開き直す
- Then
  - 列が 待機 / 着手可能 / 作業中 / マージ待ち / リリース待ち の順に 5 つ並び、崩れていない。編集ビューの選択肢も同じ 5 つで、「Ready（担当者あり）」はどこにも出ない
  - (a) は「着手可能」にある。(c) は取得の後に「リリース待ち」へ自動で移る
  - (c) は「作業中」にある間は「完了にできます」と出て、「リリース待ち」にある間は「リリースしたら完了にしてください」だけが出る
  - (b) は「リリース待ち」に移り、開き直しても残っている

### AC-11. 説明の文書

- 種別: 機能
- 出典: R7
- 確認方法: ② Claude がローカル環境で確認
- Given README と、同梱する CLI スキル（`resources/skills/naniyaru/SKILL.md`）
- When ステージと完了の説明を読む
- Then どちらも新しい 5 つのステージになっていて、`assigned` と「Ready（担当者あり）」が残っていない。README の判定のルールが design.md の「計算ステージ」と、完了の説明が「カードの完了の表示」と一致している

## ③ ユーザーの手動確認

### AC-12. 普段使いのボードでの移行

- 種別: 機能
- 出典: R2、R5、N1、D1
- 確認方法: ③ ユーザーの手動確認（普段使いの DB が要るため）
- Given この変更を含むリリースを出す前（リリース用 PR をマージする前）に、アプリを終了して、普段使いのデータディレクトリの `naniyaru.db` を、`-wal` と `-shm` のファイルがあれば一緒に控えてある（リリースが出ると、自動更新で控える前に移行されることがあるため）。その後、リリース版が出ている
- When 新しい版に更新して（自動更新でもよい）起動し、取得を待つ
- Then エラーなく起動し、既存のタスクが残っている。PR がマージ済みで Issue が closed の未完了タスク（このタスク自身など）が「リリース待ち」に移る
