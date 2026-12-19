# ADR-0015. config.json の他の項目は全プロジェクト共通で、ファイルが無ければ既定値で動き、不正ならエラーにする

- 状態: 有効
- 決定日: 2026-12-19
- 出典: docs/projects「config.json の扱い（U1 / U2）」（U1・U2・U22）
- 置き換え元: なし
- テスト: 未作成（一部）。既存: `src/main/config.test.ts` の `describe('loadConfig')`（ファイルが無ければ既定値の `ok: true`、不正な JSON・不正な値は `ok: false`、正しいファイルは読める）。未作成: `labels` / `pollIntervalSec` / `shortcut` / `autoUpdate` がプロジェクトごとではなく全プロジェクトに共通で効くことを確かめるテスト

## 決定

- `labels` / `pollIntervalSec` / `shortcut` / `autoUpdate` は config.json に置き、全プロジェクト共通とする
- config.json が無いときは、エラーにせず既定値で動かす。既定値は、作業中ラベル `in progress`、ポーリング 60 秒、ショートカット `CommandOrControl+Shift+T`、自動更新ありで、config.example.json と同じ値にする
- ファイルはあるのに JSON として読めない、または値が不正なときは、エラーにする

## 理由

- 出典の決定に理由は書かれていない
