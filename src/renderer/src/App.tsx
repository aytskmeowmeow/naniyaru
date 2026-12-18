import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import type { BlockerView, BoardSnapshot, IssueKey } from '../../shared/types';
import { STAGE_LABEL, STAGES } from '../../shared/types';
import { CardView } from './CardView';

const EMPTY: BoardSnapshot = { cards: [], errors: [], fetchedAt: null, loading: true };
const HIGHLIGHT_MS = 2000;

export function App(): JSX.Element {
  const [board, setBoard] = useState<BoardSnapshot>(EMPTY);
  const [notes, setNotes] = useState<Record<IssueKey, string>>({});
  const [highlight, setHighlight] = useState<IssueKey | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const cardEls = useRef(new Map<IssueKey, HTMLElement>());

  useEffect(() => {
    void window.naniyaru.getBoard().then(setBoard);
    void window.naniyaru.getNotes().then(setNotes);
    return window.naniyaru.onBoardUpdated(setBoard);
  }, []);

  const jumpTo = useCallback((key: IssueKey): boolean => {
    const el = cardEls.current.get(key);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    setHighlight(key);
    return true;
  }, []);

  useEffect(() => window.naniyaru.onFocusCard((key) => void jumpTo(key)), [jumpTo]);

  useEffect(() => {
    if (!highlight) return;
    const t = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => clearTimeout(t);
  }, [highlight]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const onJump = useCallback(
    (target: BlockerView): void => {
      if (jumpTo(target.key)) return;
      setToast(
        target.place === 'closed'
          ? `${target.key} は完了済みです`
          : `${target.key} はボード外です（config.json の repos に無いリポジトリ）`,
      );
    },
    [jumpTo],
  );

  const registerRef = useCallback((key: IssueKey, el: HTMLElement | null): void => {
    if (el) cardEls.current.set(key, el);
    else cardEls.current.delete(key);
  }, []);

  const saveMemo = useCallback(async (repo: string, num: number, memo: string): Promise<void> => {
    await window.naniyaru.setNote(repo, num, memo);
    setNotes(await window.naniyaru.getNotes());
  }, []);

  const fetchedAt = board.fetchedAt ? new Date(board.fetchedAt).toLocaleTimeString() : '—';

  return (
    <div className="app">
      <header className="topbar">
        <h1>naniyaru</h1>
        <span className="muted">最終更新 {fetchedAt}</span>
        <button
          type="button"
          className="refresh"
          disabled={board.loading}
          onClick={() => void window.naniyaru.refresh()}
        >
          {board.loading ? '更新中…' : '今すぐ更新'}
        </button>
      </header>

      {board.errors.length > 0 && (
        <div className="errors" role="alert">
          {board.errors.map((e, i) => (
            <div key={i} className="error">
              {e.repo && <strong>{e.repo}: </strong>}
              {e.message}
            </div>
          ))}
        </div>
      )}

      <main className="board">
        {STAGES.map((stage) => {
          const cards = board.cards.filter((c) => c.stage === stage);
          return (
            <section key={stage} className={`column column-${stage}`}>
              <h2>
                {STAGE_LABEL[stage]} <span className="count">{cards.length}</span>
              </h2>
              <div className="cards">
                {cards.map((card) => (
                  <CardView
                    key={card.key}
                    card={card}
                    memo={notes[card.key] ?? ''}
                    highlighted={highlight === card.key}
                    onJump={onJump}
                    onSaveMemo={(memo) => saveMemo(card.repo, card.number, memo)}
                    registerRef={registerRef}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
