# ADR-0015. config.json の他の項目は全プロジェクト共通で、ファイルが無ければ既定値で動き、不正ならエラーにする

- 状態: 置き換え済み（ADR-0062、2026-12-21）
- 決定日: 2026-12-19
- 出典: docs/projects「config.json の扱い（U1 / U2）」（U1・U2・U22）
- 置き換え元: なし
- テスト: なし: 無効になった ADR

## 決定

- `labels` / `pollIntervalSec` / `shortcut` / `autoUpdate` は config.json に置き、全プロジェクト共通とする
- config.json が無いときは、エラーにせず既定値で動かす。既定値は、作業中ラベル `in progress`、ポーリング 60 秒、ショートカット `CommandOrControl+Shift+T`、自動更新ありで、config.example.json と同じ値にする
- ファイルはあるのに JSON として読めない、または値が不正なときは、エラーにする

## 理由

- 出典の決定に理由は書かれていない

## 影響・制約

- 既定のポーリング間隔を 60 秒から 900 秒（15 分）へ変更したため、ADR-0062 に置き換えた
