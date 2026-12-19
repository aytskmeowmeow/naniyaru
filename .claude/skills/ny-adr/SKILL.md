---
name: ny-adr
description: |
  naniyaru の ADR（docs/adr/。このプロジェクトの仕様の決定を 1 つの仕様につき 1 ファイルで置き、タスクが終わった後の仕様の正にする）の運用ルール。何を ADR にするか、書く時点、番号・参照、テスト欄、無効にするときの手順を定める。

  TRIGGER: naniyaru で、タスクの最後（コミットの前）に design.md の決定を ADR にするとき。ADR を書く・直す・archive に移すとき。design.md の「前提」に過去の決定を書くとき。active の ADR を覆す決定をするとき。コードレビューで仕様（外部仕様遵守）を確かめるとき。docs/adr や ADR-0001 のような ID が会話に出たとき。

  SKIP: naniyaru 以外のリポジトリ。仕様に触れない作業（依存の更新だけ、表記の修正だけなど）。
---

# naniyaru の ADR 運用

ルール本体は `references/rules.md`。ADR を書く・直す・参照する前に必ず読む。

- 概要とテンプレートは `docs/adr/README.md`（テンプレートの元はそこだけ）
- 今の仕様は `docs/adr/active/README.md` の索引から辿る
- タスク文書（design.md / impl.md）の運用は共通の design-impl-docs スキルに従い、このスキルはその続き（決定を ADR にする部分）を受け持つ
