# ADR-0062. config.json の他の項目は全プロジェクト共通で、ファイルが無ければ既定値（ポーリング 900 秒）で動き、不正ならエラーにする

- 状態: 有効
- 決定日: 2026-12-21
- 出典: docs/projects「config.json の扱い（U1 / U2）」（U1・U2・U22）、docs/default-poll-interval D1・D2（design.md の決定事項）
- 置き換え元: ADR-0015
- テスト: 未作成（一部）。既存: `src/main/config.test.ts` の `describe('loadConfig')`、`describe('validateConfig の pollIntervalSec')`、`tests/acceptance/main/config.acceptance.test.ts` の `describe('config.json のポーリング間隔の既定値')`（ファイルが無ければ既定値 `pollIntervalSec: 900` の `ok: true`、`pollIntervalSec` 省略時も `900`、下限 15 秒と明示指定・小数切り捨て・15 未満・非有限・数値以外の検証、`config.example.json` と `README.md` の一致、不正な JSON・不正な値は `ok: false`）。未作成: `labels` / `pollIntervalSec` / `shortcut` / `autoUpdate` がプロジェクトごとではなく全プロジェクトに共通で効くことを確かめるテスト

## 決定

- `labels` / `pollIntervalSec` / `shortcut` / `autoUpdate` は config.json に置き、全プロジェクト共通とする
- config.json が無いときは、エラーにせず既定値で動かす。既定値は、作業中ラベル `in progress`、ポーリング 900 秒（15 分）、ショートカット `CommandOrControl+Shift+T`、自動更新ありで、config.example.json と README.md の設定説明・サンプルもこれと同じ値にする
- config.json がある場合でも、`pollIntervalSec` を省略したときは既定値 900 秒を使い、明示指定する場合は 15 秒以上の有限数値（小数点以下切り捨て）を受け付け、15 未満・非有限・数値以外はエラーにする
- ファイルはあるのに JSON として読めない、または値が不正なときは、エラーにする

## 理由

- 従来の既定値 60 秒では GitHub API のリクエスト上限に当たることがあるため、既定値を 900 秒（15 分）に引き上げた。明示的に短い間隔を設定したい場合の自由度を残すため、下限（15 秒）は維持した
