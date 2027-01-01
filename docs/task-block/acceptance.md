# 受け入れ要件: タスクの依存関係の紐付けと、ブロックの判定・表示

出典の R・N・D は `design.md` の要件・決定事項。「A が B を待つ」は、A の相手として B を登録した状態。

## ① 自動テスト

### AC-1. 登録と解除

- 種別: 機能
- 出典: R1、D1
- 確認方法: ① 自動テスト
- Given 同じプロジェクトに未完了のタスク A・B・C、別のプロジェクトに X がある
- When `addDependency` で A に C、B の順に登録し、DB を開き直して `listDependencies` を見る。次に `removeDependency` で B を外し、続けて (a) B をもう一度、(b) A 自身、(c) X、(d) 存在しない id、を外す
- Then 登録後は、A の相手が B・C の 2 件（id 順）で、それぞれの `title`・`stage`・`doneAt` が今のタスクの値と一致し、相手の無いタスクは map に無い。解除後は C だけが残る。(a)〜(d) はどれも成功し、何も変わらない

### AC-2. 登録の拒否

- 種別: 機能
- 出典: R2、D1
- 確認方法: ① 自動テスト
- Given A が B を待っている。別のプロジェクトに X がある
- When A に (a) A 自身、(b) X、(c) B をもう一度、(d) 存在しない id、を `addDependency` で登録する
- Then どれも `ok: false` と空でない理由が返り、A の相手は B だけのまま

### AC-3. 循環の拒否

- 種別: 機能
- 出典: R2
- 確認方法: ① 自動テスト
- Given A が B を、B が C を、C が D を待っている
- When (a) B に A、(b) D に A、を登録する。(c) B を完了にしてから、D に A を登録する。(d) A に D を登録する
- Then (a)(b)(c) は `ok: false` と理由が返り、依存関係は変わらない。(d) は循環ではないので成功する

### AC-4. 2 つの接続からの登録

- 種別: 非機能
- 出典: N1
- 確認方法: ① 自動テスト（同時に書き込む競合そのものは、コードレビューで見る）
- Given 同じ DB ファイルを 2 つの接続で開いている。タスク A・B がある
- When 片方の接続で A に B を登録し、続けてもう片方の接続で B に A を登録する
- Then 2 つ目は `ok: false` と理由が返り、どちらの接続から見ても、依存関係は A が B を待つ 1 件だけ

### AC-5. 完了済みのタスクの扱い

- 種別: 機能
- 出典: R1、D11
- 確認方法: ① 自動テスト
- Given 未完了の A・B・F と、B を待ったまま完了にした E がある。F に依存関係は無い
- When (a) A に E を登録する。(b) A に B を登録した後に B を完了にし、その後 A から B を外す。(c) 完了済みの E に、F を登録し、B を外す
- Then (a) は成功し、`doneAt` に完了日時が入る。(b) は完了後も A の相手に B が残り、外せる。(c) は登録・解除とも `ok: false` で、E が B を待つ行は DB に残る

### AC-6. 既存の DB をそのまま使える

- 種別: 非機能
- 出典: N2
- 確認方法: ① 自動テスト
- Given 版 4 の DB に、メモ・関連リンク・Issue の紐づけを持つタスクがある
- When DB を開き直し、依存関係を登録・解除する
- Then DB の版は 4 のままで、タスクのほかのデータは変わらない

### AC-7. ブロック中の判定

- 種別: 機能
- 出典: R3、D2
- 確認方法: ① 自動テスト
- Given A の相手が、(a) なし、(b) `backlog`、(c) `ready`、(d) `inProgress`、(e) `mergeWait`、(f) `releaseWait`、(g) 完了済み（ステージは `inProgress`）、(h) `releaseWait` と `ready` の 2 件、(i) `releaseWait` と完了済みの 2 件
- When `buildBoard` でカードを作る
- Then (b)(c)(d)(e)(h) の A のカードは `blocked` が `true`、(a)(f)(g)(i) は `false`。カードの `task.dependencies` は渡した相手と一致する。A 自身の列が 5 つのどれでも、結果は同じ。`dependencies` を省いた `buildBoard` では、すべて `blocked` が `false` で相手なし

### AC-8. ブロックの付け直し

- 種別: 機能
- 出典: R3、D2
- 確認方法: ① 自動テスト
- Given A が、`inProgress` の B を待っている
- When B のステージを `releaseWait` に変え、その後 `inProgress` に戻す。そのつど、DB の一覧と `listDependencies` から `buildBoard` でカードを作る
- Then A の `blocked` は `true` → `false` → `true` と変わる。依存関係と A のステージは変わらない

### AC-9. ブロックはステージの計算・並び順に影響しない

- 種別: 機能
- 出典: D3
- 確認方法: ① 自動テスト
- Given 同じ列に、マージできる PR を紐づけたタスクと、そうでないタスクがある。計算ステージと矛盾するタスクもある
- When 前者と矛盾するタスクをブロック中にした場合と、していない場合で `buildBoard` の結果を比べる
- Then カードの並び順・ステージ・計算ステージ・矛盾の有無は同じ

### AC-10. 「着手 N」と通知の対象

- 種別: 機能
- 出典: R4、D4
- 確認方法: ① 自動テスト
- Given 5 つの列のそれぞれに、ブロック中のカードとブロック中でないカードが 1 枚ずつ、計 10 枚ある
- When `sumReady`・`newlyReady`（前回の集合は空）・`readyKeys` に渡す
- Then 3 つとも、`ready` にあってブロック中でない 1 枚だけを対象にする。`sumReady` は、`blocked` の無いカードをブロック中でないと数える

### AC-11. 通知する・しないの場面

- 種別: 機能
- 出典: R4、D4
- 確認方法: ① 自動テスト（判定の関数まで。アプリへの組み込みは AC-18 で見る）
- Given `ready` の A が、`mergeWait` の B を待っている
- When 次の場面で、直前の操作の後のカードの `readyKeys` を前回の集合として、取得後のカードを `newlyReady` に渡す
  - (a) 取得で B が `releaseWait` に移る
  - (b) 手動で B を `releaseWait` に移した後、取得で何も変わらない
  - (c) A から B を外した後、取得で何も変わらない
  - (d) B を完了にした後、取得で何も変わらない
  - (e) 依存関係が無く A が前回の集合に入っている状態から、A に B を登録した後、取得で B が `releaseWait` に移る
  - (f) A が `backlog` にあり、取得で B が `releaseWait` に移る
  - (g) ブロック中の A を `backlog` から手動で `ready` に移した後、取得で B が `releaseWait` に移る
- Then 通知の対象は、(a)(e)(g) が A だけ、(b)(c)(d)(f) は無し

### AC-12. CLI での付け外し

- 種別: 機能
- 出典: R1、R7、D5、D7、D11、D15
- 確認方法: ① 自動テスト
- Given 形式（JSON・text）ごとに新しい DB があり、同じプロジェクトに、`ready` のタスク A・B と、完了済みの E がある
- When `task add-dependency A B`、`task add-dependency A E`、`task show A`、`task list`、`task remove-dependency A B`、もう一度 `task remove-dependency A B`、`task remove-dependency A` で相手が存在しない id・A 自身・別のプロジェクトのタスクのもの、を実行する。別のタスクの組で、`--project` を付けた登録と解除も実行する
- Then すべて終了コード 0
  - JSON: 付け外しは変更後の A と `notified` を返す。B を登録している間は、A の `blocked` が `true`、B の `blocked` が `false`。A の `dependencies` に B と E の `id`・`title`・`stage`・`doneAt` が id 順に入る。B を外すと `blocked` が `false` になり、`dependencies` は E だけになる
  - text: 一覧は A の行だけに `blocked` が出る。詳細には `blocked: yes`（外した後は `blocked: no`）と、相手が 1 件 1 行で、id・ステージ（E は `done`）・タイトルの順に出る

### AC-13. タスクを出すほかのコマンドと、ブロック中の操作

- 種別: 機能
- 出典: R7、D3、D5
- 確認方法: ① 自動テスト
- Given A が、`releaseWait` の C と `ready` の B を待っている。別のプロジェクトでも、X が `ready` の Y を待っている
- When `task create`、`task list --all-projects`、`task rename A`、`task memo A`、`task link-issue A`、`task stage A inProgress`、`task complete A`、`task show A`、`task list --include-done` を JSON で実行する
- Then すべて成功し、どの出力のタスクにも `blocked` と `dependencies` がある。作ったばかりのタスクは `false` と空の配列。`--all-projects` では A と X の両方の `blocked` が `true`。A は、完了するまでは `blocked` が `true`、完了後は `false` で、どちらも `dependencies` に B と C が残っている

### AC-14. CLI のエラー

- 種別: 機能
- 出典: R2、R7、D7
- 確認方法: ① 自動テスト
- Given A が B を待っている。B を待ったまま完了にした E と、別のプロジェクトの X がある
- When 次を実行する
  - (a) 存在しない id に登録・解除、`--project` で別のプロジェクトを指定して A に登録・解除
  - (b) A に存在しない id を登録
  - (c) E に A を登録、E から B を解除、E に E を登録、E に存在しない id を登録
  - (d) A に A を登録
  - (e) A に X を登録
  - (f) A に B をもう一度登録
  - (g) B に A を登録
  - (h) 登録・解除のそれぞれで、id が足りない、正の整数でない
- Then エラーコードは (a)(b) が `NOT_FOUND`、(c) が `ALREADY_COMPLETED`、(d)(h) が `INVALID_ARGUMENT`、(e)(f)(g) が `CONFLICT`。依存関係は変わらない

### AC-15. CLI からアプリへの通知とヘルプ

- 種別: 機能
- 出典: R7、R8、D5
- 確認方法: ① 自動テスト
- Given アプリの代わりに、リロードの要求を受ける待ち受けがある
- When `add-dependency` と `remove-dependency` を、`--no-notify` ありとなしで実行する。`task --help` を表示する
- Then なしのときは、そのプロジェクトのリロードの要求が届き、`notified` が `true`。ありのときは届かず、`false`。ヘルプに 2 つのコマンドが載っている

### AC-16. 同梱スキルの形

- 種別: 機能
- 出典: R8
- 確認方法: ① 自動テスト（行数の上限とコマンドの整合は、既存の `cliSkill.acceptance.test.ts` でも見る）
- Given 同梱の `resources/skills/naniyaru/SKILL.md`
- When 中身を読む
- Then `task add-dependency` と `task remove-dependency` が載っていて、150 行以内に収まる

## ② Claude がローカル環境で確認

普段使いの DB を移行しないよう、CONTRIBUTING の「動作確認の手順」の冒頭のとおり、別のデータディレクトリで確かめる（アプリは `--user-data-dir`、CLI は `--data-dir`）。

### AC-17. カードの表示

- 種別: 機能
- 出典: R5、D3、D9、D14
- 確認方法: ② Claude がローカル環境で確認
- Given 5 つの列のそれぞれに、ブロック中のカードとそうでないカードがある。ブロック中のカードには、関連リンクを持つもの、マージできる PR を持つもの、CI の失敗か警告が出ているものを含める（条件に合う PR が無ければ、表示データを差し替える）
- When ライトとダークの両方の表示でボードを見て、ブロック中のカードのリンク・「編集」・ドラッグを使う
- Then どの列でも、ブロック中のカードだけ、背景と文字が design.md の色のグレーになり、「ブロック中」のバッジが出る。相手のタスクの名前は出ない。緑の枠線は出ず、「マージ可能」のバッジはグレー。ほかのバッジ・警告・「完了にできます」・リンク・ボタンの色は残る。リンク・ボタン・ドラッグは使える

### AC-18. 件数と通知

- 種別: 機能
- 出典: R4、D4、D12
- 確認方法: ② Claude がローカル環境で確認（通知が画面の撮影に写らなければ、ユーザーに見てもらう。取得中の例外の回は、コードレビューで見る）
- Given アプリを開いて最初の取得が終わっていて、「着手前」のタスクが 2 件以上ある
- When 次の操作をし、そのつど件数を見て「今すぐ更新」を押す
  - (a) CLI の `add-dependency` でブロック中にし、`remove-dependency` で外す
  - (b) 編集ビューで登録し、外す
  - (c) 相手を完了にする。別の組で、相手を手動で「リリース待ち」に移す
  - (d) 相手に merged の PR を紐づけ、取得で「リリース待ち」に移す
  - (e) ブロック中のタスクに、読めるリポジトリの存在しない Issue 番号を紐づけてから、(d) と同じことをする。終わったら Issue を外す
  - (f) アプリを終了し、CLI で相手に merged の PR を紐づけてから起動する
  - (d)(e)(f) は、別々のタスクの組と PR で行う
- Then ボードのカードと件数が、そのつどすぐに変わる（(e) の間はメニューバーが「着手 !」になるので、ツールチップで見る）。(d)(e)(f) では、相手が「リリース待ち」に移ってブロックが外れる。「着手可能になりました」の通知は、(d) だけ出る

### AC-19. 編集ビューでの紐付け

- 種別: 機能
- 出典: R6、D8、D10、D11、D13
- 確認方法: ② Claude がローカル環境で確認
- Given 未完了のタスクが 3 件以上と、完了済みのタスクが 1 件以上ある。別のプロジェクトにもタスクがある。タスクが 1 件だけのプロジェクトもある
- When 編集ビューの「依存関係」の欄で、未完了・「リリース待ち」・完了済みの相手を追加し、循環になる相手を追加し、相手を外す。相手を選んだ状態で Esc を押し、次に追加せずに閉じて開き直す
- Then 次のとおりになる
  - 選択肢は未完了・完了済みの順にグループで分かれ、中は id 順。自分自身・登録済み・別のプロジェクトのタスクは出ない。空のグループは無く、選べる相手が無ければ「追加」を押せない
  - 追加と解除はすぐ一覧とカードに反映される。一覧には相手のタイトルと、ステージの表示名か「完了」が出て、ブロックが外れた相手も残る
  - 循環は理由が欄の近くに出て、登録されない
  - セレクトボックスの中の Esc では編集ビューが閉じず、選択も残る。追加せずに閉じると登録されず、開き直すと選択は消えている
  - このタスクを待っているタスクの一覧は無い

### AC-20. 説明の文書

- 種別: 機能
- 出典: R8
- 確認方法: ② Claude がローカル環境で確認
- Given README・CONTRIBUTING・同梱スキル
- When README の「着手 N」・編集ビュー・CLI の説明、CONTRIBUTING の動作確認の手順と設計メモ、同梱スキルの「役割分担」と「タスクの項目」を読む
- Then design.md の仕様と一致し、ブロックをまだ表せないという説明が残っていない

## ③ ユーザーの手動確認

なし
