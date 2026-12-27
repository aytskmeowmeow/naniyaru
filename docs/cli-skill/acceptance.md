# 受け入れ要件: AI エージェント向けの naniyaru CLI スキルを同梱する

- 状態: 承認済み（2026-12-21）

出典の R・N・D は design.md の要件・決定事項。
実装具象値の根拠: メモ文字数上限は `src/main/db.ts` の `MAX_MEMO_LENGTH`（`20_000`）、`.app` 出力先は `package.json` の `dist` スクリプト（`dist/mac-arm64/naniyaru.app`）、環境変数名（`NANIYARU_DATA_DIR` / `NANIYARU_FORMAT` / `NANIYARU_PROJECT`）の参照元は `src/cli/args.ts`・`src/cli/run.ts`。

### AC-1. スキルファイルの配置と frontmatter・本文言語が仕様どおりである

- 種別: 機能
- 出典: R1、D2
- 確認方法: ① 自動テスト
- Given リポジトリの `resources/skills/naniyaru/SKILL.md`
- When ファイルを読み込んで先頭の YAML frontmatter と本文を解析する
- Then ファイルが存在し、`---` で区切られた YAML frontmatter に `name: naniyaru` と、`TRIGGER` および `SKIP` の両キーワードを含む日本語の `description` があり、本文が空でなく日本語で記述されている（トリガー・非対象の意味の妥当性は AC-9 で確認する）

### AC-2. electron-builder.yml にスキル同梱設定が追加され既存 CLI 設定が維持されている

- 種別: 機能
- 出典: R2、D2
- 確認方法: ① 自動テスト
- Given リポジトリの `electron-builder.yml`
- When `extraResources` の定義を読み込む
- Then `from: resources/skills` かつ `to: skills` のエントリが存在し、既存の `from: resources/cli` かつ `to: cli` のエントリも維持されている

### AC-3. SKILL.md 本文に必要なキーワード・頻出コマンド例・ヘルプ委譲が含まれている

- 種別: 機能
- 出典: R3、D3
- 確認方法: ① 自動テスト
- Given `resources/skills/naniyaru/SKILL.md` の本文
- When 必須キーワード・コマンド例・ヘルプ委譲記述の有無を検査する
- Then 以下の要素がすべて含まれている（意味面の正しさは AC-9 で確認する）:
  - (a) 役割分担のキーワード: `naniyaru`・`gh`・`ローカル`・`Issue`・`PR`・`CI`・`レビュー`
  - (b) ドメイン制約のキーワード: ステージ 5 値（`waiting` / `ready` / `assigned` / `inProgress` / `mergeWait`）、自動上書き・矛盾警告、`task complete`、紐づけ制約（`0〜1` / 同一プロジェクト / 未完了タスク 1 件まで を示す記述）、関連リンク制約（`https://`・`5 件`）、プロジェクト自動解決順（`NANIYARU_PROJECT`・`git remote`・`単一プロジェクト`）、`JSON`、自動通知・`reload --refresh`
  - (c) 安全ルールのキーワード: `--append`・`task show`・`project delete --yes`・`task memo --clear`・`project remove-repo`・`task complete` に関する記述
  - (d) 頻出コマンド例: `status` / `task list` / `task show` / `task create` / `task memo`（`--append`）/ `task link-issue` / `task link-pr` / `task url add` / `task complete` / `reload --refresh`
  - (e) `--help` への委譲: `naniyaru --help`・`naniyaru task --help`・`naniyaru project --help`・`naniyaru task url --help`

### AC-4. SKILL.md 内のコマンド例・インライン記述・ステージ値・環境変数名が現行 CLI と一致している

- 種別: 非機能
- 出典: N1、D1
- 確認方法: ① 自動テスト
- Given `resources/skills/naniyaru/SKILL.md` のフェンス付きコードブロック内の `naniyaru ...` 行、本文中のインラインコードに書かれたコマンド／オプション表記、ステージ値、および `NANIYARU_` 始まりの環境変数名
- When 以下の手順で現行 CLI と照合する:
  - `naniyaru` で始まる完全形のコマンド行・インラインコマンド表記は、引用符付き文字列を 1 トークンとして分割し、`<id>` / `<task-id>` / `<url-id>` 等の ID プレースホルダを `1`、`--format` の値プレースホルダを `json`、その他の `<...>` プレースホルダをダミー文字列（例: `example`）に置換してから `parseCliArgs`（`src/cli/args.ts`）に渡す
  - `naniyaru` 接頭辞や必須引数を省略したインラインコード表記（例: `task complete`・`project delete --yes`・`task memo --clear`・`reload --refresh`・`--append` 等）は、現行 CLI（`src/cli/args.ts`）に実在するコマンド・サブコマンド・オプション名の許可集合と照合する
  - ステージ値は `isStage`（`src/shared/task.ts`、`src/cli/run.ts` の `requireStage` が利用）で検証する
  - `NANIYARU_` 始まりの環境変数名は `src/cli/args.ts` および `src/cli/run.ts` が参照する環境変数名と照合する
- Then すべてのコマンド例・インライン記述が現行 CLI と一致し、存在しないコマンド・サブコマンド・オプションを含まない。ステージ値は 5 値（`waiting` / `ready` / `assigned` / `inProgress` / `mergeWait`）と一致し、`NANIYARU_` 始まりの環境変数名も現行 CLI が参照するもの（`NANIYARU_DATA_DIR` / `NANIYARU_FORMAT` / `NANIYARU_PROJECT`）だけである

### AC-5. SKILL.md が行数・ハードコード制限を守り、開発用スキルから配置分離されている

- 種別: 非機能
- 出典: N2、N3、D1、D3
- 確認方法: ① 自動テスト
- Given `resources/skills/naniyaru/SKILL.md` および `.claude/skills/`
- When ファイルの行数・記述内容および `.claude/skills/` 配下の構成を確認する
- Then `SKILL.md` の総行数が 150 行以内であり、メモ文字数上限値（`20000` / `20,000` / `20_000` / `2万` / `2 万`）のハードコードを含まず、`.claude/skills/naniyaru` が存在せず、かつ `resources/skills/naniyaru/SKILL.md` と同一内容のファイルが `.claude/skills/` 配下に存在しない（網羅記述の有無および既存ディレクトリ未変更は AC-9 で確認する）

### AC-6. README.md にスキルのセットアップ手順と自動アップデート追従の説明がある

- 種別: 機能
- 出典: R4、D1、D2
- 確認方法: ① 自動テスト
- Given リポジトリの `README.md`
- When 「CLI（naniyaru コマンド）」セクション内のスキル向け案内（小見出しまたは該当ブロック）を読み込む
- Then スキル向けの案内の中に、`/Applications/naniyaru.app/Contents/Resources/skills/naniyaru` を対象とした `ln -s` 系コマンド例（`~/.claude/skills/naniyaru` などの配置先例を含む。Claude Code / Antigravity 等への言及を含む）と、スキルも `.app` の自動アップデートに追従する旨が記載されている

### AC-7. npm run dist で .app にスキルが同梱され symlink 経由で読み取れる

- 種別: 機能
- 出典: R2、D2
- 確認方法: ② Claude がローカル環境で確認
- Given 実装後のタスクの worktree
- When `npm run dist` を実行し、生成された `dist/mac-arm64/naniyaru.app/Contents/Resources/skills/naniyaru` を一時ディレクトリへシンボリックリンクする
- Then `npm run dist` が終了コード 0 で成功し、`dist/mac-arm64/naniyaru.app/Contents/Resources/skills/naniyaru/SKILL.md` が `resources/skills/naniyaru/SKILL.md` とバイト単位で一致し、シンボリックリンク経由の `SKILL.md` も同一内容で読み取れる

### AC-8. 既存の型チェック・lint・テスト・ビルドがすべて成功する

- 種別: 非機能
- 出典: N4
- 確認方法: ② Claude がローカル環境で確認
- Given 実装後のタスクの worktree
- When `npm run typecheck`・`npm run lint`・`npm run test`・`npm run build` を実行する
- Then すべてのコマンドが終了コード 0 で成功する

### AC-9. SKILL.md の意味面の正確性・非網羅性・既存領域の未変更が確認されている

- 種別: 非機能
- 出典: R3、N2、N3、D1、D3
- 確認方法: ② Claude がローカル環境で確認
- Given 実装後のタスクの worktree の `resources/skills/naniyaru/SKILL.md` およびベースブランチとの差分
- When `SKILL.md` 全文を目視確認し、`git status --porcelain`（未追跡ファイル含む）および `git diff --name-only main`（コミット後の再確認時は `git diff --name-only main...HEAD` も併用）を実行する
- Then frontmatter の `description`（TRIGGER / SKIP）と本文の (a) 役割分担、(b) ドメイン制約（ステージは計算ステージが**変わったときだけ**自動で上書きされ、同じ間は手動変更を尊重する点・矛盾警告・完了は手動のみ・1 タスクあたり Issue 0〜1 件／PR 0〜1 件・同一プロジェクトのリポジトリのみ・1 Issue/PR に未完了タスク 1 件まで・関連リンク `https://` のみ最大 5 件・自動解決順 `NANIYARU_PROJECT` → `git remote` → 単一プロジェクト・既定 JSON 出力・自動リロード通知と `reload --refresh`）、(c) 安全ルール（既存メモ保護・破壊的操作のユーザー確認・無断完了の抑止、ADR-0059 との整合）の意味に誤りがない。また CLI の全オプション一覧や JSON 出力スキーマの網羅記述になっておらず、`git status --porcelain`・`git diff --name-only main`（コミット後は `main...HEAD`）のいずれにも `.claude/skills/` および `src/cli/` 配下のファイルが含まれない
