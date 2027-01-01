# ADR-0063. AI エージェント向けの naniyaru CLI スキルを .app に同梱し、薄い実務ガイドとして提供する

- 状態: 有効
- 決定日: 2026-12-21
- 出典: docs/cli-skill D1・D2・D3（design.md の決定事項）
- 置き換え元: なし
- テスト: 未作成（一部）。既存: `tests/acceptance/main/cliSkill.acceptance.test.ts` の `describe('AC-1: スキルファイルの配置と frontmatter・本文言語')`・`describe('AC-2: electron-builder.yml の extraResources 設定')`・`describe('AC-3: SKILL.md 本文の必須要素・頻出コマンド例・ヘルプ委譲')`・`describe('AC-4: SKILL.md 内のコマンド・オプション・ステージ値・環境変数名の現行 CLI 整合')`・`describe('AC-5: SKILL.md の行数・ハードコード制限と配置分離')`・`describe('AC-6: README.md のスキルセットアップ手順と自動アップデート追従')`。未作成: `npm run dist` で生成される `.app` 内の同梱ファイル一致とシンボリックリンク経由読み取りの自動テスト（ローカル環境で `npm run dist` により確認済み）

## 決定

- AI エージェント向けの `naniyaru` CLI スキルファイル（`SKILL.md`）を `resources/skills/naniyaru/SKILL.md` に配置し、`.app` パッケージ内の `Contents/Resources/skills/naniyaru/SKILL.md` として同梱する
- CLI 本体へのスキル用補助コマンド追加は行わず、`README.md` に各エージェントのスキルディレクトリから `.app` 内のスキルディレクトリへシンボリックリンクを張る手順と、`.app` の自動アップデートに追従する旨を記載する
- スキル本文は薄い実務ガイド（利用トリガー、`gh` との役割分担、ドメイン制約、安全ルール、頻出コマンド例、詳細は `--help` への委譲）に留め、全コマンド・全オプション・JSON 出力スキーマの網羅記述や個人の開発ワークフローの強制は行わない
- リポジトリ開発用スキル（`.claude/skills/`）とは配置を分離する

## 理由

- 既存の CLI 同梱方式（ADR-0058）と同じシンボリックリンク運用に揃えることで、最小構成で CLI 本体への変更リスクを避けつつ `.app` の自動アップデートに追従できるため
- ディレクトリ名自体を `naniyaru` にすることで、エージェントのスキル配置先へそのままシンボリックリンクしやすく、リポジトリ開発用スキルと混ざるのを防げるため
- 全コマンド・オプションをスキルに二重管理すると CLI 変更時にドリフトしやすく、個人の開発ワークフローを強制せず汎用的に保てるため
