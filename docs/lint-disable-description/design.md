# `eslint-disable` コメントへの理由記述を必須化する

## 目的・背景

PR #29（`docs/lint-rules`）で導入した lint ルールに続き、`docs/lint-rules/impl.md` に残っていた `lint 化の候補`（`eslint-disable` コメントへの理由記述の必須化）を機械検出する。理由のないルール無効化を `npm run lint`（および `npm run build`）で即座に検出し、AI エージェントがエラーメッセージだけを読んでその場で修正できる状態にする。

## 前提

- 本タスクは開発用の静的解析・lint 設定の追加であり、アプリの外部仕様・振る舞いは変更しない（新設・改廃する ADR なし）。
- 既存の `eslint.config.mjs` のルール（`explicit-function-return-type` や `no-restricted-syntax` 等）の例外パス（明示的な逸脱）を機械強制する。

## スコープ

- 対象:
  1. ローカル ESLint プラグイン `scripts/eslint-plugin-local.mjs`（ルール `local/require-disable-description`）の追加
  2. `eslint.config.mjs` へのプラグイン・ルール登録
  3. `scripts/lint-rules.test.mjs` への OK / NG 自動テスト追加
- 対象外:
  - アプリ本体のソースコード・外部仕様・振る舞いの変更
  - `package.json` への外部依存パッケージの追加

## 要件

- R1: ESLint 対象の全 JS / TS ファイルにおいて、`eslint-disable` / `eslint-disable-line` / `eslint-disable-next-line` コメント（`//` および `/* ... */`、ルール名あり・ルール名なし・自ルール指定を含む）に `-- <理由>` が付いていない場合、`npm run lint` でエラーにする。
- R2: `--` の後に空白や `*` しかなく実質的な理由が空の場合もエラーにする。
- R3: エラーメッセージに `ai-friendly-lint-rules` の 4 要素（何が / なぜ / どう直すか / 参考規約名）を含める。
- R4: 理由付きの disable コメント、`eslint-enable` コメント、通常コメント本文中の `eslint-disable` 言及、および文字列リテラル内の類似表記を誤検出しない。
- R5: NG / OK ケースを `scripts/lint-rules.test.mjs` で自動テストする。

## 仕様（`ai-friendly-lint-rules` 8 項目チェックリスト）

### `local/require-disable-description`

- **分類**: B（必須パターン）
- **検出対象**: ESLint 対象ファイル内の全コメント（行コメント・ブロックコメント）のうち、先頭の無効化ディレクティブが `eslint-disable` / `eslint-disable-line` / `eslint-disable-next-line` であるもの（文字列リテラルは対象外）。ディレクティブの後ろに `-- <理由>`（ハイフン 2 個 `--` と 1 文字以上の空白・改行に続き、空白および `*` を除いた文字が 1 文字以上ある説明）が必須
- **NG ケース**:
  - `// eslint-disable-next-line @typescript-eslint/no-explicit-any`
  - `// eslint-disable-line no-console`
  - `/* eslint-disable no-console */`
  - `/* eslint-disable */`（ルール名なし）
  - `// eslint-disable-line`（ルール名なし）
  - `// eslint-disable-next-line local/require-disable-description`（自ルール指定）
  - `// eslint-disable-next-line @typescript-eslint/no-explicit-any --`（空理由）
  - `// eslint-disable-next-line @typescript-eslint/no-explicit-any --   `（空白のみ）
  - `/* eslint-disable no-console -- *** */`（`*` のみ）
  - `/* eslint-disable no-console --\n * \n */`（複数行・空白と `*` のみ）
  - `// eslint-disable-next-line no-console --理由`（`--` 直後に空白なし）
  - `// eslint-disable-next-line no-console 理由だけ書いた`（`--` 区切りなし）
- **OK ケース**:
  - `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 外部ライブラリの型定義不備を回避するため`
  - `// eslint-disable-line no-console -- デバッグ出力用`
  - `/* eslint-disable no-console -- CLI の標準出力制御のため */`
  - `/* eslint-disable no-console --\n * 複数行ブロックコメントの理由\n */`
  - `/* eslint-enable no-console */`（再有効化）
  - `// ここでは eslint-disable を使わない`（通常コメント）
  - `const text = '// eslint-disable-next-line no-console';`（文字列リテラル）
- **エラーメッセージ**:
  `eslint-disable 系コメントに理由（-- <理由>）がありません。正当性の検証できないルール無効化を防ぐため、コメント末尾に「-- <理由>」形式で無効化の理由を必ず記述してください（例: // eslint-disable-next-line <rule-name> -- <理由>）。(規約: ai-friendly-lint-rules)`
- **例外パス**: 絶対禁止（3-1: 本ルール自体の無効化・理由なし disable コメントに正当な例外は存在しない）
- **autofix**: なし（無効化の正当な理由は開発者の文脈判断を要し機械生成できないため）
- **参考規約**: `ai-friendly-lint-rules`（例外パス 3-3「明示的な逸脱」——本ルールが機械強制する対象である他ルールの disable 運用）

## 決定事項

| ID  | 決定日     | 内容                                                                                                                 | 理由                                                                                                                           |
| --- | ---------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| D1  | 2026-12-21 | ユーザー指示（「足りないlinterはたして」）に基づき、未導入の `eslint-disable` 理由必須化ルールを別 PR として導入する | PR #29 で先送りされていた `lint 化の候補` のうち唯一未導入の項目であり、人手レビュー依存の理由記述抜けを機械検出で解消するため |

## 未決事項

なし
