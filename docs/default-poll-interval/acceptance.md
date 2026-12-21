# 受け入れ要件: ポーリング間隔の既定値を 15 分（900 秒）に変更する

- 状態: 承認済み（2026-12-21）

出典の R・D は design.md の要件・決定事項。

### AC-1. config.json が無いときの既定の pollIntervalSec が 900 である

- 種別: 機能
- 出典: R1、D1
- 確認方法: ① 自動テスト
- Given `userDataDir` に `config.json` が存在せず、`devProjectDir` が `null`
- When 設定を読み込む（`loadConfig`）
- Then 成功（`ok: true`）し、`pollIntervalSec` が `900` である（他項目の既定値は `repos: []`、`labels: { inProgress: "in progress" }`、`shortcut: "CommandOrControl+Shift+T"`、`autoUpdate: true` のままで変わらない）

### AC-2. config.json に pollIntervalSec が省略されているときの既定値が 900 である

- 種別: 機能
- 出典: R2、D1
- 確認方法: ① 自動テスト
- Given `labels.inProgress` を含み `pollIntervalSec` を含まない `config.json`、および同等の JSON オブジェクト
- When `config.json` を `loadConfig` で読み込んだ場合、および同等の JSON オブジェクトを `validateConfig` に渡した場合のそれぞれで設定を読み込む
- Then どちらも成功（`ok: true`）し、`pollIntervalSec` が `900` である

### AC-3. pollIntervalSec を明示指定したときの動作と下限（15 秒）の検証が変わらない

- 種別: 機能
- 出典: R3、D2
- 確認方法: ① 自動テスト
- Given `labels.inProgress` など必須項目を満たし、`pollIntervalSec` に `15`、`120.9`、`14`、`NaN`、`Infinity`、`-Infinity`、文字列（例: `"60"`）をそれぞれ設定した入力
- When 設定を検証する（`validateConfig`）
- Then `15` は `15`、`120.9` は `120` として成功（`ok: true`）し、`14`・`NaN`・`Infinity`・`-Infinity` および文字列はエラー（`ok: false`）になる

### AC-4. config.example.json と README.md の pollIntervalSec が 900 になっている

- 種別: 機能
- 出典: R4、D1
- 確認方法: ① 自動テスト
- Given リポジトリの `config.example.json` と `README.md`
- When 各ファイルを読み込む
- Then `config.example.json` を JSON として解釈した `pollIntervalSec` が `900` であり、`README.md` の「設定（config.json）」節のサンプル JSON に `"pollIntervalSec": 900`、説明文に既定 `900` が記載されている
