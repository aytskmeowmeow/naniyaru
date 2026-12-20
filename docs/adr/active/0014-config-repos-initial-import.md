# ADR-0014. config.json の `repos` は DB にプロジェクトが無いときだけ取り込み、読み込みに失敗している間はプロジェクトの作成・変更・削除を拒否する

- 状態: 有効
- 決定日: 2026-12-20
- 出典: docs/projects「config.json の扱い（U1 / U2）」（U1・U2・U18-4・U29）、docs/projects「既存データの移行」、docs/adr-db-tests D5、docs/tasks-only-board D4（design.md の決定事項）
- 置き換え元: なし
- テスト: 未作成（一部）。既存: `src/shared/project.test.ts` の `describe('planConfigImport')`（プロジェクトの有無と取り込み済みかどうかで取り込むかを決める）、`src/main/config.test.ts` の `describe('validateConfig の repos')`（`repos` が無くても通る）、`src/main/db.test.ts` の `describe('config.json の repos の取り込み（ADR-0014）')`（取り込みで「default」という名前のプロジェクトができ、取り込んだ後は読まない）。未作成: 読み込み失敗中にプロジェクトの作成・変更・削除が拒否されることを確かめる main のテスト

## 決定

- config.json の `repos` は、DB にプロジェクトが 1 件も無いときだけ読み込み、「default」という名前の 1 つ目のプロジェクトを作る。取り込んだ後は読まない。名前は後から変えられる
- `repos` は任意項目で、無くても起動エラーにしない。無いとき（新しいマシン・新しいユーザー）はプロジェクトの作成から始め、リポジトリは任意で紐づける
- config.json の読み込みに失敗している間は、プロジェクトの作成・変更・削除を受け付けない

## 理由

- プロジェクトとリポジトリはアプリ内で管理する（ADR-0013）ので、config.json の `repos` は最初の取り込みにだけ使う
- 読み込み失敗中に作成・変更を受け付けないのは、エラーのまま作ると `repos` の取り込みが二度と行われなくなるため
- 削除も「変更」に含めるのは、config.json を直せば解消するので削除を急ぐ理由が無いため

## 影響・制約

- DB を作り直した（ADR-0047）後は、プロジェクトが 0 件なので、取り込みがもう一度働く
