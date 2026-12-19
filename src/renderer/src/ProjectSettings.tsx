import { useCallback, useEffect, useState, type JSX } from 'react';
import type { ProjectOpResult, ProjectView } from '../../shared/types';
import { ReasonLines } from './ReasonLines';

/** プロジェクト設定パネル（名前の変更・リポジトリの追加と削除・プロジェクトの削除） */
export function ProjectSettings({ onClose }: { onClose: () => void }): JSX.Element {
  const [project, setProject] = useState<ProjectView | null>(null);
  const [name, setName] = useState('');
  const [newRepo, setNewRepo] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<ProjectView> => {
    const p = await window.naniyaru.getProject();
    setProject(p);
    return p;
  }, []);

  useEffect(() => {
    void window.naniyaru.getProject().then((p) => {
      setProject(p);
      setName(p.name);
    });
  }, []);

  // 操作の結果を出し、成功したら最新のプロジェクトを取り直す
  const run = async (op: () => Promise<ProjectOpResult>, onOk?: () => void): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setReason(null);
    try {
      const r = await op();
      if (r.ok) {
        await load();
        onOk?.();
      } else {
        setReason(r.reason);
      }
    } catch {
      setReason('操作に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  const deleteProject = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setReason(null);
    try {
      const r = await window.naniyaru.deleteProject();
      // キャンセルは何も出さない。成功するとこのウィンドウは main が閉じる
      if (!r.ok && 'reason' in r) setReason(r.reason);
    } catch {
      setReason('プロジェクトを削除できませんでした');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings" aria-label="プロジェクト設定">
      <div className="settings-head">
        <strong>プロジェクト設定</strong>
        <button type="button" className="link-btn" onClick={onClose}>
          閉じる
        </button>
      </div>

      <div className="form-label">
        名前
        <div className="repo-row">
          <input
            className="task-input"
            value={name}
            maxLength={50}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') void run(() => window.naniyaru.renameProject(name));
            }}
          />
          <button
            type="button"
            className="refresh settings-btn"
            disabled={busy || project === null || name.trim() === project.name}
            onClick={() => void run(() => window.naniyaru.renameProject(name))}
          >
            変更
          </button>
        </div>
      </div>

      <div className="form-label">
        リポジトリ
        {project !== null && project.repos.length === 0 && <div className="muted">（なし）</div>}
        {project?.repos.map((repo) => (
          <div key={repo} className="repo-row">
            <span className="repo-name">{repo}</span>
            <button
              type="button"
              className="link-btn"
              disabled={busy}
              onClick={() => void run(() => window.naniyaru.removeProjectRepo(repo))}
            >
              外す
            </button>
          </div>
        ))}
        <div className="repo-row">
          <input
            className="task-input"
            value={newRepo}
            maxLength={500}
            placeholder="owner/name または https://github.com/owner/name"
            onChange={(e) => setNewRepo(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && newRepo.trim() !== '') {
                void run(
                  () => window.naniyaru.addProjectRepo(newRepo),
                  () => setNewRepo(''),
                );
              }
            }}
          />
          <button
            type="button"
            className="refresh settings-btn"
            disabled={busy || newRepo.trim() === ''}
            onClick={() =>
              void run(
                () => window.naniyaru.addProjectRepo(newRepo),
                () => setNewRepo(''),
              )
            }
          >
            {busy ? '確認中…' : '追加'}
          </button>
        </div>
      </div>

      {reason !== null && <ReasonLines reason={reason} />}

      <div>
        <button
          type="button"
          className="refresh settings-btn settings-danger"
          disabled={busy}
          onClick={() => void deleteProject()}
        >
          プロジェクトを削除
        </button>
      </div>
    </section>
  );
}
