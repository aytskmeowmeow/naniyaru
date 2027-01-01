# ADR-0050. 関連リンクの URL は https: だけを受け付け、GitHub の URL や同じ URL の重複も表示するだけのリンクとして受け付ける

- 状態: 有効
- 決定日: 2026-12-20
- 出典: docs/task-links D3・D5・D9（design.md の決定事項）
- 置き換え元: なし
- テスト: 未作成（一部）。`tests/acceptance/main/taskUrls.acceptance.test.ts` の `it('AC-2: URL とラベルは前後の空白を除いて保存する')`・`it('AC-3: https 以外・解釈できない URL を拒否する')`・`it('AC-4: URL は前後の空白を除いて 2,000 文字まで')`・`it('AC-6: GitHub の URL と同じ URL の重複を受け付け、紐づけ Issue は変わらない')`・`it('AC-8: 関連リンクを編集でき、受け付け条件は追加と同じ')`、`src/shared/taskUrl.test.ts` の `describe('parseTaskUrlInput')`。受け付けない入力で編集ビューの入力欄の近くにエラーを出すことを確かめるテストは未作成（画面のテストの仕組みが無い）

## 決定

- 関連リンクの URL は、前後の空白を除いてから判定し、URL として解釈でき、プロトコルが `https:` で、2,000 文字以内のものだけ受け付ける。保存するのは前後の空白を除いた URL
- 追加と編集で同じ条件を使う。受け付けない入力は保存せず、エラーを出す
- GitHub の Issue / PR の URL も、表示するだけの関連リンクとしてそのまま受け付ける。Issue / PR の紐づけ（ADR-0037 の GitHub のリンク）とは別物で、ステージの計算などには使わない
- 同じ URL の重複も拒否しない

## 理由

- 外部ブラウザで開ける URL（`https:` だけ）と揃える
- 別のプロジェクトの Issue や Discussion を参考に貼りたい場合もあるため、GitHub の URL も受け付ける
