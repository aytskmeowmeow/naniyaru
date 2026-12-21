# main へのマージでリリース用 PR を自動で作る（#36）

## 目的・背景

今のリリースは、`npm version patch --no-git-tag-version`・コミット・タグの作成と push を手で行っている（`CONTRIBUTING.md` の「リリースの手順」）。main にマージされるたびに、次のバージョンへ上げるリリース用 PR を自動で作り・更新し、その PR をマージすればタグと GitHub Release までが自動でできるようにして、手作業をなくす。

## 前提

- アプリのコード・振る舞いは変えない（運用ルート。新設・改廃する ADR なし）
- 既存の `.github/workflows/release.yml` は `v*.*.*` タグの push で起動し、テスト・ビルド・zip とチェックサムの作成・Release の作成を行う。使う権限は `GITHUB_TOKEN` だけで secret は不要
- `GITHUB_TOKEN` で push したタグ・コミットでは、他のワークフローが起動しない（GitHub の仕様）
- リポジトリ設定「Allow GitHub Actions to create and approve pull requests」は今は無効（`can_approve_pull_request_reviews: false`）。有効にしないと `GITHUB_TOKEN` で PR を作れない
- コミットメッセージは Conventional Commits ではない（commit-workflow の「英語の 1 行サマリ + 日本語の本文」）

## スコープ

- 対象:
  - リリース用 PR を作る・更新するワークフローの新設
  - リリース用 PR のマージでタグと Release を作る仕組み（`release.yml` の起動条件の変更を含む）
  - `CONTRIBUTING.md` の「リリースの手順」の書き換え
- 対象外:
  - CHANGELOG ファイルの作成
  - PR に対する CI（テスト・lint）の追加
  - アプリのコード・テスト

## 要件

- R1: main に push（マージ）されると、package.json のバージョンを patch で上げるリリース用 PR を作る。リリース用 PR が既に開いていれば、新しく作らずにその PR を更新する（常に 1 本）
- R2: リリース用 PR は、main の最新の内容に package.json / package-lock.json のバージョンの変更だけを足したものにする。本文に、前回のリリースから含まれる変更の一覧を載せる
- R3: リリース用 PR の上でバージョンを手で上げた（minor / major など）あとに main へ別のマージが入ったら、手で上げたバージョンを保ったまま main の変更を取り込む
- R4: リリース用 PR をマージすると、そのバージョンのタグ（`v<version>`）を作り、今の `release.yml` と同じ内容（テスト・ビルド・zip とチェックサム・Release の作成）を自動で行う
- R5: 使う権限は `GITHUB_TOKEN` だけで、secret を足さない
- R6: 手でタグを push してリリースする今の手順も、復旧用として引き続き使える。自動の流れと同じタグで同時に動いても、Release が 2 重に作られたり衝突したりしない（D7）
- R7: `CONTRIBUTING.md` の「リリースの手順」を新しい手順に合わせる。リポジトリ設定（Actions に PR の作成を許可する）が要ること、手でバージョンを上げる方法、失敗したときの復旧、普通の PR で package.json のバージョンを変えるとマージでリリースされることも書く（D8）

## 仕様

### 外から見た振る舞い

| きっかけ | 状態 | 結果 |
|---|---|---|
| main への push | main の package.json のバージョン `X` の Release がある | リリース用 PR を作る・更新する（バージョンは下の「上げるバージョン」） |
| main への push | `X` の Release が無い（リリース用 PR のマージ直後など） | タグ `vX` が無ければその push の commit に作り、テスト・ビルドして Release `vX` を作る。リリース用 PR は作らない |
| `v*.*.*` タグの push（手で） | — | 今と同じ（タグと package.json の一致を確かめてリリース） |
| 上の 2 つが同じタグで重なる | — | 同じタグのリリースは順に 1 つずつ動き、後から動いた方は Release が既にあれば何もせずに終わる |

- リリース用 PR のブランチ名・タイトル・本文・コミットメッセージは impl.md で決める（タイトルとコミットのサマリは、今までの `bump version to <version>` に合わせる）
- 次の main への push で Release が作られた後は、その次の push から再びリリース用 PR を作る

### 上げるバージョン

- 基本は main の package.json のバージョンの patch を 1 つ上げたもの
- リリース用 PR のブランチのバージョンが、それより大きければ、そのバージョンを保つ（R3）

### ユーザーが行う設定

- Settings → Actions → General → Workflow permissions の「Allow GitHub Actions to create and approve pull requests」を有効にする（D5）

## 決定事項

| ID | 決定日 | 内容 | 理由 |
|---|---|---|---|
| D1 | 2026-12-21 | 運用ルートで進める | アプリのコード・振る舞いに触れず、ワークフローは手元の受け入れテストにしにくいため |
| D2 | 2026-12-21 | 上げるバージョンは常に patch。minor / major はリリース用 PR の上で手で直す | コミットメッセージが Conventional Commits ではなく、release-please などの自動判定が効かないため |
| D3 | 2026-12-21 | リリース用 PR のマージ後、タグの作成から Release の作成までを自動で行う | 手作業をなくすため |
| D4 | 2026-12-21 | リリース用 PR が開いていれば新しく作らず、その PR を更新する（常に 1 本） | PR が並ぶと、どれをマージすべきか分からなくなるため |
| D5 | 2026-12-21 | PR の作成には `GITHUB_TOKEN` を使い、リポジトリ設定で Actions に PR の作成を許可する（設定はユーザーが行う） | secret の管理を増やさないため |
| D6 | 2026-12-21 | リリース用 PR の上で手で上げたバージョンは、main へ別のマージが入っても保つ | 手で直した minor / major が次のマージで patch に戻るのを防ぐため |
| D7 | 2026-12-21 | 手でタグを push する手順は復旧用として残し、自動の流れと重なっても衝突しないようにする（同じタグのリリースは順に動かし、Release が既にあれば何もしない） | 手の手順を残しつつ、2 重の Release 作成を防ぐため |
| D8 | 2026-12-21 | リリースの仕組みは ADR にせず、`CONTRIBUTING.md` に流れと注意（普通の PR で package.json のバージョンを変えない、など）を書く | 今の ADR はアプリの仕様だけを扱っているため |

## 未決事項

なし
