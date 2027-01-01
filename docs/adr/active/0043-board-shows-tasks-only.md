# ADR-0043. ボードにはタスクのカードだけを並べ、Issue を紐づけたタスクのカードにその Issue の情報を載せる

- 状態: 有効
- 決定日: 2026-12-29
- 出典: docs/local-tasks「ボード上の表示」（Q1）、docs/tasks-only-board D1・D2・D6（design.md の決定事項）、docs/tasks-only-board「基本方針」「スコープ」、docs/backlog-and-block D8（design.md の決定事項）
- 置き換え元: ADR-0001
- テスト: 既存。`src/shared/task.test.ts` の `describe('buildBoard')`（タスクになっていない Issue はカードにならない、紐づけた Issue が open 一覧にあればその Issue の情報がタスクのカードに載る、open 一覧に無ければ載らない、Issue のないタスクもカードになる）

## 決定

- ボードにはタスクのカードだけを並べる。タスクになっていない open の Issue はカードにしない
- Issue を紐づけたタスクのカードには、その Issue の情報（ラベル・担当者・PR など）を載せる。GitHub のブロッカーは載せない（ADR-0072）

## 理由

- 1 つのボードにタスクと Issue の 2 つの概念が並ぶのはややこしいため。naniyaru は GitHub Issue の管理ではなくタスク管理のツールにする
- 今のボードとデータは一度すべて捨てる前提なので、タスクになっていない Issue がボードに残る移り変わりの途中の状態は考えない

## 影響・制約

- GitHub からの open Issue の一覧の取得は、紐づけた Issue の状態・計算ステージに使うので続ける
