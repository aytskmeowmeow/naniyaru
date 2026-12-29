# 「待機」を無くしてバックログを足し、GitHub の blocked by に頼るのをやめる — 実装方針と現在地

design.md: `docs/backlog-and-block/design.md`

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| 1. ステージの一覧・計算・上書き・矛盾（`src/shared/`） | 完了 | |
| 2. ブロッカーの取得の撤去（`src/main/fetcher.ts`・`ghParse.ts`・`issueImporter.ts`、`src/shared/parse.ts`） | 完了 | |
| 3. DB の版 4 への移行と、新しいタスクの初期ステージ（`src/main/db.ts`・`issueImporter.ts`、`src/cli/run.ts`） | 完了 | |
| 4. 画面とメニューバーの撤去（`src/renderer/`・`src/main/index.ts`・`src/shared/project.ts`） | 完了 | |
| 5. README・CONTRIBUTING・同梱スキルの説明 | 完了 | |
| 6. 単体テストの更新と追加 | 完了 | |
| 7. ADR | 完了 | ADR-0069・ADR-0070・ADR-0071・ADR-0072・ADR-0073 を足し、ADR-0030・ADR-0046・ADR-0065・ADR-0066 を archive に移した。ADR-0007・ADR-0008・ADR-0023・ADR-0043・ADR-0045・ADR-0064 の一部と、ほかの ADR の参照を直した |
| 8. #7・#8・#13 への申し送り | 未着手 | PR を作る前に、文面のユーザー承認を得て Issue に書く |

## 構成

### `src/shared/`

| ファイル | 変更 |
|---|---|
| `types.ts` | `Stage`・`STAGES`・`STAGE_LABEL` を design.md の 5 つ・順・表示名にする。`DepRef`・`DepSource`・`BlockerPlace`・`BlockerView` と、`IssueData`・`ComputedIssue`・`Card` のブロッカーの項目（`blockedBy`・`blocking`・`openBlockers`・`inCycle`・`depSource`）を消す |
| `stage.ts` | `decideStage` から `openBlockerCount` を消す（優先順位は マージ待ち > 作業中 > 着手前）。`findCycleNodes` と、`computeIssues` の中のブロッカー・待たせているタスク・循環の計算を消す |
| `task.ts` | `computeTaskStage` の `issueCard` を `Pick<ComputedIssue, 'labels' \| 'assignees' \| 'prs'>` にする。`reconcileStage` と `isConflict` にバックログの例外を足す（下の「技術的判断」）。`buildBoard` からブロッカーの項目と、現在位置の付け替え（`relocate`・`taskStageByIssue`）を消す |
| `project.ts` | `markOffBoardBlockers`・`countOffBoardBlockerCards`・`buildProjectErrors` を消す。`shouldShowProjectsTrayAlert` は `fetchFailed` と全体のエラー件数だけを見る |
| `parse.ts` | `parseBlockedByLines` と、それだけが使う正規表現・補助を消す |
| `taskOps.ts` | コメントの「着手可能」を「着手前」に合わせるだけ。関数は変えない |

### `src/main/`・`src/cli/`

| ファイル | 変更 |
|---|---|
| `main/fetcher.ts` | `DEPS_QUERY`・`fetchDeps`・`resolveUnknownStates`・`EXTERNAL_LOOKUP_LIMIT`・本文での代用とその警告を消す。Issue が 100 件を超えたときの注意は、一覧の件数（`rawIssues.length >= ISSUE_LIMIT`）だけで判定する。紐づけた Issue / PR の個別取得（`lookupLinked`）は変えない |
| `main/ghParse.ts` | `IssueDeps`・`DepsResult`・`parseDepsQuery`・`depNode`・`depNodes` を消す。`parseOpenIssuesPage` から引数 `depSource` とブロッカーの項目を消す |
| `main/issueImporter.ts` | クエリから `blockedBy`・`blocking` を消す。依存関係なしで取り直すフォールバック（`fetchOpenIssuesWithFallback`・`canFallbackToBody`・引数 `withDeps`）と、`normalizeDepRef`・`resolveBodyBlockers` を消す。初期ステージを design.md の「新しいタスク」のとおりにする |
| `main/db.ts` | 版 4 の移行の段（`migrateV4`）を足す。`TaskStore.create` の初期ステージを `backlog` にする |
| `main/index.ts` | `markOffBoardBlockers`・`buildProjectErrors` をやめ、`buildBoard` と `buildBoardErrors` を直接使う。`shouldShowProjectsTrayAlert` に渡す値から `cards` を消す。ツールチップ・通知の文言は変えない（D11） |
| `cli/run.ts` | `task create` で `--stage` が無いときの既定を `backlog` にする |

変えるファイルの中の、列名の意味の「着手可能」・ブロッカー・本文での代用を説明するコメントも、新しい仕様に合わせる（例: `db.ts` の `create`、`stage.ts` の `newlyReady`、`fetcher.ts` の `fetchFailed`）。

`cli/args.ts` のヘルプ、`cli/run.ts` の不正なステージのエラーの一覧、ボードの列、編集ビューの選択肢、ドラッグ&ドロップは `STAGES` から作られているので、個別の変更は要らない。列の数は 5 つのままなので、CSS の列の定義（`.board`）も変えない。

### `src/renderer/src/`

| ファイル | 変更 |
|---|---|
| `CardView.tsx` | ブロッカーの一覧・待たせているタスクの一覧・循環とボード外の警告・本文から取得した旨の注記・`placeLabel`・`onJump` を消す |
| `App.tsx` | `onJump` と、その文言のトーストを消す。`jumpTo` は通知からのジャンプで使うので残す |
| `styles.css` | 使わなくなる `.deps`・`.deps ul`・`.deps li`・`.dep-link`・`.dep-link:hover`・`.dep-inline` を消す。`.deps-title`（ゴールの見出し）と `.dep-title`（紐づけた Issue のタイトル・関連リンク）は残す |

### 文書

| ファイル | 変更 |
|---|---|
| `README.md` | 「メニューバーとショートカット」の「着手 N」「着手 !」、「タスクと編集」のカードに載る情報、「ボードのステージ」の優先順位・表・箇条書き、CLI の `task stage` の値。新しいタスクは「バックログ」で作られることと、バックログは「着手前」と計算されても動かないことを足す |
| `CONTRIBUTING.md` | 動作確認の手順（手順 1 の「循環依存・ブロッカー closed」と手順 3 の「ブロッカー」を直す。手順 4・5 の依存関係と循環を消し、バックログの手順と、通知を確かめる手順（「マージ待ち」のタスクの PR を close して「着手前」に戻す）を足す。番号と、手順の中の番号の参照も直す）、設計メモのファイルの説明とステージ計算の説明 |
| `resources/skills/naniyaru/SKILL.md` | ステージの一覧。`backlog`（何を作るかが決まっていない。`--stage` を省くとここに作られる）と `ready`（着手前）の意味、バックログは「着手前」と計算されても動かず警告も出ないこと。「GitHub 操作（`gh`）」の説明は、GitHub の側の役割なので変えない |

### 単体テスト

| ファイル | 変更 |
|---|---|
| `src/shared/{stage,task,project,parse,taskOps}.test.ts`、`src/main/{fetcher,ghParse,issueImporter,db}.test.ts`、`src/cli/{args,run}.test.ts`、`src/renderer/src/dragStage.test.ts` | `waiting` とブロッカーの項目を使っている箇所を直す。消す関数のテストは消す。`buildProjectErrors` のテストのうち `buildBoardErrors` の振る舞いを見ているものは、同じことを見るテストが `taskOps.test.ts` に無ければ移す |
| `db.test.ts`・`issueImporter.test.ts`・`run.test.ts` | 新しいタスクの初期ステージが `ready` という期待値を直す（`run.test.ts` は、`--stage` なしの作成で通知の抑止を送る期待も含む） |
| `issueImporter.test.ts` | 取り直しの期待値を直す（取得は 1 回で終わり、原因のメッセージをエラーに残す） |
| `db.test.ts` | `LATEST_VERSION` を 4 にする。版 1・版 2・版 3 の DB を再現する箇所の `waiting`・`assigned` は、その版のスキーマの再現なので残す |

足すテスト:

- `decideStage`・`computeTaskStage`: design.md の「計算ステージ」の表の各行
- `reconcileStage`・`isConflict`: バックログと計算ステージの組み合わせ（`ready` のときだけ動かず矛盾にもしない。ほかの 3 つは動く・矛盾になる。`unknown`・計算ステージなしは今と同じ）
- `migrateV4`: `stage`・`last_computed_stage` のどちらか一方だけが `waiting` のタスク、完了済みのタスク、`archived_tasks` が変わらないこと、`tasks` に `waiting` が残らないこと、失敗したときに版 3 のまま残ること
- 初期ステージ: `TaskStore.create`、CLI の `--stage` の有無、インポートの計算ステージごと
- `fetchAll`・インポート: `gh` に依存関係を問い合わせないこと

## 技術的判断

- **バックログの例外は `reconcileStage` と `isConflict` に置く:** 保存済みが `backlog` で、計算が前回と違う値から `ready` に変わったとき、`reconcileStage` は `stage` を `backlog` のまま、`lastComputedStage` を `ready` にして `changed: true` を返す（前回の値を保存しないと、次の判定がずれる）。前回も `ready` なら、今と同じく `changed: false`（取得のたびに DB へ書かない）。`isConflict` は、保存済みが `backlog` で計算が `ready` なら偽を返す。呼び出し側（`index.ts`）は変えない
- **`decideStage` は `ready` を返すまま:** 計算ステージに「バックログ」は無い。新しいタスクをどの列に入れるかは、作る側（`db.ts`・`run.ts`・`issueImporter.ts`）で決める
- **インポートの初期ステージは純粋関数に出す:** 計算ステージを受け取って `backlog` か計算ステージの列を返す関数を `src/shared/task.ts` に置き、単体テストで確かめる。PR 一覧を取得できなかったリポジトリは、今と同じく計算せずに `backlog`・前回の計算ステージなしで作る
- **版 1〜3 の段は変えない:** 新しい DB も版 1 → 2 → 3 → 4 の順に作る（ADR-0039）
- **移行の順:** `stages` に `backlog` を足す → `tasks` の `stage` と `last_computed_stage` の `waiting` を `ready` に変える → `stages` の `waiting` を消す。移行中は外部キーの検査が止まっているので、`tasks` の更新を先に行う（版 3 の段と同じ）
- **`last_computed_stage` も変える:** 前回の値が `ready` になるので、計算が「着手前」のタスクは「変わった」とみなされず、手で動かした列が上書きされない（ADR-0069）
- **通知の抑止の呼び出しは変えない:** `tasksCreate` とインポートの後の `suppressReadyNotice` は、作った直後のタスクが「着手前」に無いので効果が無くなるが、害も無い（前回の集合は、次に成功した取得で作り直される）。`create` は CLI の `--stage ready` での作成でも使うので関数ごと残し、インポートの分（`linkSuppressKeys` に足す処理も含む）も挙動が変わらないので残す。事実と違うコメント（「着手可能」で作られる）だけ直す
- **`Card.aliasKeys` は残す:** `onJump` を消すと使う側は無くなる（通知からのジャンプはタスクの key を使う）が、design.md の契約で無くす項目に入っていないので、このタスクでは残す
- **インポートの取り直しは無くす:** 今の取り直しは、依存関係の項目を含むクエリが失敗したときに、その項目を外して試すためのもの。項目が無くなると同じクエリの繰り返しになる。取得に失敗したら、今の「取り直しも失敗したとき」と同じエラーにする。一時的なエラーを 2 回目で救えることは無くなる

## 検証方法

- `npm run typecheck`・`npm run lint`・`npm test`・`npm run build`
- `npm run lint` のうち `lint:adr` は、ADR を更新する（実装状況の 7）まで失敗する。今は 3 件で、ブロッカーのテストを消すと、それを名指しする ADR-0030・ADR-0046 の分も増える。どれもメインが 7 で直すので、実装では ADR に触らず、テストも残さない
- `npm run build` も中で `npm run lint` を呼ぶので、同じ理由で失敗する。それまでは `npm run typecheck`・ESLint（`node_modules/.bin/eslint`）・`node_modules/.bin/electron-vite build`・`npm run build:cli` を個別に実行して確かめる
- 画面は、開発版を `--user-data-dir` で確認用のデータディレクトリに向けて起動して確かめる。普段使いの DB を移行しないため、`--user-data-dir` なしでは起動しない。CLI も必ず `--data-dir` を付ける

### 検証の結果（2026-12-29）

- `npm run build`（型チェック・ESLint・`lint:adr` を含む）と `npm test`（41 ファイル・510 件）が成功した
- `npm run format:check` の警告は、このタスクの design.md・impl.md を除くと、どれも `main` で元から出ているファイル
- 画面: 確認用のデータで開発版を起動し、GitHub で open の blocked by が設定された公開 Issue を紐づけて確かめた。列と編集ビューの選択肢が新しい 5 つの順で並ぶこと、画面で作ったタスクが「バックログ」に入り「着手前」へドラッグできること、紐づけたタスクが取得の後も「バックログ」に残り、矛盾の警告もブロッカーの表示も出ないこと、「着手 N」とツールチップが「着手前」の件数と一致することを確かめた
- 通知: 「着手前」へドラッグした後に「今すぐ更新」しても、通知は出なかった（画面の撮影には通知が写らないため、ユーザーに見てもらった。「出てないかな」との回答）
- 文書: README・CONTRIBUTING・同梱スキルに、ステージとしての「待機」「着手可能」と、GitHub の blocked by を使う説明は残っていない

## 既知の制約・未解決の疑問

- 版 4 に移行した DB は、古い版のアプリ・CLI では開けない（ADR-0034）
- #7 でブロックを作るまで、待っているタスクを表す手段が無く、「着手 N」にも入る（D9）
- 0.1.7 のリリース用 PR（#49）は、このタスクが終わるまでマージしない。普段使いの DB は版 2 なので、0.1.7 で版 3・版 4 の段が続けて走る

## レビュー指摘と対応

### レビュー第 1 回（2026-12-29、ドキュメント）

受け入れ要件の初版。20 件。仕様の見直し（D8・D9）で文書を書き直したので、すべて解消した。

### レビュー第 2 回（2026-12-29、ドキュメント）

書き直した後の受け入れ要件。9 件。すべて記述を直して対応済み。

### レビュー第 3 回（2026-12-29、ドキュメント）

impl.md の初版。10 件（うち仕様 0 件）。

| # | 区分 | 箇所 | 指摘 | 対応 | 状態 |
|---|---|---|---|---|---|
| 1 | 記述漏れ | 検証方法 | `npm run build` も ADR の更新まで失敗する | 代わりの確認を書いた | 対応済み |
| 2 | 誤り | 検証方法 | `lint:adr` の失敗は 3 件より増える | 増える理由と、実装では触らないことを書いた | 対応済み |
| 3 | 誤り | 技術的判断（`aliasKeys`） | 使う側は無くなる | 残す根拠を直した | 対応済み |
| 4 | 記述漏れ | 単体テスト | 初期ステージと取り直しの期待値が漏れている | 表に足した | 対応済み |
| 5 | 誤り | 技術的判断（バックログの例外） | 前回も `ready` なら `changed: false` | 条件を足した | 対応済み |
| 6 | 誤り | 技術的判断（通知の抑止） | 根拠の一部が不正確 | 直した | 対応済み |
| 7 | 記述漏れ | 構成 | 古くなるコメントがほかにもある | 方針を 1 行足した | 対応済み |
| 8 | 誤り | 構成 | エラーの一覧は `run.ts` にある | 直した | 対応済み |
| 9 | 記述漏れ | 構成（`styles.css`） | `.dep-link:hover` が無い | 足した | 対応済み |
| 10 | 記述漏れ | 構成（`CONTRIBUTING.md`） | 通知を確かめる手順が無くなる | 代わりの手順を足すと書いた | 対応済み |

### レビュー第 4 回（2026-12-29、コード）

実装・単体テスト・文書・ADR の差分。4 件（うち仕様 0 件、重さはすべて低）。どれも文言と ID だけなので、メインが直した。

| # | 区分 | 箇所 | 指摘 | 対応 | 状態 |
|---|---|---|---|---|---|
| 1 | ADR | ADR-0068 のテスト欄 | 版 4 の移行の単体テストが載っていない | 足した | 対応済み |
| 2 | ADR | ADR-0042・ADR-0068 のテスト欄と、版 4 の移行を確かめるテスト | 移行の失敗と新しい DB のテストに、ADR との対応が無い | ID のコメントとテスト欄を足した | 対応済み |
| 3 | ADR | ADR-0069 の決定 | 「着手前」の定義が design.md の決定に無い | 定義の文を消した | 対応済み |
| 4 | 命名 | `src/shared/task.test.ts` の `isConflict` | テスト名が中身と合わない | 名前を直した | 対応済み |

- lint 化の候補: テストの直前に `// ADR-xxxx` があるのに、その active の ADR のテスト欄に該当の describe / it が無いものを `lint:adr` で検出する
