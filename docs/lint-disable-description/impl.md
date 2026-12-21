# 実装方針と現在地 — `eslint-disable` コメントへの理由記述を必須化する

## 実装状況

| 項目                                                    | 状態 | メモ                                                                                                                     |
| ------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------ |
| 1. タスク文書（`design.md` / `impl.md`）作成とレビュー  | 完了 | `doc-reviewer` 第 1 回指摘 10 件を反映済み                                                                               |
| 2. ローカル ESLint プラグイン・設定・テストの実装       | 完了 | `local/require-disable-description`・`local/preserve-disable-description`・新規テスト 5 件（ファイル合計 43 件）実装済み |
| 3. フォーマット・lint・型チェック・ビルド・テストの検証 | 完了 | 変更・追加 5 ファイル Prettier OK、`lint` / `typecheck` / `build` OK、`test` 28 ファイル 410 件 OK                       |
| 4. `code-reviewer` によるコードレビューと指摘対応       | 完了 | 第 3 回コードレビュー指摘 0 件                                                                                           |

## 構成

### 追加するファイル

- `scripts/eslint-plugin-local.mjs` — ローカル ESLint プラグイン（ルール `local/require-disable-description` と自己抑制復元用の `processor` `local/preserve-disable-description` を export）

### 変更するファイル

- `eslint.config.mjs` — `local` プラグインを登録し、グローバル設定ブロック（`ignores` の後、`prettier` の前）で `processor: 'local/preserve-disable-description'` と `'local/require-disable-description': 'error'` を有効化
- `scripts/lint-rules.test.mjs` — `local/require-disable-description` の NG / OK ケース（および裸の `/* eslint-disable */` / `// eslint-disable-line` 検出可否確認）の自動テストを追加

## 技術的判断

1. **外部パッケージを追加せずローカル ESLint プラグイン（`scripts/eslint-plugin-local.mjs`）にする**
   - `@eslint-community/eslint-plugin-eslint-comments` を新規導入せず、`scripts/eslint-plugin-local.mjs` として内製する。
   - 理由: `package.json` の依存追加が不要、ESLint 10 とネイティブ互換、`ai-friendly-lint-rules` に沿った日本語 4 要素のエラーメッセージをそのまま定義できる。
2. **コメント走査と理由判定の実装**
   - `context.sourceCode.getAllComments()` で全コメント（行・ブロック）を取得し、文字列リテラルや正規表現リテラル内の類似表記を誤検出しないようにする。
   - ブロックコメントは `/^eslint-disable(?:-(?:next-)?line)?(?=$|\s)/`、行コメント（`comment.type === 'Line'`）は ESLint コアに合わせて `/^eslint-disable-(?:next-)?line(?=$|\s)/` を対象とする（D2）。
   - ディレクティブ語を除いた残余文字列に `/^[\s\S]*?\s(-{2,})\s+([\s\S]+)$/` を適用して先頭の区切りが厳密に `--` であることを確認し、かつ `desc.replace(/[\s*-]/g, '').length > 0` であることを満たすか判定する。
   - 報告時は `loc: comment.loc` を指定し、該当コメントの位置が正確に示されるようにする。
3. **既存コードへの影響**
   - 着手時点の `grep -rn "eslint-disable" src/ scripts/ eslint.config.mjs` は 0 件のため、既存ファイルの修正は不要（実装後の `npm run lint` で再確認する）。
4. **ルール名なしの裸ディレクティブ・自ルール指定の自己抑制対策**
   - `/* eslint-disable */`、`// eslint-disable-line`、および自ルール指定の disable コメントは、ESLint コアの `applyDisableDirectives` によって報告メッセージに `suppressions` プロパティが付与され、`suppressedMessages` へ退避されるため、ルール単独ではエラーとして表面化しない。
   - これを回避するため、同一プラグインに `processor`（`local/preserve-disable-description`、`supportsAutofix: true`）を併設し、`applyDisableDirectives` 後に走る `postprocess` で `m.ruleId === RULE_ID && m.suppressions` のメッセージから `suppressions` プロパティを取り除いてアクティブなエラーへ復元する。
   - グローバルな可変状態（ファイル名キーの `Map` 等）を持たずステートレスに実装できるため並列実行でも安全であり、外部依存なし・AST 正確（文字列・正規表現リテラル誤検出なし）・`eslint-disable*` による自己抑制バイパス不可・他ルールの autofix 維持を両立できる。
   - インライン設定コメント（`/* eslint <rule>: off */` 等）は本ルールの対象外とする（D3）。

## 検証方法

運用ルート（`dev-route-ops`）かつ設定ファイル（`eslint.config.mjs`）を変更するため、以下すべてを実行する:

1. 変更・追加 5 ファイル（`scripts/eslint-plugin-local.mjs`, `eslint.config.mjs`, `scripts/lint-rules.test.mjs`, `docs/lint-disable-description/design.md`, `docs/lint-disable-description/impl.md`）の Prettier チェック（既存未変更ファイルにフォーマット差異があるため対象ファイルを限定して確認する）
2. `npm run lint`
3. `npm run typecheck`
4. `npm run build`
5. `npm test`

## 既知の制約・未解決の疑問

- インライン設定コメント（`/* eslint <rule>: off */` 等）は `applyInlineConfig` で処理されるため本ルールの対象外（D3）
- Flat Config の仕様上、`eslint.config.mjs` で `local/preserve-disable-description` より後のブロックに別 `processor` を指定したファイルでは自己抑制対策が上書きされる（現時点で他ブロックに `processor` の指定なし）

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

### レビュー第 2 回（2026-12-21、コード第 1 回）

| #   | 観点              | ファイル:行                             | 内容                                                                             | 対応                                                                             | 状態     |
| --- | ----------------- | --------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------- |
| 1   | 1/2/3             | `scripts/eslint-plugin-local.mjs:35-44` | `/* eslint <rule>: off */` のインライン設定コメントは `postprocess` で復元不可   | D3 として対象外を `design.md` / `impl.md` に明記                                 | 対応済み |
| 2   | 2/3               | `scripts/lint-rules.test.mjs:89-153`    | 正規表現リテラル OK・`fix: true` 他ルール autofix・`---` NG の自動テストが未整備 | 該当テストケースを追加（`// eslint-disable` は D2 により通常コメント OK に変更） | 対応済み |
| 3   | 4. デグレ影響     | `eslint.config.mjs:16-22`               | 後続ブロックで別 `processor` を指定すると自己抑制対策が上書きされる              | `eslint.config.mjs` コメントおよび `impl.md`「既知の制約」に注記を追加           | 対応済み |
| 4   | 5. 保守性・可読性 | `scripts/eslint-plugin-local.mjs:38`    | `'suppressions' in m` は falsy 値でもコピーする                                  | `m.suppressions` の truthy 判定に変更                                            | 対応済み |
| Q1  | 仕様への疑問      | `scripts/eslint-plugin-local.mjs:2`     | 行コメントの `// eslint-disable ...` は ESLint コアでは通常コメント扱い          | D2 により行コメントは `eslint-disable-line` / `eslint-disable-next-line` のみ化  | 対応済み |
| Q2  | 仕様への疑問      | `scripts/eslint-plugin-local.mjs:3`     | `-- ---` のようなハイフン等の記号のみの説明が通過する                            | R2 と判定式を `desc.replace(/[\s*-]/g, '').length > 0` に拡張                    | 対応済み |

- lint 化の候補: なし

### レビュー第 3 回（2026-12-21、コード第 2 回）

| #   | 観点                  | ファイル:行                               | 内容                                                                                       | 対応                                                                                                    | 状態     |
| --- | --------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | -------- |
| 1   | 2. impl.md との整合   | `docs/lint-disable-description/impl.md:8` | 実装状況メモの「テスト 12 件」が rebase 後の実物（新規 5 件 / ファイル合計 43 件）と不一致 | 「新規テスト 5 件（ファイル合計 43 件）」に修正                                                         | 対応済み |
| 2   | 3. バグ・エッジケース | `scripts/eslint-plugin-local.mjs:4`       | `--- 理由 -- 補足` のように後方に `--` を含む場合に `---` 区切りがすり抜ける               | 先頭の `\s(-{2,})\s+` が厳密に `--` であるかを検証するよう修正し、`--- 理由 -- 補足` の NG テストを追加 | 対応済み |

- lint 化の候補: なし

### レビュー第 4 回（2026-12-21、コード第 3 回）

指摘なし。

- lint 化の候補: なし
