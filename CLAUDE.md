# naniyaru

## 文書の置き場所

- `docs/<slug>/` — タスク文書（design.md・impl.md）。決まるまでの議論と経緯の記録
- `docs/adr/` — このプロジェクトの仕様の決定（ADR）。**タスクが終わった後の仕様の正は ADR**。今の仕様は `docs/adr/active/README.md` の索引から辿る。ADR の運用は ny-adr スキル（`.claude/skills/ny-adr/`）

## 作業場所（worktree）

コードを変えるタスク（dev-workflow のどのルートでも）は、メインのリポジトリ（`/Users/konoreiji/naniyaru`、`main`）で直接作業せず、タスクごとの git worktree で行う。

- 作り方: 作業ディレクトリをメインのリポジトリにしたまま `git worktree add ../naniyaru-<slug> -b <branch> main` を実行する（`-C` なし・単独で。グローバル CLAUDE.md の git の作法）
- 着手のタイミング: dev-workflow の [dev-step-start] で、タスク文書を作る前に worktree を作り、以降の文書・コード・コミットはすべて worktree の中で行う
- worktree の中の操作は絶対パスか `git -C <worktree>` / `pnpm --dir <worktree>` で行う（裸の `cd` は使わない）
- `.claude/` のうちコミットしていないもの（agents・hooks など）は worktree には無い。これらはメインのリポジトリの `.claude/` のものを使う
- 片付け: PR がマージされたら、ユーザーに確認してから `git worktree remove` で消す

## `.claude/` の扱い

`.claude/` は個人のローカル設定の置き場なのでコミットしない。プロジェクトの skill（`.claude/skills/`）だけはコミットする。
