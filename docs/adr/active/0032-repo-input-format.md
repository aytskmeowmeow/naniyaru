# ADR-0032. リポジトリの入力は GitHub の URL と `owner/name` の両方を受け付ける

- 状態: 有効
- 決定日: 2026-12-18
- 出典: docs/projects「リポジトリの入力形式」（U13）
- 置き換え元: なし
- テスト: 既存。`src/shared/parseRepoInput.test.ts` の `describe('parseRepoInput')`（`owner/name`・URL・末尾の `/` と `.git`・サブパス・形式違反）

## 決定

- `https://github.com/owner/name` 形式の URL と `owner/name` の両方を受け付ける
- URL の末尾の `/` や `.git`、`/issues` などのサブパスは取り除いて読む

## 理由

- 出典の決定に理由は書かれていない
