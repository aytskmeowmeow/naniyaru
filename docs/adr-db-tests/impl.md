# 実装メモ: ADR の未作成のテストのうち DB の部分

## 変更したファイル

- `src/main/db.test.ts`（新規）: DB の移行・スキーマ・ストアのテスト 45 件。各 `describe` の直前に `// ADR-xxxx`、名前にも ADR の ID を入れた
- `docs/adr/active/` の 21 件の ADR のテスト欄

## テストの作り方

- テストごとに `os.tmpdir()` の下に一時ディレクトリを作り、`openDatabase(dir)` で実ファイルの DB を開く。`afterEach` でディレクトリごと消す
- 版 1 の DB は、テストの中の `V1_SCHEMA`（版 1 の `migrateToV1` が作るテーブルと同じ SQL）で作り、`user_version = 1` にしてから閉じる。移行の失敗後の中身は、移行を通さず読み取り専用で開いて見る
- 移行の失敗の起こし方
  - ADR-0041（複製の失敗）: バックアップの一時ファイルの場所に中身のあるフォルダを置く（`fs.rmSync` が失敗する）
  - ADR-0042（段の途中の失敗）: 版 1 の DB に `stages` テーブルを先に置く（版 2 の段の `CREATE TABLE stages` が失敗する）
- `ON DELETE RESTRICT` の違反は SQLite では `SQLITE_CONSTRAINT_TRIGGER` で返る（`SQLITE_CONSTRAINT_FOREIGNKEY` ではない）。ADR-0033 の「使用中のステージの削除が拒否される」はこの code とステージが残ることで確かめる

## 確かめたこと（2026-12-20）

- `npx vitest run`: 14 ファイル 260 件すべて通る（うち `src/main/db.test.ts` が 45 件）
- `npm run typecheck`・`npx eslint src/main/db.test.ts`・`npx prettier --check`: 通る
- 参照した `describe` の名前が、すべて `src/main/db.test.ts` にあることを grep で確かめた

## 残したもの

- テスト欄が「未作成（一部）」のまま残る ADR: ADR-0005・ADR-0009・ADR-0014・ADR-0020・ADR-0042（main の処理・画面の部分）と、今回触っていない ADR-0004・ADR-0006〜0008・ADR-0010・ADR-0015・ADR-0018・ADR-0021〜0028・ADR-0030・ADR-0031・ADR-0034
- ADR-0014 の「既存のタスクも default に所属させる」は今のコードに処理が無かったので、決定から外した（design.md D5）。決定を外しただけなので、足したテストは無い
