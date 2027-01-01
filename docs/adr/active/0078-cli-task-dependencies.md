# ADR-0078. CLI は `task add-dependency` / `task remove-dependency` で依存関係を付け外しし、出力に `blocked` と `dependencies` を出す

- 状態: 有効
- 決定日: 2027-01-01
- 出典: docs/task-block D5・D7・D15（design.md の決定事項）、docs/task-block「CLI」
- 置き換え元: なし
- テスト: 既存。`tests/acceptance/cli/taskBlock.acceptance.test.ts` の `describe('依存関係の付け外し: CLI（受け入れ）')`、`src/cli/run.test.ts` の `describe('task add-dependency / remove-dependency')`、`src/cli/args.test.ts` の `describe('task の依存関係のコマンド')`

## 決定

- `task add-dependency <id> <相手の id>` で、`<id>` が `<相手の id>` を待つ関係を登録し、`task remove-dependency <id> <相手の id>` で解除する。登録できる条件は ADR-0075 に従う
- 成功したときの出力・起動中のアプリへの通知・`--no-notify` は、ほかのタスクの書き込みと同じにする（ADR-0057）
- エラーは次のとおり。上から順に判定し、どの場合も DB は変わらない。相手に関する行は `add-dependency` だけ

| 条件 | エラーコード |
|---|---|
| id が足りない、正の整数でない | `INVALID_ARGUMENT` |
| `<id>` のタスクが無い、`--project` のプロジェクトに属していない | `NOT_FOUND` |
| `<id>` のタスクが完了済み | `ALREADY_COMPLETED` |
| 相手が自分自身 | `INVALID_ARGUMENT` |
| 相手のタスクが無い | `NOT_FOUND` |
| 相手が別のプロジェクト、登録済み、循環になる | `CONFLICT` |

- JSON では、タスクを出すすべての出力に次の 2 つを入れる
  - `blocked`: ブロック中（ADR-0074）なら `true`
  - `dependencies`: 登録した相手の配列。`id`・`title`・`stage`・`doneAt` を持ち、ブロックが外れた相手も含む。相手の `id` の順
- text では、一覧の行はブロック中のときだけ `blocked` を出す。詳細には `blocked: yes` か `blocked: no` と、相手を 1 件 1 行で、id・ステージ（完了済みなら `done`）・タイトルの順に出す

## 理由

- AI エージェントが CLI でボードを操作するため
- コマンド名は `project add-repo` / `project remove-repo` と同じ形で、向きを誤読しにくい。`task block --by` / `task unblock --by` は、`unblock` が「全部外す」とも読めるので退けた
- 相手の一覧を `blockers` ではなく `dependencies` と呼ぶのは、表しているのが依存関係で、完了した相手も含むため。今止まっていることは `blocked` で表す
