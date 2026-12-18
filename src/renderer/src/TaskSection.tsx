import { useEffect, useRef, useState, type JSX } from 'react';
import type { Card, IssueRef, LinkResult, Stage, TaskView } from '../../shared/types';
import { STAGE_LABEL, STAGES } from '../../shared/types';
import { isStage } from '../../shared/task';
import { PrRow, refLabel } from './PrRow';

export interface TaskActions {
  rename(id: number, title: string): Promise<void>;
  setStage(id: number, stage: Stage): Promise<void>;
  linkIssue(id: number, text: string | null): Promise<LinkResult>;
  linkPr(id: number, text: string | null): Promise<LinkResult>;
  complete(id: number): Promise<void>;
}

const FAILED = '操作に失敗しました';

/** タイトル。クリックで編集、Enter で保存、Esc で取り消し */
function TitleEditor(props: {
  title: string;
  onSave: (title: string) => Promise<void>;
  onError: (message: string) => void;
}): JSX.Element {
  const { title, onSave, onError } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);

  const commit = (): void => {
    setEditing(false);
    const next = draft.trim();
    if (next === '' || next === title) return;
    onSave(next).catch(() => onError(FAILED));
  };

  if (editing) {
    return (
      <input
        ref={ref}
        className="task-input"
        value={draft}
        maxLength={200}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') {
            setDraft(title);
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <h3
      className="card-title task-title"
      title="クリックで編集"
      onClick={() => {
        setDraft(title);
        setEditing(true);
      }}
    >
      {title}
    </h3>
  );
}

/** 紐づけの入力欄。入力の検証結果（失敗理由）は呼び出し側が返す */
function LinkInput(props: {
  placeholder: string;
  onSubmit: (text: string) => Promise<LinkResult>;
  onError: (message: string) => void;
}): JSX.Element {
  const { placeholder, onSubmit, onError } = props;
  const [text, setText] = useState('');
  const [reason, setReason] = useState<string | null>(null);

  const submit = (): void => {
    if (text.trim() === '') return;
    onSubmit(text).then(
      (r) => {
        if (r.ok) {
          setText('');
          setReason(null);
        } else {
          setReason(r.reason);
        }
      },
      () => onError(FAILED),
    );
  };

  return (
    <div className="task-link-input">
      <input
        className="task-input"
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') submit();
        }}
      />
      <button type="button" className="link-btn" onClick={submit}>
        紐づける
      </button>
      {reason && <div className="memo-error">{reason}</div>}
    </div>
  );
}

function refText(ref: IssueRef): string {
  return `${ref.repo}#${ref.number}`;
}

interface TaskSectionProps {
  card: Card;
  task: TaskView;
  actions: TaskActions;
}

/** タスクカードの中に出す、タスク固有の部分（タイトル・ステージ・紐付け・警告・完了） */
export function TaskSection({ card, task, actions }: TaskSectionProps): JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const cardRepo = card.repo ?? '';

  const unlink = (kind: 'issue' | 'pr'): void => {
    const p = kind === 'issue' ? actions.linkIssue(task.id, null) : actions.linkPr(task.id, null);
    p.then(
      (r) => setError(r.ok ? null : r.reason),
      () => setError(FAILED),
    );
  };

  return (
    <div className="task">
      <TitleEditor
        title={card.title}
        onSave={(t) => actions.rename(task.id, t)}
        onError={setError}
      />

      <label className="task-stage">
        ステージ{' '}
        <select
          value={card.stage}
          onChange={(e) => {
            const v = e.target.value;
            if (!isStage(v)) return;
            actions.setStage(task.id, v).catch(() => setError(FAILED));
          }}
        >
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </select>
      </label>

      {task.unknown && <div className="warn">状態を取得できません</div>}
      {task.conflict && task.computedStage && (
        <div className="warn">⚠ GitHub の状況では「{STAGE_LABEL[task.computedStage]}」です</div>
      )}
      {task.completable && <div className="note task-completable">完了にできます</div>}

      <div className="task-links">
        {task.issueRef ? (
          <div className="task-link">
            Issue{' '}
            {card.url ? (
              <a
                href={card.url}
                onClick={(e) => {
                  e.preventDefault();
                  if (card.url) void window.naniyaru.openExternal(card.url);
                }}
              >
                {refText(task.issueRef)}
              </a>
            ) : (
              refText(task.issueRef)
            )}{' '}
            {task.issue && <span className="dep-title">{task.issue.title}</span>}{' '}
            {task.issue && (
              <span className={`badge ${task.issue.state === 'CLOSED' ? 'badge-ok' : ''}`}>
                {task.issue.state === 'CLOSED' ? 'closed' : 'open'}
              </span>
            )}
            <button type="button" className="link-btn" onClick={() => unlink('issue')}>
              外す
            </button>
          </div>
        ) : (
          <LinkInput
            placeholder="Issue（owner/repo#123 または URL）"
            onSubmit={(t) => actions.linkIssue(task.id, t)}
            onError={setError}
          />
        )}

        {task.prRef ? (
          task.pr ? (
            <PrRow
              pr={task.pr}
              cardRepo={cardRepo}
              state={task.pr.state}
              onUnlink={() => unlink('pr')}
            />
          ) : (
            <div className="task-link">
              PR {refLabel(task.prRef, cardRepo)} <span className="badge">状態不明</span>
              <button type="button" className="link-btn" onClick={() => unlink('pr')}>
                外す
              </button>
            </div>
          )
        ) : (
          <LinkInput
            placeholder="PR（owner/repo#123 または URL）"
            onSubmit={(t) => actions.linkPr(task.id, t)}
            onError={setError}
          />
        )}
      </div>

      <button
        type="button"
        className="link-btn task-complete"
        onClick={() => actions.complete(task.id).catch(() => setError(FAILED))}
      >
        完了
      </button>
      {error && <div className="memo-error">{error}</div>}
    </div>
  );
}
