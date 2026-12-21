# ポーリング間隔の既定値を 15 分（900 秒）に変更する

## 背景

現在の既定ポーリング間隔（60 秒）では、アプリを起動し続けている間に GitHub API のリクエスト上限（rate limit）に当たることがある。既定値を 15 分（900 秒）に引き上げる。

## 前提（関係する active の ADR）

- ADR-0015: `config.json` の他項目は全プロジェクト共通で、ファイルが無ければ既定値で動き、不正ならエラーにする。既定値のポーリング間隔（60 秒）を 900 秒に改めるため、本タスクで ADR-0015 を新しい ADR で置き換える（D1）。
- ADR-0027: ポーリングは全プロジェクトを取得し、間隔は `pollIntervalSec` で全プロジェクト共通。

## スコープ

- 対象:
  - `pollIntervalSec` の既定値を `60` 秒から `900` 秒（15 分）に変更する（`config.json` が無いとき、および `config.json` に `pollIntervalSec` が省略されているときの両方）
  - `config.example.json` と `README.md` に記載されている `pollIntervalSec` の既定値・サンプル値を `900` に揃える
  - ADR-0015 を新しい ADR で置き換え、ADR-0015 を archive へ移す
- 対象外:
  - `pollIntervalSec` の最小値（15 秒）の変更（D2）
  - アプリ内 UI からのポーリング間隔設定画面の追加
  - ユーザー環境に既に存在する `config.json` の自動書き換え

## 要件

- R1. `config.json` が存在しない場合、読み込まれる設定の `pollIntervalSec` は `900`（秒）である。
- R2. `config.json` が存在し `pollIntervalSec` が省略されている場合、読み込まれる設定の `pollIntervalSec` は `900`（秒）である。
- R3. `config.json` に `pollIntervalSec` が指定されている場合の検証と適用ルール（15 以上の有限数値を受け付け小数点以下を切り捨てる、15 未満や数値以外はエラーにする）は変更しない。
- R4. `config.example.json` の `pollIntervalSec` および `README.md` の設定説明・サンプルに記載される `pollIntervalSec` の既定値が `900` である。

## 仕様

- `loadConfig`（`config.json` が無い場合）が返す既定値は、`repos: []`、`labels: { inProgress: "in progress" }`、`pollIntervalSec: 900`、`shortcut: "CommandOrControl+Shift+T"`、`autoUpdate: true` とする（`pollIntervalSec` 以外の既定値は変更しない）。
- `validateConfig`（`pollIntervalSec` が `undefined` の場合）が返す `pollIntervalSec` は `900` とする。
- `validateConfig` に `pollIntervalSec` が渡された場合は、15 以上の有限数値なら `Math.floor` した値を採用し、15 未満・非有限・数値以外ならエラーを返す（従来どおり）。
- `config.example.json` の `"pollIntervalSec"` を `900` に変更する。
- `README.md` の「設定（config.json）」節のサンプル JSON の `"pollIntervalSec"` を `900` に、説明文の既定値表記を `900` に変更する。

## 決定事項

| ID | 決定日 | 内容 | 理由 |
|---|---|---|---|
| D1 | 2026-12-21 | `pollIntervalSec` の既定値を 60 秒から 900 秒（15 分）に変更し、`config.example.json` と `README.md` も 900 に合わせる。既定値を定める ADR-0015 を新しい ADR で置き換える | 60 秒間隔では GitHub のリクエスト上限に当たることがあるため。`config.example.json` は既定値と一致させる方針（ADR-0015）を引き継ぐ |
| D2 | 2026-12-21 | `pollIntervalSec` の下限（15 秒）と明示指定時の検証・適用ルールは変更しない | 依頼は既定値の変更であり、明示的に短い間隔を設定したい場合の自由度を維持するため |

## 未決事項

なし
