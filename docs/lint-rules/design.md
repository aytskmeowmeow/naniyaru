# コードレビュー指摘の規約を lint 化する

## 目的・背景

これまでのコードレビュー（`docs/cli/impl.md`・`docs/task-links/impl.md`）で繰り返し指摘対象となった機械判定可能な規約を、ESLint および静的チェックスクリプトへ移行する。人手レビューやスキルの記憶に依存せず、`npm run lint`（および `npm run build`）の実行時に 1 発で違反を検出し、AI エージェントがエラーメッセージだけを読んで自己修正できる状態を目指す。

## 前提

### 関係する active の ADR

- 本タスクは開発用の静的解析・lint 設定の追加であり、アプリの外部仕様・振る舞いは変更しない（覆す・新設する ADR なし）
- ADR 整合チェックは `ny-adr` スキルの規約（`docs/adr/active/` のテスト欄の先頭表記、およびテスト・コードからの有効な ADR ID 参照）を機械検証する

## スコープ

- 対象:
  1. `eslint.config.mjs` への `@typescript-eslint/explicit-function-return-type`（`{ allowExpressions: true }`）追加（`function-signature-typing` 規約の機械検出）、および Node.js 実行環境向け `globals: globals.node` 対象への `src/cli/**/*.ts`・`scripts/**/*.mjs` 追加
  2. `eslint.config.mjs` への `no-restricted-syntax` 追加（`querySelector` / `querySelectorAll` / `closest` への型引数渡しを禁止。`ts-type-safety` 規約の機械検出）
  3. `scripts/check-adr.mjs` の追加と `package.json` の `lint:adr` / `lint` 統合（`docs/adr/active/` のテスト欄先頭表記チェック、および `src/` 内の `ADR-xxxx` が有効な ADR を指しているかのチェック）
  4. 新ルール適用で検出される既存違反（`src/shared/task.test.ts` の戻り値型省略 1 箇所、および `docs/adr/active/0044-memo-belongs-to-task-only.md` のテスト欄先頭表記 1 箇所）の修正
  5. 新設 lint ルール・チェックスクリプトの OK / NG ケースの自動テスト
- 対象外:
  - アプリ本体の機能・振る舞いの変更
  - 既存の lint 化候補以外の追加ルール検討

## 要件

- R1. `src/**/*.{ts,tsx}` で関数・メソッドの戻り値型を省略したコード（高階関数コールバック等の関数式を除く）を `npm run lint` でエラーとして検出する
- R2. `src/**/*.{ts,tsx}` で `querySelector` / `querySelectorAll` / `closest` に型引数を渡したコードを `npm run lint` でエラーとして検出し、AI 向けの 4 要素（何が / なぜ / どう直すか / 規約名）を含むメッセージを出す
- R3. `docs/adr/active/[0-9]*.md` の `- テスト:` 行に「未作成」という語が含まれるのに先頭が「未作成」（`未作成` または `未作成（一部）`）で始まっていない場合、`npm run lint` でエラーとして検出し、4 要素を含むメッセージを出す
- R4. `src/**/*.{ts,tsx}` 内の `ADR-[0-9]{4}` 参照が `docs/adr/active/` に存在しない（無効化済み・存在しない番号）場合、`npm run lint` でエラーとして検出し、4 要素を含むメッセージを出す
- R5. 各ルールについて NG ケースがエラーになり、正当な OK ケースが誤検出されないことを自動テストで確かめる

## 仕様（ai-friendly-lint-rules チェックリスト）

### 1. `@typescript-eslint/explicit-function-return-type`

- **分類**: B（必須パターン）
- **検出対象**: `src/**/*.{ts,tsx}` の関数宣言・関数式代入・メソッド定義
- **設定**: `['error', { allowExpressions: true }]`
- **NG ケース**: `function f(x: number) { return x + 1; }`、`const fn = (x: number) => ({ a: x });`
- **OK ケース**: `function f(x: number): number { return x + 1; }`、`items.map((x) => x.id)`（式としてのコールバック）
- **エラーメッセージ**: `@typescript-eslint/explicit-function-return-type` の公式既定メッセージを使用する
- **例外パス**: 明示的な逸脱（`eslint-disable-next-line` で理由コメントを付記。理由コメントの機械強制は今回スコープ外とし運用担保）
- **autofix**: なし（型推論の自動挿入は意図と異なる広い型を固定する恐れがあるため）
- **参考規約**: `function-signature-typing`

### 2. `no-restricted-syntax`（DOM クエリの型引数禁止）

- **分類**: A（禁止パターン）
- **検出対象**: `CallExpression[callee.property.name=/^(querySelector|querySelectorAll|closest)$/][typeArguments.params.length>0]`
- **NG ケース**: `document.querySelector<HTMLInputElement>('input')`、`el.closest<HTMLElement>('.card')`
- **OK ケース**: `const el = document.querySelector('input'); if (el instanceof HTMLInputElement) { ... }`、`querySelector` / `querySelectorAll` / `closest` 以外の通常ジェネリック呼び出し（例: `parse<string>('k')`）
- **エラーメッセージ**:
  `querySelector / querySelectorAll / closest に型引数を渡すことは禁止です。ジェネリック型引数は実行時に検証されず as キャストと同等のため、型引数なしで取得して instanceof HTMLElement 等の型ガードで絞り込んでください（例: const el = root.querySelector('button'); if (el instanceof HTMLButtonElement) ...）。(規約: ts-type-safety)`
- **例外パス**: 明示的な逸脱（`eslint-disable-next-line` で理由コメントを付記。理由コメントの機械強制は今回スコープ外とし運用担保）
- **autofix**: なし（`instanceof` の分岐・失敗時処理は呼び出し側の文脈判断を要するため）
- **参考規約**: `ts-type-safety`

### 3. ADR 整合チェック（`scripts/check-adr.mjs` / `npm run lint:adr`）

- **分類**: D（構造・配置）
- **検出対象**:
  1. `docs/adr/active/[0-9]*.md` のヘッダ領域（最初の `## ` 見出しより前）にある `- テスト:` 行および直後のインデント継続行（本文に `未作成` を含むのに `- テスト: 未作成` で厳密に始まらない行）
  2. `src/**/*.{ts,tsx}` 内の全 `ADR-[0-9]{4}` 参照（`docs/adr/active/` に実在する有効な ADR ID の集合に含まれないもの）
- **NG ケース**:
  1. `- テスト: 既存。一部テストは未作成`（先頭が「既存」だが本文に「未作成」を含む）、`- テスト:  未作成。`（半角スペース 2 個などの空白揺れ）、複数行インデント継続行に `未作成` を含むケース
  2. `// ADR-0011`（`docs/adr/archive/` に移動済みで `active/` に無い）や `// ADR-9999`
- **OK ケース**:
  1. `- テスト: 未作成（一部）。既存: ...。未作成: ...` / `- テスト: 既存。...` / `## 決定` 以降の本文箇条書き
  2. `// ADR-0048`（`docs/adr/active/0048-*.md` が実在する）
- **エラーメッセージ**:
  1. `<file>:<line> - テスト欄に「未作成」が含まれていますが先頭が「- テスト: 未作成」で始まっていません。未作成テストの一覧検索（git grep -l "テスト: 未作成" docs/adr/active）から漏れるのを防ぐため、一部でも未作成を含む場合は先頭を「- テスト: 未作成（一部）」または「- テスト: 未作成」に直してください。(規約: ny-adr)`
  2. `<file>:<line> <id> は docs/adr/active/ に存在しない（無効または未登録の）ADR を参照しています。無効になった ADR や誤記の参照を残さないため、docs/adr/active/README.md を確認して有効な ADR ID に更新するか不要な参照を削除してください。(規約: ny-adr)`
- **例外パス**: 絶対禁止（無効な ADR 参照やテスト欄表記不整合に正当な例外は無いため）
- **autofix**: なし（有効な置き換え先 ADR の特定やテスト欄文章の調整は文脈判断を要するため）
- **参考規約**: `ny-adr`

## 決定事項

| ID | 決定日 | 内容 | 理由 |
|---|---|---|---|
| D1 | 2026-12-20 | これまでのレビューで挙がった lint 化候補 3 件（戻り値型明示・DOM クエリ型引数禁止・ADR 整合チェック）を別 PR として導入する | ユーザーの指示（「Lint 追加は別 PR 上げてください」） |

## 未決事項

なし
