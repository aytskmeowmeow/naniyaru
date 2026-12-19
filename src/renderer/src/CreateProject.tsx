import { useState, type JSX } from 'react';
import type { RepoError } from '../../shared/types';
import { nonEmptyRepoTexts } from '../../shared/projectForm';
import { ReasonLines } from './ReasonLines';

/** プロジェクトの作成画面。成功すると main が同じウィンドウをボードに付け替える */
export function CreateProject({ errors }: { errors: RepoError[] }): JSX.Element {
  const [name, setName] = useState('');
  const [repos, setRepos] = useState<string[]>(['']);
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setRepoAt = (i: number, value: string): void =>
    setRepos((prev) => prev.map((r, j) => (j === i ? value : r)));
  const removeRepoAt = (i: number): void =>
    setRepos((prev) => (prev.length <= 1 ? [''] : prev.filter((_, j) => j !== i)));

  const submit = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setReason(null);
    try {
      const r = await window.naniyaru.createProject(name, nonEmptyRepoTexts(repos));
      if (!r.ok) setReason(r.reason);
    } catch {
      setReason('プロジェクトを作成できませんでした');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app">
      {errors.length > 0 && (
        <div className="errors" role="alert">
          {errors.map((e, i) => (
            <div key={i} className="error">
              {e.repo && <strong>{e.repo}: </strong>}
              {e.message}
            </div>
          ))}
        </div>
      )}
      <form
        className="create-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h1>新しいプロジェクト</h1>
        <label className="form-label">
          名前
          <input
            className="task-input"
            autoFocus
            value={name}
            maxLength={50}
            placeholder="プロジェクト名（50 文字まで）"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="form-label">
          リポジトリ（空でも作成できます）
          {repos.map((repo, i) => (
            <div key={i} className="repo-row">
              <input
                className="task-input"
                value={repo}
                maxLength={500}
                placeholder="owner/name または https://github.com/owner/name"
                onChange={(e) => setRepoAt(i, e.target.value)}
              />
              <button type="button" className="link-btn" onClick={() => removeRepoAt(i)}>
                削除
              </button>
            </div>
          ))}
          <div>
            <button
              type="button"
              className="link-btn"
              onClick={() => setRepos((prev) => [...prev, ''])}
            >
              ＋ リポジトリを追加
            </button>
          </div>
        </div>
        {reason !== null && <ReasonLines reason={reason} />}
        <div>
          <button type="submit" className="refresh form-submit" disabled={busy}>
            {busy ? '確認中…' : '作成'}
          </button>
        </div>
      </form>
    </div>
  );
}
