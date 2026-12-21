# ポーリング間隔の既定値を 15 分（900 秒）に変更する — 実装詳細

## 実装状況

| 項目 | 状態 | メモ |
|---|---|---|
| `src/main/config.ts` の既定値変更と `src/main/config.test.ts` の更新 | 完了 | `DEFAULT_POLL_SEC` を `900` に変更し、`config.test.ts` に省略・境界値・小数切り捨て・非有限・型不正の単体テストを追加 |
| `config.example.json` の更新 | 完了 | `"pollIntervalSec": 900` |
| `README.md` の更新 | 完了 | 「設定（config.json）」節のサンプル JSON と説明文の既定値を `900` に変更 |
| ADR-0015 の置き換え・archive 移動とコード・テスト内の ADR-0015 参照の張り替え | 完了 | ADR-0062 を追加し、ADR-0015 を archive へ移動。索引と `config.ts`・`config.test.ts` の参照を更新 |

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
- `docs/adr/` 配下の更新（ADR-0015 の置き換え・archive 移動）およびコード・テスト内の `ADR-0015` 参照の張り替えは、メインが実施済み（ADR-0062 を新規追加。`main` で `ADR-0061` が別タスクに使用済みだったため `ADR-0062` を採番）。
- `config.example.json` と `README.md`（「設定（config.json）」節のサンプル JSON・説明文の既定値）を `900` に揃える（D1）。
- `src/main/config.test.ts` の型不正ケースでは、Vitest が `[]` を 0 要素タプルとして展開しないよう `it.each<[unknown]>` 形式を使う。また `15` 未満のテストに `14.9` を含め、`Math.floor` 前に下限で拒否されることを確かめる。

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

### レビュー第 2 回（2026-12-21、コード）

- **指摘:** `docs/adr/active/0062-config-global-settings-and-defaults.md` の決定文で、`pollIntervalSec` 明示指定の「有限」条件および 15 未満・非有限・数値以外エラーが抜けている（確度: 中）
  - **対応:** design.md の R3・仕様に合わせて「15 秒以上の有限数値（小数点以下切り捨て）を受け付け、15 未満・非有限・数値以外はエラーにする」に修正した
  - **状態:** 対応済み
- **指摘:** `src/main/config.test.ts` の `describe('validateConfig の pollIntervalSec')` に `// ADR-0062` コメントが無く、ADR-0062 のテスト欄にも列挙されていない（確度: 中）
  - **対応:** `describe('validateConfig の pollIntervalSec')` の直前に `// ADR-0062` を追記し、ADR-0062 のテスト欄にも追加した
  - **状態:** 対応済み
- **指摘:** `docs/adr/active/0062-config-global-settings-and-defaults.md` の決定文に `README.md` の記載が無く、D1・テスト欄と揃っていない（確度: 低）
  - **対応:** D1 に合わせて、決定文に `README.md` の設定説明・サンプルも既定値と同じ値にする旨を追記した
  - **状態:** 対応済み
- **指摘:** `docs/default-poll-interval/impl.md` の「技術的判断」の ADR 更新記述が実施前の時制のまま（確度: 低）
  - **対応:** メインが実施済みの時制に修正し、`ADR-0062` を採番した経緯を追記した
  - **状態:** 対応済み
- lint 化の候補: function-signature-typing / 関数の戻り値型明示 / `eslint.config.mjs` の `@typescript-eslint/explicit-function-return-type` は `{ allowExpressions: true }` のため、変数代入された関数式の戻り値型省略を検出しない（`allowExpressions: false` と `allowTypedFunctionExpressions: true` の併用を検討できる）

### レビュー第 3 回（2026-12-21、コード）

- 指摘なし（第 2 回の指摘 4 件すべての対応を確認済み）
- lint 化の候補: なし
