# ポーリング間隔の既定値を 15 分（900 秒）に変更する — 実装詳細

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| `src/main/config.ts` の既定値変更と `src/main/config.test.ts` の更新 | 未着手 | |
| `config.example.json` の更新 | 未着手 | |
| `README.md` の更新 | 未着手 | |
| ADR-0015 の置き換え・archive 移動とコード・テスト内の ADR-0015 参照の張り替え | 未着手 | 後続の ADR 更新段階でメインが実施 |

## 構成

| ファイル | 役割 |
|---|---|
| `src/main/config.ts` | `DEFAULT_POLL_SEC` を `60` から `900` に変更する |
| `src/main/config.test.ts` | `loadConfig` の既定値テストの期待値を `900` に更新し、`pollIntervalSec` の省略・15 未満 / 15 の境界値・小数切り捨て・非有限・型不正の単体テストを補う |
| `config.example.json` | `"pollIntervalSec"` を `900` に変更する |
| `README.md` | 「設定（config.json）」節のサンプル JSON の `"pollIntervalSec"` と説明文の既定値表記を `900` に変更する |

## 技術的判断

- `src/main/config.ts` の `DEFAULT_POLL_SEC` を `60` から `900` に変更することで、`loadConfig`（ファイル無し時）と `validateConfig`（`pollIntervalSec` 省略時）の両方の既定値を統一的に `900` にする。
- `MIN_POLL_SEC = 15` および `validateConfig` の検証ロジック（15 以上の有限数値・`Math.floor`・違反時エラー）は変更しない（D2）。
- `docs/adr/` 配下の更新（ADR-0015 の置き換え・archive 移動）およびコード・テスト内の `ADR-0015` 参照の張り替えは後続の ADR 更新段階でメインが行うため、実装担当は変更しない。
- `config.example.json` と `README.md`（「設定（config.json）」節のサンプル JSON・説明文の既定値）を `900` に揃える（D1）。

## 既知の制約・未解決の疑問

なし

## レビュー指摘と対応

### レビュー第 1 回（2026-12-21、ドキュメント）

- **指摘:** `impl.md`「実装状況」表に ADR-0015 の置き換え・archive 移動と参照張り替えの行が無い（確度: 低）
  - **対応:** 「実装状況」表に後続の ADR 更新段階でメインが実施する行を追加した
  - **状態:** 対応済み
- **指摘:** `impl.md`「構成」の `src/main/config.test.ts` で、R3 の「15 未満」が「境界値」に含まれるか曖昧（確度: 低）
  - **対応:** 「省略・15 未満 / 15 の境界値・小数切り捨て・非有限・型不正」と明記した
  - **状態:** 対応済み
