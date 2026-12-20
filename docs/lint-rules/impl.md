# 実装方針と現在地 — コードレビュー指摘の規約を lint 化する

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| 1. `eslint.config.mjs` へのルール・`globals.node` 対象追加と既存テスト 1 箇所の型補完 | 未着手 | `explicit-function-return-type`・`no-restricted-syntax`・`src/cli/**/*.ts`・`scripts/**/*.mjs` |
| 2. `scripts/check-adr.mjs` 実装と `package.json` の `lint:adr` / `lint` 統合 | 未着手 | テスト欄先頭表記チェック・`src/` の active ADR ID チェック |
| 3. 自動テスト追加（ESLint ルール検証・`check-adr.mjs` 検証）と全検証 | 未着手 | `scripts/lint-rules.test.mjs` |

## 構成

### 追加するファイル

- `scripts/check-adr.mjs` — ADR 整合チェックスクリプト（`checkAdrConsistency(rootDir)` 関数を export し、直接実行時は違反を stderr に出力して終了コード `1` で終了）
- `scripts/lint-rules.test.mjs` — ESLint の新設 2 ルール（`ESLint` API で NG / OK コードを検証）および `checkAdrConsistency`（一時ディレクトリで NG / OK ケースを検証）の自動テスト

### 変更するファイル

- `eslint.config.mjs` — `src/**/*.{ts,tsx}` に `@typescript-eslint/explicit-function-return-type`（`{ allowExpressions: true }`）と `no-restricted-syntax`（DOM クエリ型引数禁止）を追加。`globals: globals.node` の `files` に `src/cli/**/*.ts` と `scripts/**/*.mjs` を追加
- `package.json` — `lint:adr`（`node scripts/check-adr.mjs`）を追加し、`lint` を `eslint . && npm run lint:adr` に更新
- `vitest.config.mts` — `include` に `scripts/**/*.test.mjs` を追加
- `src/shared/task.test.ts` — `isCardMergeable` テスト内のローカルヘルパー関数 `t` に戻り値型 `TaskView` を明示（既存の 1 件の違反解消）

## 技術的判断

1. **ADR 整合チェックを独立した Node ESM スクリプト（`scripts/check-adr.mjs`）にする**
   - 追加依存パッケージを入れず Node.js 標準モジュール（`node:fs`, `node:path`）だけで高速に動作させ、`npm run lint` の一部として毎回実行できるようにする。
   - 関数 `checkAdrConsistency(rootDir)` としてロジックを分離することで、一時ディレクトリを使った高速な単体テストを直接書けるようにする。
2. **ESLint ルールのテストを `ESLint` プログラム API で検証する**
   - `eslint`（既に devDependencies にある）の `ESLint` クラスを使って `eslint.config.mjs` を実際に読み込み、NG / OK スニペットを `lintText` で検証することで、セレクタ（`typeArguments`）やオプション設定の誤りを確実に防ぐ。
3. **既存テストの 1 箇所のみ戻り値型を補完する**
   - `src/shared/task.test.ts` の `t` 関数（テストフィクスチャ）に戻り値型 `TaskView` を追加するだけでアプリのソースコードには一切触れずに `npm run lint` がパスする。
4. **`globals: globals.node` の対象に `src/cli/**/*.ts` と `scripts/**/*.mjs` を含める**
   - PR #28 で追加された CLI（`src/cli/**/*.ts`）および本タスクで追加する `scripts/**/*.mjs` は Node.js 環境で実行されるコードであるため、`src/main/**/*.ts` 等と揃えて `globals.node` の対象に含める。

## 検証方法

- `npm run lint`（ESLint + `lint:adr`）
- `npm run typecheck`
- `npm run build`
- `npm test`（既存全テスト + 新設 `scripts/lint-rules.test.mjs`）

## 既知の制約・未解決の疑問

- なし

## レビュー指摘と対応

### レビュー第 1 回（2026-12-20、ドキュメント・impl.md）

- **指摘:** `globals: globals.node` に `src/cli/**/*.ts` を含める理由の記述漏れ、`design.md` 仕様 2 の OK ケース文言の誤記
  - **対応:** `design.md` のスコープ 1 と仕様 2 の OK ケースを修正し、`impl.md` 技術的判断 4 に `src/cli/**/*.ts`・`scripts/**/*.mjs` を `globals.node` 対象に含める理由を追記した
  - **状態:** 対応済み
