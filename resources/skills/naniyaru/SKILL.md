---
name: naniyaru
description: |
  ローカルのタスク・メモ・関連リンク・プロジェクトを管理する `naniyaru` CLI の実務ガイド。`gh` との役割分担、ドメイン制約、安全ルール、頻出コマンド例をまとめる。

  TRIGGER: naniyaru のタスクやプロジェクトを参照・作成・更新・完了したいとき、作業メモや関連リンクをタスクに記録したいとき、Issue / PR をタスクに紐づけたいとき、または別リポジトリの作業中に naniyaru ボードと連携したいとき。

  SKIP: GitHub の Issue / PR / CI / レビュー状態の参照・作成・更新だけが目的のとき（`gh` を使う）。naniyaru のタスクやプロジェクト管理に関わらない作業。
---

# naniyaru CLI ガイド

ローカル SQLite DB を直接読み書きする `naniyaru` CLI の使い方。アプリが未起動でも動作する。

## 役割分担

- **ローカル管理（`naniyaru`）**: タスク・メモ・関連リンク・プロジェクト・手動ステージ・タスク間の依存関係・完了の参照と更新
- **GitHub 操作（`gh`）**: Issue / PR / CI / レビュー状態・GitHub の依存関係の参照と操作（`naniyaru` 自体は GitHub の状態取得を持たない。例外として `project create` / `project add-repo` 時だけ内部で `gh` によりリポジトリの存在を確認する）

## ドメイン制約

- **ステージ 5 値**: `backlog` / `ready` / `inProgress` / `mergeWait` / `releaseWait`
  - `backlog` はバックログ（何を作るかが決まっていない）。`task create` で `--stage` を省くとここに作られる
  - `ready` は着手前
  - `backlog` のタスクは、計算ステージが「着手前」の間は自動で動かず、矛盾の警告も出ない（作業中・マージ待ち・リリース待ちに変わったときは自動で移る）
  - `releaseWait` は PR がマージ済みでリリース前の状態。リリースは検知しないので、リリースしたら手動で完了にする
  - 手動変更できるが、紐づけた Issue / PR から計算されるステージが変わったときだけ自動で上書きされる
  - 保存済みステージが計算ステージと異なる間は「矛盾」として警告される（状態が不明な間は自動移動も矛盾警告も行わない）
- **手動完了**: タスクは `task complete` で手動完了にしたときだけ完了になる。Issue の close や PR の merge / close では自動完了しない
- **タスクの項目**: タイトル・Issue・PR・メモ・関連リンク・依存関係のみ（本文・担当者・ゴールは持たない）
- **依存関係とブロック**:
  - `task add-dependency <id> <相手の id>` は `<id>` が相手を待つ関係。相手は同じプロジェクトのタスク（完了済みも可）で、循環になる登録は拒否される
  - 相手に `releaseWait` でも完了でもないタスクがあると、ブロック中（出力の `blocked: true`）。`dependencies` には外れた相手も残る
- **Issue / PR の紐づけ**:
  - 1 タスクに紐づけられるのは Issue 0〜1 件・PR 0〜1 件
  - 1 つの Issue / PR に紐づけられる未完了タスクは 1 件まで（リポジトリ名の大文字小文字は区別しない）
  - 紐づけられるのはそのタスクが属するプロジェクトのリポジトリのものだけ（Issue と PR は別々のリポジトリでもよい）
- **関連リンク（`task url`）**: `https://` のみ、1 タスク最大 5 件。表示用リンクであり、Issue / PR の紐づけとは別物
- **プロジェクト自動解決順**: `--project` を省略したときは `NANIYARU_PROJECT` → `git remote` → 単一プロジェクト の順で解決される（`status` で確認可能）
- **出力と環境変数**: 既定出力は JSON（`--format text` または `NANIYARU_FORMAT` で切替可）。データディレクトリは `--data-dir` または `NANIYARU_DATA_DIR` で指定できる
- **アプリへの反映**: 書き込み成功時は起動中のアプリへ自動でリロード通知を送る（`--no-notify` で抑止可）。アプリ未起動でも書き込み自体は成功する。GitHub からの再取得も含めて明示反映したいときは `reload --refresh` を使う

## 安全ルール

- **メモの上書き防止**: 既存メモを消さないため、追記は `--append` を使う。上書きや `--clear` の前には必ず `task show` で現在のメモを確認する
- **破壊的・影響の大きい操作は事前確認**: `project delete --yes`・`task memo --clear`・`project remove-repo` など影響の大きい操作は、ユーザー確認を得てから実行する
- **勝手な完了の禁止**: `task complete` はフラグなしで実行できるが、ユーザーの明示的な指示や合意なしに実行しない

## 頻出コマンド例

```bash
# 環境・アプリ稼働・自動解決プロジェクトの確認
naniyaru status

# タスク一覧・詳細
naniyaru task list --stage ready
naniyaru task show 1

# タスク作成（タイトル・Issue・ステージ指定）
naniyaru task create "タスクのタイトル" --issue owner/repo#1 --stage inProgress

# メモ追記（既存メモを残す）
naniyaru task memo 1 "進捗メモ" --append

# Issue / PR の紐づけ
naniyaru task link-issue 1 owner/repo#1
naniyaru task link-pr 1 owner/repo#2

# 依存関係の登録・解除（タスク 2 がタスク 1 を待つ）
naniyaru task add-dependency 2 1
naniyaru task remove-dependency 2 1

# 関連リンク追加（https:// のみ、最大 5 件）
naniyaru task url add 1 https://docs.example/spec --label 仕様書

# タスク完了（ユーザー確認・指示後のみ）
naniyaru task complete 1

# 起動中アプリへ再読み込みと GitHub 再取得を依頼
naniyaru reload --refresh
```

## 詳細ヘルプの確認先

引数・オプションの詳細は都度 `--help` で確認すること。

- `naniyaru --help`
- `naniyaru task --help`
- `naniyaru project --help`
- `naniyaru task url --help`
