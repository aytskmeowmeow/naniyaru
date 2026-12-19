# naniyaru

## 文書の置き場所

- `docs/<slug>/` — タスク文書（design.md・impl.md）。決まるまでの議論と経緯の記録
- `docs/adr/` — このプロジェクトの仕様の決定（ADR）。**タスクが終わった後の仕様の正は ADR**。今の仕様は `docs/adr/active/README.md` の索引から辿る。ADR の運用は ny-adr スキル（`.claude/skills/ny-adr/`）

## `.claude/` の扱い

`.claude/` は個人のローカル設定の置き場なのでコミットしない。プロジェクトの skill（`.claude/skills/`）だけはコミットする。
