# 実装方針と現在地 — `eslint-disable` コメントへの理由記述を必須化する

## 実装状況

| 項目                                                    | 状態   | メモ                                       |
| ------------------------------------------------------- | ------ | ------------------------------------------ |
| 1. タスク文書（`design.md` / `impl.md`）作成とレビュー  | 完了   | `doc-reviewer` 第 1 回指摘 10 件を反映済み |
| 2. ローカル ESLint プラグイン・設定・テストの実装       | 未着手 |                                            |
| 3. フォーマット・lint・型チェック・ビルド・テストの検証 | 未着手 |                                            |
| 4. `code-reviewer` によるコードレビューと指摘対応       | 未着手 |                                            |

## 構成

### 追加するファイル

- `scripts/eslint-plugin-local.mjs` — ローカル ESLint プラグイン（ルール `local/require-disable-description` を export）

### 変更するファイル

- `eslint.config.mjs` — `local` プラグインを登録し、グローバル設定ブロック（`ignores` の後、`prettier` の前）で `'local/require-disable-description': 'error'` を有効化
- `scripts/lint-rules.test.mjs` — `local/require-disable-description` の NG / OK ケース（および裸の `/* eslint-disable */` / `// eslint-disable-line` 検出可否確認）の自動テストを追加

## 技術的判断

1. **外部パッケージを追加せずローカル ESLint プラグイン（`scripts/eslint-plugin-local.mjs`）にする**
   - `@eslint-community/eslint-plugin-eslint-comments` を新規導入せず、`scripts/eslint-plugin-local.mjs` として内製する。
   - 理由: `package.json` の依存追加が不要、ESLint 10 とネイティブ互換、`ai-friendly-lint-rules` に沿った日本語 4 要素のエラーメッセージをそのまま定義できる。
2. **コメント走査と理由判定の実装**
   - `context.sourceCode.getAllComments()` で全コメント（行・ブロック）を取得し、文字列リテラルや正規表現リテラル内の類似表記を誤検出しないようにする。
   - `comment.value.trim()` が `/^eslint-disable(?:-(?:next-)?line)?(?=$|\s)/` に一致するコメントを対象とし、ディレクティブ語を除いた残余文字列に `/\s--\s+([\s\S]+)$/` が一致し、かつ `desc.replace(/[\s*]/g, '').length > 0` であることを満たすか判定する。
   - 報告時は `loc: comment.loc` を指定し、該当コメントの位置が正確に示されるようにする。
3. **既存コードへの影響**
   - 着手時点の `grep -rn "eslint-disable" src/ scripts/ eslint.config.mjs` は 0 件のため、既存ファイルの修正は不要（実装後の `npm run lint` で再確認する）。
4. **ルール名なしの裸ディレクティブ・自ルール指定の検証**
   - 裸の `/* eslint-disable */`、`// eslint-disable-line`、および `// eslint-disable-next-line local/require-disable-description` が ESLint コアの `applyDisableDirectives` によって自己抑制されないかを `scripts/lint-rules.test.mjs` で確認する。自己抑制されて検出できない場合は、作業を止めて再計画する（別手段での検出とするか制約として許容するかを判断する）。

## 検証方法

運用ルート（`dev-route-ops`）かつ設定ファイル（`eslint.config.mjs`）を変更するため、以下すべてを実行する:

1. 変更・追加 5 ファイル（`scripts/eslint-plugin-local.mjs`, `eslint.config.mjs`, `scripts/lint-rules.test.mjs`, `docs/lint-disable-description/design.md`, `docs/lint-disable-description/impl.md`）の Prettier チェック（既存未変更ファイルにフォーマット差異があるため対象ファイルを限定して確認する）
2. `npm run lint`
3. `npm run typecheck`
4. `npm run build`
5. `npm test`

## 既知の制約・未解決の疑問

- なし（裸ディレクティブ・自ルール指定の自己抑制有無はテストで確認する）

## レビュー指摘と対応

### レビュー第 1 回（2026-12-21、ドキュメント）

| #   | 区分     | 該当箇所                                           | 内容                                                                                | 対応                                                                               | 状態     |
| --- | -------- | -------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------- |
| 1   | 記述漏れ | `design.md` R1・NG ケース / `impl.md` 技術的判断 4 | 裸ディレクティブや自ルール指定の扱い・自己抑制時の再計画方針が `design.md` に未記載 | `design.md` の R1・NG ケースに追記し、`impl.md` でテスト確認および再計画方針を明記 | 対応済み |
| 2   | 仕様乖離 | `design.md` R2・理由の判定                         | 従来の `replace(/^\s*\*\s?/gm, '').trim()` では `***` 等の複数 `*` が空判定されない | 判定式を `desc.replace(/[\s*]/g, '').length > 0` に修正                            | 対応済み |
| 3   | 仕様乖離 | `design.md` OK ケース・エラーメッセージ            | OK ケースは複数行許容なのにエラーメッセージが `<理由 1 行>` と記載                  | エラーメッセージ表記を `「-- <理由>」` に統一                                      | 対応済み |
| 4   | 記述漏れ | `impl.md` 技術的判断 3                             | 既存コード内の `eslint-disable` 件数の確認記載が漏れ                                | 着手時点 0 件・`npm run lint` で再確認する旨を追記                                 | 対応済み |
| 5   | 記述過剰 | `design.md` 仕様                                   | 実装 API・正規表現のコード断片が `impl.md` と二重記述                               | `design.md` は外から観測可能な仕様に絞り、実装詳細は `impl.md` に集約              | 対応済み |
| 6   | 網羅漏れ | `design.md` NG ケース                              | `*` のみ・複数行空理由・`--` 直後空白なしのケースが未列挙                           | `design.md` NG ケースに追記                                                        | 対応済み |
| 7   | 記述漏れ | `impl.md` 検証方法 1                               | 「変更 5 ファイル」表記と対象限定理由が不足                                         | 「変更・追加 5 ファイル」に修正し、限定理由を明記                                  | 対応済み |
| 8   | 記述過剰 | `impl.md` 検証方法 2〜5                            | worktree 固有の絶対パスが含まれている                                               | `npm run ...` の相対表記に統一                                                     | 対応済み |
| 9   | 記述漏れ | `design.md` 例外パス・参考規約                     | 3-1（絶対禁止）と 3-3（明示的な逸脱）の関係が不明瞭                                 | 両者の関係を 1 文補足                                                              | 対応済み |
| 10  | 仕様乖離 | `design.md` 理由の判定                             | 正規表現が `-{2,}` で 3 個以上のハイフンも許容していた                              | R1・エラーメッセージに揃えて厳密に `--`（`/\s--\s+([\s\S]+)$/`）に統一             | 対応済み |
