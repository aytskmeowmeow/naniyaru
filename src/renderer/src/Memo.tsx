import type { JSX } from 'react';
import { Linkified } from './Linkified';

/** カード用のメモの表示。空なら何も出さない。中の https:// の URL はリンク */
export function MemoView({ value }: { value: string }): JSX.Element | null {
  if (value === '') return null;
  return (
    <div className="memo">
      <div className="memo-view">
        <Linkified text={value} />
      </div>
    </div>
  );
}

interface MemoEditorProps {
  draft: string;
  onChange: (draft: string) => void;
  /** フォーカスが外れたとき（保存の判断は呼び出し側） */
  onBlur: () => void;
  /** Esc で取り消す */
  onCancel: () => void;
}

/** 編集ビュー用のメモの入力欄。フォーカスが外れたら保存、Esc で取り消し */
export function MemoEditor({ draft, onChange, onBlur, onCancel }: MemoEditorProps): JSX.Element {
  return (
    <div className="memo">
      <textarea
        className="memo-input"
        value={draft}
        rows={Math.min(8, Math.max(3, draft.split('\n').length + 1))}
        placeholder="ローカルだけに保存されるメモ（GitHub には送りません）"
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
        }}
      />
    </div>
  );
}
