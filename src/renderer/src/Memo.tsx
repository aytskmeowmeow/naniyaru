import { useEffect, useRef, useState, type JSX } from 'react';
import { Linkified } from './Linkified';

interface MemoProps {
  value: string;
  onSave: (memo: string) => Promise<void>;
}

/** ローカル専用メモ。クリックで編集、フォーカスが外れたら保存 */
export function Memo({ value, onSave }: MemoProps): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);

  const startEdit = (): void => {
    setDraft(value);
    setEditing(true);
  };

  const commit = (): void => {
    setEditing(false);
    if (draft === value) return;
    onSave(draft).then(
      () => setError(null),
      () => setError('メモを保存できませんでした'),
    );
  };

  if (editing) {
    return (
      <div className="memo">
        <textarea
          ref={ref}
          className="memo-input"
          value={draft}
          rows={Math.min(8, Math.max(3, draft.split('\n').length + 1))}
          placeholder="ローカルだけに保存されるメモ（GitHub には送りません）"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setDraft(value);
              setEditing(false);
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className="memo">
      {value === '' ? (
        <button type="button" className="memo-add" onClick={startEdit}>
          ＋ メモ
        </button>
      ) : (
        <div
          className="memo-view"
          role="button"
          tabIndex={0}
          title="クリックで編集"
          onClick={startEdit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') startEdit();
          }}
        >
          <Linkified text={value} />
        </div>
      )}
      {error && <div className="memo-error">{error}</div>}
    </div>
  );
}
