# AI エージェント向けの naniyaru CLI スキルを同梱する

## 目的・背景

`naniyaru` は AI エージェント向けに CLI（`naniyaru` コマンド）を `.app` に同梱している（ADR-0056・ADR-0058）。

しかし独自 CLI は AI エージェントがプロンプトやスキルなしでは存在自体を認知しづらく、また `--help` だけでは伝わりにくいドメイン前提（`gh` との役割分担、計算ステージによる自動上書き、手動完了、メモの上書き防止など）がある。

AI エージェントが別リポジトリ等の作業中にも `naniyaru` CLI を安全・的確に使えるよう、エージェント向けスキル（`SKILL.md`）をリポジトリに用意して `.app` に同梱し、`README.md` にセットアップ手順を追記する。

## 前提

### 関係する active の ADR

- ADR-0002: 1 タスクに紐づけられる Issue・PR はそれぞれ 0〜1 件
- ADR-0003: 1 つの Issue / PR に紐づけられる未完了のタスクは 1 件まで
- ADR-0004: タスクに紐づけられるのはそのプロジェクトのリポジトリの Issue / PR だけ（Issue と PR は別々のリポジトリでもよい）
- ADR-0005: タスクのステージは手動で 5 列（`waiting` / `ready` / `assigned` / `inProgress` / `mergeWait`）から選べ、計算ステージが変わったときだけ自動で上書きする
- ADR-0007: 保存済みのステージが計算ステージと違う間は「矛盾」として警告する
- ADR-0009: タスクは手動で「完了」にしたときだけ完了する
- ADR-0048: タスクの項目はタイトル・Issue・PR・メモ・関連リンクだけ
- ADR-0049: 1 タスクの関連リンクは 5 件まで
- ADR-0050: 関連リンクの URL は `https:` のみ
- ADR-0056: CLI はローカル SQLite DB を直接読み書きし、GitHub の状態取得は `gh` に任せ、AI エージェント向けの構造化出力とプロジェクト自動解決を持つ
- ADR-0057: CLI の書き込みは起動中のアプリへ自動通知し、明示的な `reload` コマンド（`--refresh` 対応）も用意する
- ADR-0058: CLI は `.app` にバンドルとラッパーを同梱し、シンボリックリンク経由で `.app` の自動アップデートに追従させる
- ADR-0059: CLI のプロジェクト削除は誤操作防止のため `--yes` フラグを必須にし、タスク完了はフラグなしで実行する

### 関係する開いている issue（申し送り）

- 直接の前提・ブロッカーとなる open issue はなし（`#17`「タスクのメモの文字数上限を見直す」は、スキルにメモ文字数上限をハードコードしないことで影響を受けない）。

## スコープ

- 対象:
  - AI エージェント向けスキルファイル `resources/skills/naniyaru/SKILL.md` の作成
  - `electron-builder.yml` の `extraResources` に `resources/skills` → `skills` を追加し、`.app` 内の `Contents/Resources/skills/naniyaru/SKILL.md` として同梱する
  - `README.md` の CLI セクションにスキルのセットアップ手順（シンボリックリンクの作成例・自動アップデート追従）を追記する
  - 本タスクの仕様決定を新規 ADR として `docs/adr/active/` に追加する
- 対象外:
  - CLI 本体（`src/cli/`）への補助コマンド追加（例: `naniyaru skill path` / `print`）（D1）
  - 全サブコマンド・全オプション・JSON スキーマの完全リファレンス化（D3）
  - 個人の開発ワークフロー（PR 作成時に自動でタスク完了にする等）の強制（D3）
  - リポジトリ開発用スキル（`.claude/skills/`）の変更

## 要件

### 機能要件

- R1: `resources/skills/naniyaru/SKILL.md` に、YAML frontmatter（`name: naniyaru` およびトリガー条件を含む `description`）と本文を備えたスキルファイルが存在する。
- R2: `electron-builder.yml` の `extraResources` に `from: resources/skills`、`to: skills` が定義されており、`npm run dist` でビルドされる `.app` の `Contents/Resources/skills/naniyaru/SKILL.md` にスキルファイルが同梱される。
- R3: `SKILL.md` の本文は薄い実務ガイドとして以下を含む:
  1. 役割分担: ローカルのタスク・メモ・関連リンク・プロジェクト管理は `naniyaru`、GitHub の Issue / PR / CI / レビュー状態の参照・操作は `gh` を使うこと（ADR-0056）
  2. ドメイン制約: ステージ 5 値（`waiting` / `ready` / `assigned` / `inProgress` / `mergeWait`）と計算ステージによる自動上書き・矛盾警告（ADR-0005・ADR-0007）、完了は手動 `task complete` のみ（ADR-0009）、1 タスクあたり Issue 0〜1 件・PR 0〜1 件（同一プロジェクトのリポジトリのみ・1 Issue/PR に未完了タスク 1 件まで、ADR-0002・ADR-0003・ADR-0004）、関連リンクは `https://` のみ最大 5 件（ADR-0049・ADR-0050）、`--project` 省略時の自動解決順（`NANIYARU_PROJECT` → `git remote` → 単一プロジェクト）・既定 JSON 出力・書き込み時の自動リロード通知と `reload --refresh`（ADR-0056・ADR-0057）
  3. 安全ルール: 既存メモを消さないため追記は `--append` を使い上書き・`--clear` の前に `task show` で確認すること、破壊的・影響の大きい操作（`project delete --yes`・`task memo --clear`・`project remove-repo` 等）はユーザー確認を得てから実行すること（ADR-0059）、タスク完了（`task complete`）をユーザーの明示指示や合意なしに勝手に実行しないこと
  4. 頻出コマンド例（`status` / `task list` / `task show` / `task create` / `task memo --append` / `task link-issue` / `task link-pr` / `task url add` / `task complete` / `reload --refresh` の最小限の例）
  5. 詳細な引数・オプションの確認先として `naniyaru --help`・`naniyaru task --help`・`naniyaru project --help`・`naniyaru task url --help` への委譲
- R4: `README.md` の CLI セクションに、`/Applications/naniyaru.app/Contents/Resources/skills/naniyaru` へのシンボリックリンク作成手順（Claude Code / Antigravity 等のスキル配置先向け）と、`.app` の自動アップデートに追従する旨が記載されている。

### 非機能要件

- N1: `SKILL.md` 内に記載する `naniyaru` のコマンド・サブコマンド・オプション・ステージ値・環境変数名はすべて現行 CLI（`src/cli/`、`src/shared/types.ts` の `STAGES`、`src/shared/task.ts` の `isStage`）と一致し、存在しないコマンド・オプションを含まない。
- N2: `SKILL.md` は薄いガイドに留め（150 行以内）、CLI の全オプション一覧・JSON 出力スキーマの網羅記述やメモ文字数上限のような変わりやすい内部数値をハードコードしない。
- N3: リポジトリ開発用スキル（`.claude/skills/`）と配置を分離し、`.claude/skills/` および CLI 本体コード（`src/cli/`）を変更しない。
- N4: 既存の `npm run typecheck`・`npm run lint`・`npm test`・`npm run build` がすべて成功する。

## 仕様

### ファイル配置と `.app` パッケージング契約

- リポジトリ内配置: `resources/skills/naniyaru/SKILL.md`
- `electron-builder.yml` の `extraResources` に `- from: resources/skills` / `to: skills` を追加する（既存の `resources/cli` → `cli` は維持する）
- `.app` 内配置: `naniyaru.app/Contents/Resources/skills/naniyaru/SKILL.md`
- ディレクトリ単位でシンボリックリンクできる構成とする（例: `ln -sfn /Applications/naniyaru.app/Contents/Resources/skills/naniyaru ~/.claude/skills/naniyaru`）

### `SKILL.md` の契約

- 先頭に YAML frontmatter（`---` 区切り）を持ち、`name: naniyaru` および利用すべき場面（TRIGGER）と使わない場面（SKIP）を明示した日本語の `description` を含める
- 本文は日本語で簡潔に記述し（全体 150 行以内）、R3 の 5 要素を網羅し、コマンド例は現行 CLI の `parseCliArgs` でエラーなく解釈できる形にする（実在しないフラグやプレースホルダ以外の不正構文を書かない）

### `README.md` の記載仕様

- 「CLI（naniyaru コマンド）」節の中に「AI エージェント用スキル」小見出し（または「セットアップ」内の案内）を追加し、`/Applications/naniyaru.app/Contents/Resources/skills/naniyaru` を各エージェントのスキルディレクトリ（例: `~/.claude/skills/naniyaru`、`~/.agents/skills/naniyaru` 等）へシンボリックリンクする手順と、`.app` の自動アップデートに追従する旨を記載する

## 決定事項

| ID | 決定日 | 内容 | 理由 |
|---|---|---|---|
| D1 | 2026-12-21 | スコープは `.app` への `SKILL.md` 同梱と `README.md` へのセットアップ手順追記とし、CLI 本体（`src/cli/`）への補助コマンド追加は行わない | 最小構成で CLI コードへの変更リスクを避けつつ、既存の CLI シンボリックリンク配布と同じ運用で自動アップデート追従を実現できるため |
| D2 | 2026-12-21 | スキルファイルは `resources/skills/naniyaru/SKILL.md` に置き、`electron-builder.yml` の `extraResources` で `.app` 内の `Contents/Resources/skills/naniyaru/SKILL.md` として同梱する | ディレクトリ名自体が `naniyaru` となりエージェントのスキルディレクトリへそのままシンボリックリンクしやすく、リポジトリ開発用スキル（`.claude/skills/`）とも明確に分離できるため |
| D3 | 2026-12-21 | `SKILL.md` は薄い実務ガイド（トリガー・`gh` との役割分担・ドメイン制約・安全ルール・頻出コマンド例 + 詳細は `--help` へ委譲）とする | 全コマンド・オプションを二重管理すると CLI 変更時にドリフトしやすく、また個人の開発ワークフローを強制せず汎用的に保てるため |

## 未決事項

なし
