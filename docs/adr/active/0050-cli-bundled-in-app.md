# ADR-0050. CLI は .app にバンドルとラッパーを同梱し、ELECTRON_RUN_AS_NODE=1 で .app 内の Electron バイナリから実行する

- 状態: 有効
- 決定日: 2026-12-20
- 出典: docs/cli D5（design.md の決定事項）
- 置き換え元: なし
- テスト: 未作成。ローカル環境で `npm run build`・`npm run dist` とシステム Node.js を除外した環境でのシンボリックリンク経由実行で確認済み（CI での自動検証は未作成）

## 決定

- `.app` パッケージに CLI のビルド成果物と実行用ラッパースクリプトを同梱し、`ELECTRON_RUN_AS_NODE=1` を付けて `.app` 内の Electron バイナリから実行する
- 開発時はプロジェクトの `npm run cli` スクリプトで実行する

## 理由

- `better-sqlite3` は Electron の ABI 向けにビルドされるため、システムの Node.js に依存せず同一ランタイムで確実に動かすため
- ラッパーへシンボリックリンクを貼るだけで、`.app` の自動アップデートに CLI も自動で追従させるため
- 退けた選択肢: 独立した Node.js CLI として配布する案は、システム Node.js とのネイティブモジュール ABI 不一致を招くため採らなかった
