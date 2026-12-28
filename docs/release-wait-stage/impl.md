# リリース待ちのステージを足し、「Ready（担当者あり）」を無くす — 実装方針と現在地

design.md: `docs/release-wait-stage/design.md`

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| 1. ステージの一覧・計算・カードの文言（`src/shared/`） | 完了 | |
| 2. DB の版 3 への移行（`src/main/db.ts`） | 完了 | |
| 3. カードの表示と CLI のヘルプ（`src/renderer/src/TaskSection.tsx`・`src/cli/args.ts`） | 完了 | 開発用ボードのコピーで、列・自動の移動・ドラッグ・編集ビュー・文言・開き直しを画面で確認した（2026-12-28） |
| 4. README・同梱スキルの説明 | 完了 | design.md と突き合わせて確認した |
| 5. 単体テストの更新と追加 | 完了 | |
| 6. ADR | 完了 | ADR-0005・ADR-0006・ADR-0009・ADR-0033 を ADR-0065・ADR-0066・ADR-0067・ADR-0068 に置き換えた。D8 は ADR-0008、D9 は ADR-0034 の影響・制約に書いた |
| 7. 後続の Issue の起票（D6） | 未着手 | PR を作る前に、ユーザーの承認を得てから |

## 構成

| ファイル | 変更 |
|---|---|
| `src/shared/types.ts` | `Stage`・`STAGES`・`STAGE_LABEL` から `assigned` を消し、最後に `releaseWait` を足す。`ImportMode` の `assigned` は別のものなので変えない |
| `src/shared/stage.ts` | `decideStage` から担当者の判定と引数 `assigneeCount` を消す |
| `src/shared/task.ts` | `computeTaskStage` の最後で、紐づけた PR が merged なら `releaseWait` を返す。`completionNotice` を足す。`TaskStageInput` の形は変えない（使わなくなる `assignees` も残す） |
| `src/main/db.ts` | 版 3 の移行の段を足す |
| `src/renderer/src/TaskSection.tsx` | 完了の文言を `completionNotice(card.stage, task.completable)` の戻り値で出す |
| `src/cli/args.ts` | `task` のヘルプのステージの一覧を直す |
| `README.md` | 「ボードのステージ」の優先順位と表、完了の説明、CLI の `task stage` の書式 |
| `resources/skills/naniyaru/SKILL.md` | ステージの一覧と、`releaseWait` の意味 |
| `CONTRIBUTING.md` | 動作確認の手順に「リリース待ち」と、普段使いの DB を移行しないための注意を足す（D9・D10） |
| `src/shared/*.test.ts`・`src/main/db.test.ts` | `assigned` を期待している単体テストを直し、新しい振る舞いのテストを足す。`db.test.ts` は最新の版の期待値（`LATEST_VERSION` など）も 3 にする。`createV1Database` の `assigned` は版 1 のスキーマの再現なので残す |

ボードの列・編集ビューの選択肢・ドラッグ&ドロップ・CLI の値の検証は `STAGES` から作られているので、個別の変更は要らない。列の数は 5 つのままなので、CSS の列の定義（`.board`）も変えない。

## 技術的判断

- **版 1 の段は変えない:** 新しい DB も版 1 → 2 → 3 の順に作る（ADR-0039）。版 1 の段の `assigned` を書き換えると、既存の DB と新しい DB で通る道が変わる
- **移行の順:** `stages` に `releaseWait` を足す → `tasks` の `stage` と `last_computed_stage` の `assigned` を `ready` に変える → `stages` の `assigned` を消す。移行中は外部キーの検査が止まっていて、`tasks` に `assigned` が残っていても DB は止めない。そのため `tasks` の更新を先に行い、単体テストで `assigned` が残らないことを確かめる
- **`last_computed_stage` も変える:** `assigned` のタスクは、次の取得で `ready` と計算される。前回の値も `ready` にしておけば「変わった」とみなされず、手動で動かしたタスクが上書きされない（ADR-0065）
- **merged の判定は `computeTaskStage` の最後に置く:** 状態不明と「Issue が open」の判定を先に終えてから見る。`decideStage` は open の Issue のルールだけを持つので、merged の判定は入れない
- **文言は純粋関数に出す:** 画面のテストの仕組みが無いので、`completionNotice` を `src/shared/task.ts` に置いて単体テストで確かめる
- **CLI のヘルプは `STAGES` から作る:** 一覧を手で書くと、ステージを変えたときに古くなるため

## 検証方法

- `npm run typecheck`・`npm run lint`・`npm test`・`npm run build`
- 画面は、開発版を `--user-data-dir` で確認用のデータディレクトリに向けて起動して確かめる。普段使いの DB を移行しないため、`--user-data-dir` なしでは起動しない。CLI も必ず `--data-dir` を付ける

## 既知の制約・未解決の疑問

- 版 3 に移行した DB は、古い版のアプリ・CLI では開けない（ADR-0034）
- 「リリース待ち」のタスクが溜まると、個別取得の上限に届く（D8）

## レビュー指摘と対応

### レビュー第 1 回（2026-12-28、ドキュメント）

受け入れ要件の初版。15 件（うち仕様 1 件）。仕様の 1 件は D8 で決定し、残りは受け入れ要件と design.md の記述を直した。すべて対応済み。

### レビュー第 2 回（2026-12-28、ドキュメント）

受け入れ要件の修正後。4 件（うち仕様 0 件）。すべて対応済み。

### レビュー第 3 回（2026-12-28、ドキュメント）

| # | 区分 | 箇所 | 指摘 | 対応 | 状態 |
|---|---|---|---|---|---|
| 1 | 記述漏れ | 構成（テスト） | `db.test.ts` の最新の版の期待値も直す必要があり、版 1 の再現の `assigned` は直してはいけない | 構成の表に書いた | 対応済み |
| 2 | 記述漏れ | 構成（`task.ts`） | `TaskStageInput` の `assignees` が未使用として消されうる | 形を変えないと書いた | 対応済み |
| 3 | 記述漏れ | 実装状況（ADR） | 対象の ADR と D8 の扱いが無い | メモに書いた | 対応済み |

### レビュー第 4 回（2026-12-28、コード 1 回目）

| # | 区分 | 箇所 | 指摘 | 対応 | 状態 |
|---|---|---|---|---|---|
| 1 | 仕様 | `src/main/db.ts`（移行） | 起動中の古い版のアプリは、新しい版が DB を移行したことに気づかない | D9 で許容と決定。ADR-0034 と CONTRIBUTING に注意を書いた | 対応済み |
| 2 | 仕様 | ADR-0034 の理由 | 「利用者の操作では起きない」が、ステージを変える移行の後は成り立たない | D9 に合わせて、ADR-0034 の影響・制約に例外を書いた | 対応済み |
| 3 | ADR の運用 | 失敗時のロールバックと新しい DB のテスト | ADR の ID が無い | ID を足した | 対応済み |
| 4 | 保守性 | `src/main/db.test.ts`・ADR-0061 | テスト名の「版 2 へ移行する」が実際（最新の版）と違う | 改名し、ADR-0061 のテスト欄も直した | 対応済み |
| 5 | 保守性 | `src/shared/task.test.ts`（`stageMismatchMessage`） | 例の一覧が廃止した値を含む | 新しい 5 値にした | 対応済み |
| 6 | 説明 | `resources/skills/naniyaru/SKILL.md` | `releaseWait` の意味が無い | 1 行足した | 対応済み |
| 7 | 説明 | `CONTRIBUTING.md` の動作確認の手順 | 「リリース待ち」の手順が無い | D10 で決定し、手順を足した | 対応済み |

- lint 化の候補: なし

### レビュー第 5 回（2026-12-28、コード 2 回目）

| # | 区分 | 箇所 | 指摘 | 対応 | 状態 |
|---|---|---|---|---|---|
| 1 | 説明 | `CONTRIBUTING.md` の動作確認の手順 | 普段使いの DB を移行しないための注意が、先に開発版を起動させる手順より後にある | 手順の冒頭に移した | 対応済み |
| 2 | ADR の運用 | ADR-0042・ADR-0065・ADR-0068、`src/main/db.test.ts` | テストと ADR のテスト欄の対応が片側だけのものがある | 両側に書いた | 対応済み |

- lint 化の候補: なし
