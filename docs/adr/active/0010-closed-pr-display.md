# ADR-0010. 紐づけた PR が merged / closed になっても、タスクのカードに表示し続ける

- 状態: 有効
- 決定日: 2026-12-18
- 出典: docs/local-tasks「閉じた PR の表示」（Q6）
- 置き換え元: なし
- テスト: 未作成（一部）。`src/shared/task.test.ts` の `describe('planLookups')`（open 一覧に無い紐づけ先を個別取得の対象にする）が確かめている。merged / closed の PR を個別に取得する gh 呼び出しと、カードに「merged」「closed」と表示する画面、紐づけ PR の merged / closed の状態をカードが持つことは未作成

## 決定

- 紐づけた PR が merged / closed になっても、タスクのカードに「merged」「closed」として表示し続ける
- open の一覧に無い PR は、個別に取得して表示する

## 理由

- 出典の決定に理由は書かれていない
