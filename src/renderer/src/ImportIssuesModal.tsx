import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import type { ImportIssuesResult, ImportMode } from '../../shared/types';
import { ReasonLines } from './ReasonLines';

export interface ImportIssuesModalProps {
  repos: readonly string[];
  importing: boolean;
  onStart: () => void;
  onFinish: () => void;
  onSuccess: (createdCount: number, skippedCount: number) => void;
  onClose: () => void;
}

/** GitHub の open Issue を一括インポートするモーダル */
export function ImportIssuesModal({
  repos,
  importing,
  onStart,
  onFinish,
  onSuccess,
  onClose,
}: ImportIssuesModalProps): JSX.Element {
  const [mode, setMode] = useState<ImportMode>('all');
  const [selectedRepos, setSelectedRepos] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<ImportIssuesResult | null>(null);
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const downOnBackdrop = useRef(false);
  const modalRef = useRef<HTMLDivElement>(null);

  const targetRepos =
    repos.length === 1 ? [...repos] : selectedRepos.filter((repo) => repos.includes(repo));

  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || importing) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [importing, onClose]);

  const toggleRepo = (repo: string): void => {
    setSelectedRepos((prev) =>
      prev.includes(repo) ? prev.filter((item) => item !== repo) : [...prev, repo],
    );
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (importing || submittingRef.current || targetRepos.length === 0) return;
    submittingRef.current = true;
    onStart();
    setOutcome(null);
    try {
      const result = await window.naniyaru.importIssues({ mode, repos: targetRepos });
      submittingRef.current = false;
      onFinish();
      if (result.ok && result.errors.length === 0) {
        onSuccess(result.createdCount, result.skippedCount);
        return;
      }
      if (mountedRef.current) setOutcome(result);
    } catch {
      submittingRef.current = false;
      onFinish();
      if (mountedRef.current) {
        setOutcome({ ok: false, reason: 'インポートに失敗しました' });
      }
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (!importing && downOnBackdrop.current && e.target === e.currentTarget) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Issue をインポート"
      >
        <header className="modal-head">
          <h2>Issue をインポート</h2>
          <button type="button" className="link-btn" disabled={importing} onClick={onClose}>
            閉じる
          </button>
        </header>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <section className="editor-section">
            <h4 className="editor-label">対象</h4>
            <div className="import-options">
              <label className="import-option">
                <input
                  type="radio"
                  name="import-mode"
                  value="all"
                  checked={mode === 'all'}
                  disabled={importing}
                  onChange={() => setMode('all')}
                />
                リポジトリ全件
              </label>
              <label className="import-option">
                <input
                  type="radio"
                  name="import-mode"
                  value="assigned"
                  checked={mode === 'assigned'}
                  disabled={importing}
                  onChange={() => setMode('assigned')}
                />
                自分にアサインされているもののみ
              </label>
            </div>
          </section>

          <section className="editor-section">
            <h4 className="editor-label">対象リポジトリ</h4>
            {repos.length === 0 ? (
              <div className="muted">このプロジェクトにリポジトリがありません</div>
            ) : repos.length === 1 ? (
              <div className="import-single-repo">{repos[0]}</div>
            ) : (
              <div className="import-options">
                {repos.map((repo) => (
                  <label key={repo} className="import-option">
                    <input
                      type="checkbox"
                      checked={targetRepos.includes(repo)}
                      disabled={importing}
                      onChange={() => toggleRepo(repo)}
                    />
                    {repo}
                  </label>
                ))}
              </div>
            )}
          </section>

          {outcome !== null && outcome.ok && (
            <section className="editor-section" role="alert">
              <div className="import-summary">
                作成: {outcome.createdCount} 件 / スキップ: {outcome.skippedCount} 件
              </div>
              {outcome.errors.length > 0 && (
                <div className="import-errors">
                  {outcome.errors.map((err, i) => (
                    <div key={i} className="error">
                      {err.repo && <strong>{err.repo}: </strong>}
                      {err.message}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {outcome !== null && !outcome.ok && (
            <section className="editor-section">
              <ReasonLines reason={outcome.reason} />
            </section>
          )}

          <footer className="modal-foot">
            <button
              type="submit"
              className="refresh form-submit"
              disabled={importing || targetRepos.length === 0}
            >
              {importing ? 'インポート中…' : 'インポート'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
