# 実装方針と現在地 — README.md の利用者向け整備と CONTRIBUTING.md への開発者情報分離

## 実装状況

| 項目                                                      | 状態   | メモ                                      |
| --------------------------------------------------------- | ------ | ----------------------------------------- |
| 1. タスク文書（`design.md` / `impl.md`）作成とレビュー    | 完了   | `doc-reviewer` 第 1 回指摘 7 件を反映済み |
| 2. `README.md` の利用者向け整備と `CONTRIBUTING.md` 作成  | 未着手 |                                           |
| 3. フォーマット・lint・テスト・リンク・残留語チェック検証 | 未着手 |                                           |
| 4. `code-reviewer` によるコードレビューと指摘対応         | 未着手 |                                           |

## 構成

- **変更**: `README.md` — 利用者向けの導入・使い方・設定・CLI・アップデート情報と `CONTRIBUTING.md` へのリンクのみで構成する
- **追加**: `CONTRIBUTING.md` — 技術スタック・開発環境セットアップ・npm コマンド・ローカルビルド/開発版の注意点・リリース手順・動作確認手順・設計メモ・仕様書/ADR への案内を集約する

## 技術的判断

1. **利用者向け `README.md` の情報設計・最新化・読み順**
   - 初見の利用者が上から順に使い始められるよう、「概要 → 前提環境 → インストール → 基本的な使い方 → ボードのステージ → 設定 → CLI → アップデート → 開発者向けリンク」の順で並べる。
   - 現行仕様（`ADR-0005`・`ADR-0007`・`ADR-0008`・`ADR-0009`・`ADR-0010`・`ADR-0043`・`ADR-0044`・`ADR-0048`・`ADR-0049`・`ADR-0050`・`ADR-0051`・`ADR-0053`・`ADR-0054`・`ADR-0055` 等）を反映し、ボードはタスクのカードのみ、カードは閲覧専用で「編集」ボタンから開く編集モーダルでタイトル・ステージ・Issue/PR 紐づけ・メモ・関連リンク（最大 5 件・`https://` のみ・ラベル省略時はホスト名）・手動完了を操作すること、手動ステージ選択と計算ステージ変更時の自動上書き・矛盾警告・状態不明時の維持・closed/merged PR の表示継続・open Issue 100 件上限を明記する。
   - `README.md` からは実装内部の識別子（`src/shared/stage.ts`、`better-sqlite3`、`closingIssuesReferences`、Tarjan 法、`SUCCESS` / `APPROVED` / `MERGEABLE` の生文字列等）や開発版向け注記（プロジェクト直下 `config.json`、`npm run cli`、`build:cli`、`config.example.json`、開発版では自動更新しない、開発版との多重起動不可等）を取り除き、`CONTRIBUTING.md` へ集約する。
   - マージ可能条件は利用者向けに「CI 通過・レビュー承認済み・コンフリクトなし」のように平易な表現で記載し、正確な判定文字列（`SUCCESS` / `APPROVED` / `MERGEABLE`）は `CONTRIBUTING.md` の設計メモに残す。
2. **`CONTRIBUTING.md` の最新化方針**
   - `package.json`・`src/` / `resources/` / `scripts/` の実ファイル一覧・`src/renderer/src/CardView.tsx` / `src/renderer/src/TaskEditor.tsx` / `src/main/appMenu.ts` / `src/main/index.ts`・有効な ADR に照合して最新化する。
   - 動作確認手順は現行 UI（カードの「編集」ボタンから開く編集モーダルでのタイトル・ステージ・Issue/PR 紐づけ・メモ・関連リンク・完了操作）と CLI 連携（`npm run cli -- status` 等と起動中アプリへの即時反映）を反映する。
   - コマンド表は `package.json` の全スクリプト（ライフサイクルフックの `postinstall` はセットアップ節で説明し、`preview` を含めた実行コマンド 12 件）を網羅する。
3. **既存 ADR 参照時の整合ルール遵守**
   - `design.md` に列挙する ADR ID は `ny-adr` / `task-docs`（`[docs-adr-numbering]`）の規約に従い、`docs/adr/active/` に実在するもののみを範囲記法を使わず 1 件ずつ記載したことを手動で確認する。
   - `npm run lint:adr`（`scripts/check-adr.mjs`）は `docs/adr/active/` の `- テスト:` ヘッダ表記および `src/**/*.{ts,tsx}` 内の `ADR-xxxx` 参照の整合チェックとして実行する。

## 検証方法

運用ルート（`dev-route-ops`）のため、以下のコマンドと目視/検索確認で検証する:

1. `npm --prefix /Users/konoreiji/naniyaru-readme-split run format:check`（Prettier チェック）
2. `npm --prefix /Users/konoreiji/naniyaru-readme-split run lint`（ESLint + `lint:adr`）
3. `npm --prefix /Users/konoreiji/naniyaru-readme-split test`（テスト基盤があるため毎回実行）
4. `README.md`・`CONTRIBUTING.md` 内のすべての相対リンク先（`CONTRIBUTING.md`, `README.md`, `config.example.json`, `.github/workflows/release.yml`, `docs/adr/active/README.md`, `docs/adr/README.md` を含む）の実在確認
5. `README.md` に開発者向け語句（`npm run`, `npm install`, `npm test`, `npm version`, `build:cli`, `config.example.json`, `src/`, `better-sqlite3`, `closingIssuesReferences`, `Tarjan`, `SUCCESS`, `APPROVED`, `MERGEABLE`, `開発版`, `多重起動`, `プロジェクト直下`）が残留していないことの検索確認
6. `CONTRIBUTING.md` 内のファイル一覧・コマンド表・UI ラベルが実ファイルと一致していることの照合

## 既知の制約・未解決の疑問

- なし

## レビュー指摘と対応

### レビュー第 1 回（2026-12-21、ドキュメント）

| #   | 区分     | 該当箇所                                             | 内容                                                                                                               | 対応                                                                     | 状態     |
| --- | -------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | -------- |
| 1   | 仕様乖離 | `impl.md`「技術的判断」3                             | `npm run lint:adr` が `design.md` や範囲記法を検査する旨の記述誤り                                                 | 規約の手動確認と `scripts/check-adr.mjs` の実検査対象を区別して記述      | 対応済み |
| 2   | 記述漏れ | `impl.md`「技術的判断」1・2                          | `README.md` 側への現行仕様（編集モーダル・手動/自動ステージ・関連リンク等）反映方針が未記載                        | `impl.md`「技術的判断」1 に反映方針を追記                                | 対応済み |
| 3   | 網羅漏れ | `impl.md`「検証方法」5                               | 残留検索対象に `SUCCESS` / `APPROVED` / `MERGEABLE` / `build:cli` / `config.example.json` / 開発版関連語句が未記載 | 検索対象に追加して「技術的判断」1 と一致させた                           | 対応済み |
| 4   | 記述漏れ | `design.md`「仕様」`## ボードのステージ`・振り分け表 | 手動ステージ・自動上書き・矛盾警告・状態不明時維持が未記載、100 件上限の記載先が表と不整合                         | 両箇所に追記・補足                                                       | 対応済み |
| 5   | 記述漏れ | `design.md`「仕様」`## コマンド`                     | `package.json` の `preview`・`postinstall` の扱いが未記載                                                          | `preview` を一覧に追加、`postinstall` はセットアップ節で説明する旨を明記 | 対応済み |
| 6   | 網羅漏れ | `design.md`「前提」                                  | DB 内部スキーマ・移行・起動時チェック系 ADR の扱いが未記載                                                         | 詳細仕様に踏み込まないため対象外とする旨を「前提」に明記                 | 対応済み |
| 7   | 記述漏れ | `impl.md`「検証方法」4                               | 相対リンク確認対象が固定 6 件の列挙のみ                                                                            | 両文書内のすべての相対リンク先を対象とするよう修正                       | 対応済み |
