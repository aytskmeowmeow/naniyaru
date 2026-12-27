# 実装方針と現在地 — main へのマージでリリース用 PR を自動で作る（#36）

## 実装状況

| 項目                                                     | 状態   | メモ                                                                                                                                                                         |
| -------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. タスク文書（design.md / impl.md）作成とレビュー       | 完了   | doc-reviewer 第 1 回の指摘 12 件を反映（うち仕様 2 件は D7・D8）                                                                                                             |
| 2. `release.yml` を `workflow_call` でも呼べるようにする | 完了   |                                                                                                                                                                              |
| 3. `release-pr.yml` の新設                               | 完了   |                                                                                                                                                                              |
| 4. `CONTRIBUTING.md` の「リリースの手順」の書き換え      | 完了   |                                                                                                                                                                              |
| 5. 検証（actionlint・lint・テスト）                      | 完了   | actionlint OK、lint OK、test 28 ファイル 405 件 OK、変更ファイルの Prettier OK（既存の未整形 18 ファイルは対象外）                                                           |
| 6. code-reviewer によるレビュー                          | 完了   | 第 1 回: 9 件のうち 8 件を反映（うち仕様 1 件は D9）、1 件（#8）は理由を付けて対応しない。第 2 回: 7 件を反映（うち仕様 1 件は D10）。第 3 回: 5 件を反映。第 4 回: 指摘なし |
| 7. マージ後の実地確認（ユーザーに依頼）                  | 未着手 |                                                                                                                                                                              |

## 構成

- **追加**: `.github/workflows/release-pr.yml` — main への push で起動。Release の有無で「リリース」か「リリース用 PR の作成・更新」かを決める。`release/next` への手の push でも起動し、PR のタイトルと本文だけを直す（D9）
- **追加**: `.github/scripts/release-pr.sh` — リリース用 PR を探す（`find`）・タイトルと本文を合わせる（`sync <version> <create|edit-only>`）。`pr` ジョブと `retitle` ジョブの両方で使う
- **変更**: `.github/workflows/release.yml` — `workflow_call`（入力 `tag`）でも起動できるようにする。タグの push での起動は残す（R6）。同じタグのリリースを順に動かし、Release が既にあれば何もしない（D7）
- **変更**: `CONTRIBUTING.md` の「リリースの手順」に次を書く（R7・D8）
  - 要るリポジトリ設定（Actions に PR の作成を許可する）と、`release/next` にブランチ保護を付けないこと（force push するため）
  - 自動の流れ（main へのマージ → リリース用 PR の作成・更新 → マージでタグと Release）
  - minor / major に上げる方法（`release/next` の上で `npm version minor --no-git-tag-version` を実行し、package.json と package-lock.json をコミットして push する）と、バージョン以外の手のコミットは次の更新で消えること
  - 普通の PR で package.json のバージョンを変えないこと（マージでリリースされる）
  - 失敗したときの復旧（下の「既知の制約」の 2 件）と、復旧用に手でタグを push する手順

### `release.yml` の変更

- `on` に `workflow_call`（入力 `tag`: string・必須）を足す
- ジョブの `env` に `TAG: ${{ inputs.tag || github.ref_name }}` を置き、シェルの中の `GITHUB_REF_NAME` をすべて `TAG` に置き換える（一致の確認・エラーメッセージ・`gh release create`）。checkout の `ref` も同じ値にする
- ジョブに `concurrency: { group: release-<TAG>, cancel-in-progress: false }` を付ける（同じタグのリリースを順に動かす）
- 最初の step で `gh release view "$TAG" --json isDraft` を見る
  - 公開済みの Release がある → 以降の step を飛ばして成功で終わる
  - 下書きがある → 「下書きを消してやり直す」旨のエラーで失敗する
  - 無い（release not found）→ 続ける。それ以外のエラーは失敗させる

### `release-pr.yml` のジョブ

1. `decide`（`contents: read`）
   - main の package.json のバージョン `X` を読む
   - `gh release view vX` で Release の有無を調べる。「release not found」なら `release=true`、成功なら `release=false`、それ以外のエラー（ネットワークなど）はジョブを失敗させる（誤ってリリースしないため）
2. `tag`（`release == 'true'` のとき。`contents: write`）
   - リモートにタグ `vX` が無ければ、`GITHUB_SHA` に注釈付きタグを作って push する。あればそのまま使う（前回の Release 作成が途中で失敗した場合のやり直し）
3. `release`（`tag` の後。`uses: ./.github/workflows/release.yml`、`with: tag: vX`、`contents: write`）
4. `pr`（`release == 'false'` のとき。`contents: write`・`pull-requests: write`）
   - 開いているリリース用 PR（head `release/next`、base `main`、同じリポジトリのもの。fork の同じ名前のブランチの PR は除く）を `gh pr list` で探す
   - 上げるバージョン: main の `X` の patch を 1 上げた `P`。開いている PR があり、そのブランチの package.json のバージョン `B` が `P` より大きければ `B`（比較は `sort -V`）
   - 最初に main の先頭を取り、この run の commit（`GITHUB_SHA`）と違えば何もせずに終わる（古い run の再実行で、古い main から作り直して新しい変更を PR から落とさないため。最新の main の run に任せる）
   - `release/next` をこの run の commit（`GITHUB_SHA`。上の確認により main の先頭と同じ）から作り直し、`npm version <version> --no-git-tag-version` で package.json / package-lock.json を上げてコミットし、force push する。開いている PR があるときは、読んだ時点の `release/next` のコミットを期待値にした `--force-with-lease` にする（読んだ後の人の push を消さない。拒まれたら失敗し、再実行で読み直す）
   - PR のタイトルは `bump version to <version>`
   - 本文は GitHub の `releases/generate-notes` API（`tag_name=v<version>`、`target_commitish=main`）の出力に、「マージすると v<version> のタグと Release が自動で作られる」旨の前置きを付けたもの
   - PR が無ければ `gh pr create`、あれば `gh pr edit` でタイトルと本文を更新する
5. `retitle`（`release/next` への push のとき。ブランチの削除の push では動かさない。`contents: write`（generate-notes の API に要る）・`pull-requests: write`）
   - ブランチの package.json のバージョンで、開いているリリース用 PR のタイトルと本文を直す。PR が無ければ何もしない。ブランチの中身は変えない
   - ブランチのバージョンが main のバージョン以下なら、直さずに失敗させる（D10。比較は `sort -V`）
   - `decide`〜`pr` は `github.ref_name == 'main'` のときだけ動く

- ワークフロー全体に `concurrency: { group: release-pr-<ブランチ名>, cancel-in-progress: false }` を付ける。実行中の run があれば、その後に最新の 1 件だけを処理する（GitHub の仕様で、待機中の run は新しい run が来るとキャンセルされる）。ブランチごとに分けるのは、`release/next` への push で main の待機中の run（リリースの run かもしれない）がキャンセルされないようにするため
- バージョンは `X.Y.Z` の形だけを扱う（prerelease は扱わない）

## 技術的判断

1. **判定は「Release があるか」で行う**: リリース用 PR のマージ直後は package.json のバージョンの Release がまだ無い。タグの有無ではなく Release の有無で判定すると、タグ作成後に Release の作成が失敗した場合も、次の push でやり直せる。差分（package.json が変わったか）で判定する方法は、やり直しが効かないので採らない。判定は main の今の状態だけで決まるので、間の run がキャンセルされても、最新の run が正しい方（リリース / リリース用 PR）を選ぶ
2. **タグは `GITHUB_SHA` に付ける**（タグの有無は `git ls-remote --exit-code` の終了コード 2 だけを「無い」とし、それ以外の失敗は止める）: 間の run がキャンセルされて後の run がリリースを処理すると、タグはリリース用 PR のマージの commit ではなく、その後の commit に付く。package.json のバージョンは同じで、含まれる変更が増えるだけなので許容する
3. **`release.yml` を `workflow_call` で呼ぶ**: `GITHUB_TOKEN` で push したタグでは `release.yml` が起動しないため。`workflow_call` で呼ばれると `GITHUB_REF_NAME` は `main` になるので、タグ名は入力から受け取る
4. **2 重のリリースは `release.yml` の側で防ぐ（D7）**: 手でタグを push した `release.yml` と、自動の流れから呼ばれた `release.yml` は、どちらも同じ `release-<TAG>` のグループに入って順に動く。後に動いた方は Release を見つけて何もしない。`release-pr.yml` の `concurrency` とは別のグループなので、ジョブ単位で付ける
5. **ブランチは毎回作り直す**: main を取り込むたびのコンフリクト（package.json / package-lock.json）を避けるため。保つのはバージョンだけ（R3）
6. **手で上げたバージョンは、開いている PR があるときだけ見る**: マージ後に残った古い `release/next` のバージョン（= 今の main のバージョン）を拾わないため。その場合も `P` の方が大きいので結果は同じだが、意図をはっきりさせる
7. **本文は `generate-notes` を使う**: 過去のタグは squash マージ前のコミットを指していて main の履歴に無く、`git log v<前>..main` が使えない。Release の本文（`--generate-notes`）とほぼ同じ一覧になる（範囲の終わりはそれぞれの時点の main）。実地確認で 1 回比べる
8. **git の作者は `github-actions[bot]`**: `tag` ジョブ（注釈付きタグ）と `pr` ジョブ（コミット）の両方で `user.name` / `user.email` を設定する。コミットメッセージは commit-workflow の形で、`bump version to <version>` + 空行 + 「リリース用 PR のために package.json と package-lock.json のバージョンを <version> に上げる。」
9. **package.json のバージョンを変えた普通の PR をマージした場合も、リリースになる**: 判定が Release の有無だけなので。`CONTRIBUTING.md` に「普通の PR でバージョンを変えない」と書く（D8）
10. **`release/next` への push でも同じワークフローを起動する（D9）**: `GITHUB_TOKEN` での push ではワークフローが起動しないので、`pr` ジョブの force push で `retitle` が動いて繰り返すことはない。動くのは人の push のときだけ
11. **`release.yml` の「Release があるか」の確認は、リリースと同じジョブの中に置く**: code-reviewer 第 1 回 #8 は確認を別のジョブに分けることを提案した。しかし、確認は concurrency のグループで待った後に行わないと、重なった 2 つの run がどちらも「無い」と判断して、後の方が `gh release create` で失敗する。そのため同じジョブに置き、各 step に `if` を付ける形を保つ
12. **「release not found」の文言で Release が無いことを見分ける**: gh の文言が変わった場合は「それ以外のエラー」として止まる（誤ってリリースする側には倒れない）。`gh api` で 404 を見る方法は、下書きの判定が別に要るので採らない

## 検証方法

1. `actionlint` で 2 つのワークフローを検査する（shellcheck も actionlint から走る）。`.github/scripts/release-pr.sh` は `shellcheck` と `bash -n` で検査する
2. `npm --prefix /Users/konoreiji/naniyaru-release-pr run lint` / `run format:check` / `test`（テスト基盤があるため毎回実行）
3. 実地確認（ユーザーに確認を依頼。マージ後でないと動かない）:
   1. リポジトリ設定で Actions に PR の作成を許可する
   2. この PR を main にマージすると、`bump version to 0.1.6` のリリース用 PR が作られる（R1・R2）
   3. リリース用 PR が開いている間に別の PR をマージすると、新しい PR はできず、同じ PR の本文が更新される（R1・D4）
   4. リリース用 PR の上で minor に上げて push すると、PR のタイトルと本文が minor のバージョンに直る（D9）。その後に別の PR をマージしても、minor のまま更新される（R3・D6）。確かめた後、patch に戻すかはユーザーが決める
   - main 以下のバージョンを `release/next` に push すると、`retitle` が失敗してタイトルが変わらない（D10。確かめるなら 4 の後に行い、上げ直しておく）
   - （機会があれば）リリース用 PR が開いている間に `.github/workflows/` を変える PR をマージしても、`release/next` の force push が拒まれない
   5. リリース用 PR をマージすると、タグと Release（zip とチェックサム付き）が作られ、新しいリリース用 PR は作られない（R4）。Release の本文を PR の本文と比べる
   6. 手でのタグの push（R6・D7）は、実地では確かめない（リリースが 1 つ余計に要るため）。actionlint と、同じ `concurrency` のグループ・Release の有無の確認を目で確かめるところまでにする

## 既知の制約・未解決の疑問

- `GITHUB_TOKEN` で作った PR では、他のワークフロー（今は無い PR 向け CI など）が起動しない。PR 向け CI を足すときに見直す
- Release の作成がテストの失敗などで落ちた場合、タグ `vX` は古いコミットに残る。直したコミットを main に入れても、そのタグでやり直すため直らない。そのときはタグを消すか、バージョンを上げ直す（`CONTRIBUTING.md` に書く）
- `gh release create` がアセットのアップロードの途中で落ちると、下書きの Release が残る。`release.yml` は下書きを見つけたら失敗するので、下書きを手で消してやり直す（`CONTRIBUTING.md` に書く）
- `GITHUB_TOKEN` には `workflows` 権限が無い。ワークフローを変える PR が入った後に `release/next` の force push が拒まれるかは確かめられていない（新しく push するのはバージョンを上げる 1 コミットだけなので、通る見込みが高い）。拒まれたら、PR を閉じて `release/next` を消せば次の push で作り直される（`CONTRIBUTING.md` に書く）
- main の run と `release/next` の run は別の concurrency のグループで動く。人が `release/next` に push したのが、main の run が `release/next` を読んだ後なら、`--force-with-lease` で作り直しが拒まれて main の run が失敗する（再実行すれば読み直す。`CONTRIBUTING.md` に書く）。人の push が読む前なら、main の run は手で上げたバージョンを（patch より大きければ）保つ。ただし、`pr` の push が通ってから PR を更新するまでの数秒の間に人が push すると、`retitle` の後に `pr` が自分のバージョンでタイトルを上書きし、ブランチとタイトルが食い違うことがまれにある。人がもう一度 push すれば `retitle` が直す

## レビュー指摘と対応

### レビュー第 1 回（2026-12-21、ドキュメント）

| #   | 区分             | 該当箇所                                          | 内容                                                       | 対応                                                                                                         | 状態     |
| --- | ---------------- | ------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------- |
| 1   | 仕様乖離（仕様） | design.md R6 / impl.md `decide`・`tag`・`release` | 手でのタグの push と自動の流れが同じタグで重なると衝突する | ユーザーの決定（D7）: 同じタグのリリースを順に動かし、Release があれば何もしない。`release.yml` の変更に反映 | 対応済み |
| 2   | 技術的な穴       | impl.md `concurrency`                             | 待機中の run はキャンセルされるので「順に処理する」は誤り  | 記述を直し、技術的判断 1・2 に影響を書いた                                                                   | 対応済み |
| 3   | 仕様乖離         | design.md 仕様の表                                | 「main の先頭」と `GITHUB_SHA` が一致しない                | design.md を「その push の commit」に直した（表記の修正）                                                    | 対応済み |
| 4   | 記述漏れ         | impl.md 技術的判断（旧 2）                        | `GITHUB_REF_NAME` をすべて置き換えることが明示されていない | 「`release.yml` の変更」に書いた                                                                             | 対応済み |
| 5   | 技術的な穴       | impl.md `tag`                                     | 注釈付きタグに git の作者の設定が要る                      | 技術的判断 8 を両ジョブに広げた                                                                              | 対応済み |
| 6   | 技術的な穴       | impl.md `decide`・既知の制約                      | 下書きの Release が残る場合を扱っていない                  | `release.yml` で下書きを見つけたら失敗させ、復旧を既知の制約と CONTRIBUTING.md に書く                        | 対応済み |
| 7   | 網羅漏れ         | impl.md 検証方法 3                                | PR の更新・手で上げた版の保持・R6 の確認が無い             | 実地確認に足した。R6 は確かめない理由を書いた                                                                | 対応済み |
| 8   | 記述漏れ         | impl.md 構成 CONTRIBUTING.md                      | 書く項目が明示されていない                                 | 構成に列挙した                                                                                               | 対応済み |
| 9   | 記述漏れ         | impl.md `pr`                                      | PR のタイトルとコミットの本文が決まっていない              | `pr` と技術的判断 8 に書いた                                                                                 | 対応済み |
| 10  | 記述漏れ         | impl.md `pr`                                      | `release/next` にブランチ保護があると force push できない  | CONTRIBUTING.md に書く項目に足した                                                                           | 対応済み |
| 11  | 記述過剰         | impl.md 技術的判断（旧 5）                        | Release の本文と「同じ」とは言い切れない                   | 「ほぼ同じ」に弱め、実地確認で比べる                                                                         | 対応済み |
| 12  | 仕様（ADR）      | design.md 前提                                    | リリースの仕組みを ADR にするか                            | ユーザーの決定（D8）: ADR にせず CONTRIBUTING.md に書く                                                      | 対応済み |

### レビュー第 1 回（2026-12-21、コード）

| #   | 区分             | 該当箇所                                                                   | 内容                                                         | 対応                                                                                              | 状態       |
| --- | ---------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------- |
| 1   | 仕様             | `release-pr.yml` の起動条件、CONTRIBUTING.md「minor / major に上げるとき」 | 手で `release/next` を上げても PR のタイトル・本文が古いまま | ユーザーの決定（D9）: `release/next` への push でも起動し、`retitle` ジョブでタイトルと本文を直す | 対応済み   |
| 2   | バグ（手順）     | CONTRIBUTING.md の `git switch release/next`                               | 手元の古いブランチに切り替わる                               | `git switch -C release/next origin/release/next` にした                                           | 対応済み   |
| 3   | GitHub の仕様    | `release-pr.yml` の force push                                             | `workflows` 権限が無く拒まれる可能性                         | 既知の制約・実地確認・CONTRIBUTING.md の復旧に足した                                              | 対応済み   |
| 4   | バグ             | PR の検索（`--head` の絞り込み）                                           | fork の同じ名前のブランチの PR を拾う                        | `isCrossRepository` が false の PR だけを使う（`release-pr.sh find`）                             | 対応済み   |
| 5   | バグ             | `release not found` の判定                                                 | CLI のエラーの文言に頼っている                               | コメントと技術的判断 12 に残した（止まる側に倒れるので今のまま）                                  | 対応済み   |
| 6   | 文書             | CONTRIBUTING.md の手順                                                     | リリース直後は PR ができないことが書かれていない             | 手順 4 に足した                                                                                   | 対応済み   |
| 7   | エッジケース     | patch の計算・`sort -V`                                                    | prerelease を扱えない                                        | `X.Y.Z` だけを扱うとコメントと impl.md に書いた                                                   | 対応済み   |
| 8   | 保守性           | `release.yml` の `if` の繰り返し                                           | job を分けると付け忘れが無くなる                             | 分けない。確認は concurrency で待った後に要るため（技術的判断 11）                                | 対応しない |
| 9   | impl.md との整合 | impl.md の既知の制約・検証方法                                             | #1・#3 の挙動と確認が無い                                    | 検証方法 3-4・既知の制約に足した                                                                  | 対応済み   |

### レビュー第 2 回（2026-12-21、コード）

| #   | 区分             | 該当箇所                                                   | 内容                                                         | 対応                                                                                   | 状態     |
| --- | ---------------- | ---------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | -------- |
| 1   | バグ             | `release-pr.yml` の force push                             | 読んだ後の人の push を黙って消す                             | 開いている PR があるときは `--force-with-lease`（読んだ時点のコミットが期待値）にした  | 対応済み |
| 2   | impl.md との整合 | impl.md 既知の制約                                         | `retitle` と `pr` が重なるとタイトルとブランチが食い違いうる | #1 で `pr` が失敗する形になったので、既知の制約を書き直した                            | 対応済み |
| 3   | バグ             | `tag` ジョブのタグの確認                                   | ネットワークの失敗も「タグが無い」と扱う                     | 終了コード 2 だけを「無い」とし、それ以外は止める                                      | 対応済み |
| 4   | 文書             | CONTRIBUTING.md「手でタグを push してリリースする」        | 比べるのはタグのコミットの package.json                      | 「タグを付けるコミットの package.json」に直し、`<commit>` は普通は main の先頭と書いた | 対応済み |
| 5   | 文書             | CONTRIBUTING.md「テストやビルドで Release の作成が落ちた」 | 復旧までの挙動と再実行が書かれていない                       | 2 点を足した。#1 の失敗の復旧も足した                                                  | 対応済み |
| 6   | impl.md との整合 | impl.md 実装状況                                           | 「9 件を反映」が #8 の扱いと食い違う                         | 書き直した                                                                             | 対応済み |
| 7   | 仕様             | `retitle`                                                  | main 以下のバージョンでもタイトルにする                      | ユーザーの決定（D10）: 直さずに失敗させる                                              | 対応済み |

### レビュー第 3 回（2026-12-21、コード）

| #   | 区分             | 該当箇所                                    | 内容                                                     | 対応                                                                                | 状態     |
| --- | ---------------- | ------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------- |
| 1   | バグ             | `retitle` の PR の検索                      | `[ -z "$(...)" ]` で検索の失敗が捨てられ、成功扱いになる | 代入してから判定する形にした                                                        | 対応済み |
| 2   | バグ / 文書      | `pr` ジョブ、CONTRIBUTING.md の再実行の手順 | 古い run を再実行すると古い main から作り直す            | main の先頭が `GITHUB_SHA` と違えば何もしないようにした。CONTRIBUTING.md にも書いた | 対応済み |
| 3   | impl.md との整合 | impl.md `pr`                                | 「main の先頭から」と実物（`GITHUB_SHA`）がずれる        | #2 の確認と合わせて書き直した                                                       | 対応済み |
| 4   | impl.md との整合 | impl.md 既知の制約                          | 「どちらの場合もタイトルはブランチと同じ」は言い過ぎ     | まれに食い違うことと直し方を書いた                                                  | 対応済み |
| 5   | エッジケース     | `retitle` の起動条件                        | ブランチの削除で起動して checkout が失敗しうる           | `!github.event.deleted` を足した                                                    | 対応済み |

### レビュー第 4 回（2026-12-21、コード）

指摘なし。

- lint 化の候補: なし（第 1〜4 回とも、差分は YAML・bash・Markdown だけで候補なし）
