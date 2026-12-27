# AI エージェント向けの naniyaru CLI スキルを同梱する — 実装詳細

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| `resources/skills/naniyaru/SKILL.md` の作成 | 完了 | `implementer` が作成案を作成し、権限タイムアウトのためメインが同一内容を書き込み（約 79 行） |
| `electron-builder.yml` への `extraResources` 追加 | 完了 | `resources/skills` → `skills` を追加し、`resources/cli` → `cli` を維持 |
| `README.md` の CLI セクションへのスキル手順追記 | 完了 | `### AI エージェント用スキル` 小見出しに `ln -sfn` 手順と自動アップデート追従を追記 |
| 新規 ADR の追加と索引の更新 | 完了 | `ADR-0063`（`docs/adr/active/0063-cli-skill-bundled-in-app.md`）を追加し、`docs/adr/active/README.md` を更新 |

## 構成

| ファイル | 役割 |
|---|---|
| `resources/skills/naniyaru/SKILL.md` | AI エージェント向けの薄い実務ガイド（YAML frontmatter・`design.md` R3 の 5 要素） |
| `electron-builder.yml` | `extraResources` に `resources/skills` → `skills` を追加し、`.app` 内の `Contents/Resources/skills/naniyaru/SKILL.md` に同梱する |
| `README.md` | 「CLI（naniyaru コマンド）」節に `### AI エージェント用スキル` 小見出しを追加し、シンボリックリンク手順と自動アップデート追従を案内する |
| `docs/adr/active/0063-cli-skill-bundled-in-app.md`（メイン担当） | 本タスクの仕様決定を記録する ADR（検証後にメインが採番・作成） |
| `docs/adr/active/README.md`（メイン担当） | 有効な ADR の索引に新規 ADR の行を追加（検証後にメインが更新） |

## 技術的判断

- `electron-builder.yml` の `extraResources` に `from: resources/skills` / `to: skills` を追加し、既存の `from: resources/cli` / `to: cli` は変更しない。ディレクトリ単位で配置することで、既存 CLI と同じ `.app` 参照方式によりシンボリックリンクだけで自動アップデートに追従できる（D2）。
- `SKILL.md` の frontmatter は既存スキル（例: `.claude/skills/task-docs/SKILL.md`）に揃え、`name: naniyaru` と `description: |` ブロックスカラー（概要・`TRIGGER:`・`SKIP:` を含む日本語記述）とする。
- `SKILL.md` 本文は 150 行以内に収めるため、`design.md` R3 の 5 要素を簡潔な 5 節（役割分担 / ドメイン制約 / 安全ルール / 頻出コマンド例 / 詳細ヘルプの確認先）に整理する。詳細オプション・JSON 出力スキーマの網羅記述や、メモ文字数上限のような変わりやすい内部数値は記載しない（D3）。
- コマンド例・インライン記述は `src/cli/args.ts`（`parseCliArgs` / `formatHelp` の 4 トピック）、ステージ 5 値は `src/shared/types.ts`（`STAGES`）および `src/shared/task.ts`（`isStage`）、`NANIYARU_` 始まりの環境変数名は `src/cli/args.ts`（`NANIYARU_FORMAT`）および `src/cli/run.ts`（`NANIYARU_DATA_DIR` / `NANIYARU_PROJECT`）と一致させる（N1）。
- `README.md` のスキル用シンボリックリンク手順では、対象がファイルではなくディレクトリであるため、既存 CLI 手順の `ln -sf` ではなく `-n` を付けた `ln -sfn` を用いる（再実行時に既存リンクの中へネストしないようにするため）。配置先例は Claude Code（`~/.claude/skills/naniyaru`）や Antigravity 等（`~/.agents/skills/naniyaru`）とする。
- CLI 本体（`src/cli/`）およびリポジトリ開発用スキル（`.claude/skills/`）は変更しない（D1・N3）。

## 検証方法

実装後、メインが以下を実行して確認する:

- `npm run typecheck`・`npm run lint`・`npm test`・`npm run build` の成功（N4）
- `npm run dist` 実行後、`dist/mac-arm64/naniyaru.app/Contents/Resources/skills/naniyaru/SKILL.md` が `resources/skills/naniyaru/SKILL.md` とバイト一致し、一時ディレクトリからのシンボリックリンク経由でも同一内容を読めること（R2）
- `SKILL.md` の行数（150 行以内）・コマンド例が `parseCliArgs` で解釈できる構文か（プレースホルダ置換後）／ステージ値／環境変数名の突合・R3 の 5 要素の意味面の目視確認（R1・R3・N1・N2）
- `README.md` の「CLI（naniyaru コマンド）」節に追加した小見出し・リンク先パス・`ln -sfn` 手順・自動アップデート追従の記載の目視確認（R4）
- `git status --porcelain` および `git diff --name-only main` に `.claude/skills/` と `src/cli/` が含まれないこと（N3）

## 既知の制約・未解決の疑問

なし

## レビュー指摘と対応

### レビュー第 1 回（2026-12-21、ドキュメント）

- **指摘:** 「実装状況」の「新規 ADR の追加と索引・テストへの ADR ID 追記」に対して、「構成」に ADR ファイルと索引が無く、テストへの ID 追記も `design.md` スコープ外の記述になっている（確度: 高）
  - **対応:** 「構成」に新規 ADR ファイルと `docs/adr/active/README.md`（メイン担当）を追加し、「実装状況」の表現を「新規 ADR の追加と索引の更新」に整理した（実装エージェント向けの文書なので個別テストファイル名は書かない）
  - **状態:** 対応済み
- **指摘:** 「検証方法」節が無く、R2・N1・N2・N4 の確認方法が反映されていない（確度: 高）
  - **対応:** 「検証方法」節を追加した
  - **状態:** 対応済み
- **指摘:** `design.md` R3 の 5 要素のうち安全ルールのみ詳細転記され粒度が不揃い（確度: 中）
  - **対応:** 仕様の丸写しを避け、5 節構成として `design.md` R3 を参照する形に揃えた
  - **状態:** 対応済み
- **指摘:** `design.md` N1 のステージ定義の参照先が `src/shared/task.ts` のみで、`STAGES` のある `src/shared/types.ts` が抜けている（確度: 中）
  - **対応:** `design.md` N1 を `src/shared/types.ts`（`STAGES`）・`src/shared/task.ts`（`isStage`）に更新した
  - **状態:** 対応済み
- **指摘:** 安全ルールや `README.md` 追記内容の再掲が多く、技術的判断としての理由が薄い（確度: 低）
  - **対応:** `design.md` の再掲を削り、`ln -sfn` 採用理由や `formatHelp` 4 トピックとの整合など技術的選択理由を中心に書き直した
  - **状態:** 対応済み
- **指摘:** 参考にする既存スキルの frontmatter 形式が未明示（確度: 低）
  - **対応:** `.claude/skills/task-docs/SKILL.md` と `description: |` ブロックスカラー形式（`TRIGGER:` / `SKIP:`）を明記した
  - **状態:** 対応済み

### レビュー第 2 回（2026-12-21、ドキュメント）

- **指摘:** 「検証方法」に R4（`README.md` のスキル手順・`ln -sfn`・自動アップデート追従）の確認項目が抜けている（確度: 中）
  - **対応:** 「検証方法」に `README.md` の該当節の目視確認（R4）を追加した
  - **状態:** 対応済み
- **指摘:** 「検証方法」3 項目目に `parseCliArgs` で解釈できる構文かの確認観点が未明示（確度: 低）
  - **対応:** プレースホルダ置換後に `parseCliArgs` で解釈できる構文かの確認観点を追記した
  - **状態:** 対応済み

### レビュー第 3 回（2026-12-22、コード）

- **指摘:** 省略形インライン記述の検査が単一トークンのオプションしか見ず、`--format text` のような「オプション＋値」の複数トークン表記を検知しない（確度: 中）
  - **対応:** 先頭オプション名と `--format` 値制約および後続オプションの検証を追加した
  - **状態:** 対応済み
- **指摘:** コマンド横断の許可集合のため、別コマンド所属のサブコマンド・オプションの組み合わせをすり抜ける（確度: 中）
  - **対応:** `src/cli/args.ts` の各コマンド定義からコマンド・サブコマンド別の許可オプション対応表を構築して照合するよう修正した
  - **状態:** 対応済み
- **指摘:** 紐づけ範囲の確認が `プロジェクト` の部分一致のみになっている（確度: 低）
  - **対応:** `/(同じ|同一|属する)プロジェクト/` の検査に厳密化した
  - **状態:** 対応済み
- **指摘:** `NANIYARU_*` 環境変数名の照合先がハードコードになっている（確度: 低）
  - **対応:** `src/cli/args.ts` と `src/cli/run.ts` から動的抽出した集合と照合するよう修正した
  - **状態:** 対応済み
- **指摘:** オプション判定の `tok.startsWith('--')` 分岐が `tok.startsWith('-')` と重複している（確度: 低）
  - **対応:** `tok.startsWith('-')` の 1 分岐に統合した
  - **状態:** 対応済み
- **指摘:** `.claude/skills/` 分離確認が壊れた symlink や同一実体を指す symlink を検出しない（確度: 低）
  - **対応:** `fs.lstatSync` と `entry.isSymbolicLink()` + `fs.realpathSync` によるチェックに変更した
  - **状態:** 対応済み
- lint 化の候補: function-signature-typing / 関数の戻り値型明示 / `eslint.config.mjs` の `@typescript-eslint/explicit-function-return-type` が `allowExpressions: true` のため、変数代入アロー関数の戻り値型省略を検出しない（`allowExpressions: false` と `allowTypedFunctionExpressions: true` の併用を検討できる）

### レビュー第 4 回（2026-12-22、コード）

- **指摘:** `--format=yaml` のような `=` 付き表記と後続位置の `--format` 値検証に隙間がある（確度: 中）
  - **対応:** `splitOptionToken` と `validateOptionTokens` にまとめ、先頭・後続の両位置で `=` 分割と `--format` 値検証を行うよう修正した
  - **状態:** 対応済み
- **指摘:** `.claude/skills/` 配下に別名のディレクトリ symlink がある場合に中を辿らない（確度: 低）
  - **対応:** ディレクトリ実体との包含比較および循環防止付き再帰走査を追加した
  - **状態:** 対応済み
- **指摘:** `hasPathEntry` が `ENOENT` 以外のエラーも `false` にしている（確度: 低）
  - **対応:** `err.code === 'ENOENT'` のみ `false` を返し、それ以外は再送出するよう修正した
  - **状態:** 対応済み
- **指摘:** `extractCliSpec` の `globalOptions` がハードコードのままになっている（確度: 低）
  - **対応:** `src/cli/args.ts` の `Global Options:` 節から動的抽出するよう修正した
  - **状態:** 対応済み
- lint 化の候補: function-signature-typing / 関数の戻り値型明示 / `eslint.config.mjs` の `@typescript-eslint/explicit-function-return-type` の `allowExpressions: true`（レビュー第 3 回と同一）

### レビュー第 5 回（2026-12-22、コード）

- **指摘:** `extractCliSpec` の `globalOptions` 抽出がクォート必須の正規表現を使っており、`Global Options:` ヘルプ節に対して常に空の `Set` になる（確度: 高）
  - **対応:** 非クォート向けの `extractUnquotedOptionStrings` で抽出し、`--data-dir` / `--format` / `--no-notify` を含むアサーションを追加した
  - **状態:** 対応済み
- **指摘:** `devRealPath` が `/` の場合に親ディレクトリ判定が `'//'` になる（確度: 低）
  - **対応:** `dirPrefix` で末尾の区切り文字重複を防いだ
  - **状態:** 対応済み
- **指摘:** `fs.realpathSync(devEntry)` の `catch` が `ENOENT` / `ELOOP` 以外のエラーも握りつぶしている（確度: 低）
  - **対応:** `ENOENT` / `ELOOP` のみ `continue` し、それ以外は再送出するよう修正した
  - **状態:** 対応済み
- **指摘:** 値を取らないフラグオプションへの `=` 付き表記を検知できない（確度: 低）
  - **対応:** `VALUE_OPTIONS` を抽出し、`inlineValue !== undefined` のとき `valueOptions` 含有を検証するよう修正した
  - **状態:** 対応済み
- lint 化の候補: function-signature-typing / 関数の戻り値型明示 / `eslint.config.mjs` の `@typescript-eslint/explicit-function-return-type` の `allowExpressions: true`（レビュー第 3 回と同一）

### レビュー第 6 回（2026-12-22、コード）

- **指摘:** `extractCliSpec` で抽出した `valueOptions` にサニティチェックのアサーションが無い（確度: 低）
  - **対応:** 現行 `VALUE_OPTIONS` の全 10 件が正しく抽出できていることを確認済みであり、将来の `src/cli/args.ts` 構文変更に対するテスト側サニティチェックに留まる低確度指摘のため対応見送りとした
  - **状態:** 対応見送り（将来耐性の低確度指摘のため）
- lint 化の候補: なし
