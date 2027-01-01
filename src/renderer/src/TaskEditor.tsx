import {
  useEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type {
  Card,
  IssueRef,
  LinkResult,
  Stage,
  TaskDependency,
  TaskUrlRecord,
} from '../../shared/types';
import { STAGE_LABEL, STAGES } from '../../shared/types';
import { dependencyChoices } from '../../shared/dependency';
import { isStage } from '../../shared/task';
import {
  linkDisplayText,
  MAX_TASK_URLS,
  parseTaskUrlInput,
  TASK_URL_LIMIT_REASON,
} from '../../shared/taskUrl';
import { MemoEditor } from './Memo';
import { PrRow, refLabel } from './PrRow';

export interface TaskActions {
  rename(id: number, title: string): Promise<void>;
  setStage(id: number, stage: Stage): Promise<void>;
  linkIssue(id: number, text: string | null): Promise<LinkResult>;
  linkPr(id: number, text: string | null): Promise<LinkResult>;
  setMemo(id: number, memo: string): Promise<void>;
  addUrl(id: number, url: string, label: string): Promise<LinkResult>;
  updateUrl(id: number, urlId: number, url: string, label: string): Promise<LinkResult>;
  removeUrl(id: number, urlId: number): Promise<LinkResult>;
  addDependency(id: number, dependsOnId: number): Promise<LinkResult>;
  removeDependency(id: number, dependsOnId: number): Promise<LinkResult>;
  listDependencyCandidates(): Promise<TaskDependency[]>;
  complete(id: number): Promise<void>;
}

const FAILED = '操作に失敗しました';
const MEMO_FAILED = 'メモを保存できませんでした';

function refText(ref: IssueRef): string {
  return `${ref.repo}#${ref.number}`;
}

/** タイトル。最初から入力欄。Enter かフォーカスが外れたら保存、Esc で取り消し。空なら保存しない */
function TitleField(props: {
  title: string;
  /** true の間は保存しない（タスクがボードから消えたとき） */
  isDiscarded: () => boolean;
  onSave: (title: string) => Promise<void>;
  onError: (message: string) => void;
}): JSX.Element {
  const { title, isDiscarded, onSave, onError } = props;
  const [draft, setDraft] = useState(title);

  const commit = (): void => {
    if (isDiscarded()) return;
    const next = draft.trim();
    if (next === '' || next === title) {
      setDraft(title);
      return;
    }
    onSave(next).catch(() => onError(FAILED));
  };

  return (
    <input
      className="task-input task-title-input"
      value={draft}
      maxLength={200}
      aria-label="タイトル"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setDraft(title);
      }}
    />
  );
}

/** メモ。フォーカスが外れたら保存、Esc で取り消し */
function MemoField(props: {
  memo: string;
  isDiscarded: () => boolean;
  onSave: (memo: string) => Promise<void>;
  onError: (message: string) => void;
}): JSX.Element {
  const { memo, isDiscarded, onSave, onError } = props;
  const [draft, setDraft] = useState(memo);

  return (
    <MemoEditor
      draft={draft}
      onChange={setDraft}
      onBlur={() => {
        if (isDiscarded() || draft === memo) return;
        onSave(draft).catch(() => onError(MEMO_FAILED));
      }}
      onCancel={() => setDraft(memo)}
    />
  );
}

/** 紐づけの入力欄。入力の検証結果（失敗理由）は呼び出し側が返す。Esc では何もしない */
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

type UrlFieldErrors = { url: string | null; label: string | null };
const NO_FIELD_ERRORS: UrlFieldErrors = { url: null, label: null };

function fieldErrors(field: 'url' | 'label', reason: string): UrlFieldErrors {
  return field === 'url' ? { url: reason, label: null } : { url: null, label: reason };
}

/** URL とラベルの入力欄（追加と行の編集で共通）。Enter で onSubmit、Esc は onEscape（無ければ何もしない） */
function UrlInputs(props: {
  url: string;
  label: string;
  errors: UrlFieldErrors;
  onChange: (url: string, label: string) => void;
  onSubmit: () => void;
  onEscape?: () => void;
}): JSX.Element {
  const { url, label, errors, onChange, onSubmit, onEscape } = props;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') onSubmit();
    if (e.key === 'Escape') onEscape?.();
  };
  return (
    <div className="task-url-inputs">
      <input
        className="task-input"
        value={url}
        placeholder="https://…"
        aria-label="URL"
        onChange={(e) => onChange(e.target.value, label)}
        onKeyDown={onKeyDown}
      />
      {errors.url && <div className="memo-error">{errors.url}</div>}
      <input
        className="task-input"
        value={label}
        placeholder="ラベル（任意）"
        aria-label="ラベル"
        onChange={(e) => onChange(url, e.target.value)}
        onKeyDown={onKeyDown}
      />
      {errors.label && <div className="memo-error">{errors.label}</div>}
    </div>
  );
}

/** 関連リンクの 1 行。表示と編集の状態を行ごとに持つ */
function UrlRow(props: {
  item: TaskUrlRecord;
  onUpdate: (urlId: number, url: string, label: string) => Promise<LinkResult>;
  onRemove: (urlId: number) => void;
  /** main から返った、どの入力欄の誤りでもない失敗（関連リンクの欄の近くに出す） */
  onListError: (reason: string | null) => void;
  onError: (message: string) => void;
}): JSX.Element {
  const { item, onUpdate, onRemove, onListError, onError } = props;
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(item.url);
  const [label, setLabel] = useState(item.label);
  const [errors, setErrors] = useState<UrlFieldErrors>(NO_FIELD_ERRORS);

  const start = (): void => {
    setUrl(item.url);
    setLabel(item.label);
    setErrors(NO_FIELD_ERRORS);
    setEditing(true);
  };

  const save = (): void => {
    const parsed = parseTaskUrlInput(url, label);
    if (!parsed.ok) {
      setErrors(fieldErrors(parsed.field, parsed.reason));
      return;
    }
    onUpdate(item.id, url, label).then(
      (r) => {
        if (r.ok) {
          setEditing(false);
          setErrors(NO_FIELD_ERRORS);
          onListError(null);
        } else {
          setErrors(NO_FIELD_ERRORS);
          onListError(r.reason);
        }
      },
      () => onError(FAILED),
    );
  };

  if (editing) {
    return (
      <li className="task-url-row">
        <UrlInputs
          url={url}
          label={label}
          errors={errors}
          onChange={(u, l) => {
            setUrl(u);
            setLabel(l);
          }}
          onSubmit={save}
          onEscape={() => setEditing(false)}
        />
        <button type="button" className="link-btn" onClick={save}>
          保存
        </button>
        <button type="button" className="link-btn" onClick={() => setEditing(false)}>
          キャンセル
        </button>
      </li>
    );
  }
  return (
    <li className="task-url-row">
      <span className="task-url-text">
        <span className="task-url-name">{linkDisplayText(item.url, item.label)}</span>{' '}
        <span className="dep-title task-url-full">{item.url}</span>
      </span>
      <button type="button" className="link-btn" onClick={start}>
        編集
      </button>
      <button type="button" className="link-btn" onClick={() => onRemove(item.id)}>
        削除
      </button>
    </li>
  );
}

/** 関連リンクの一覧と追加欄 */
function UrlsEditor(props: {
  taskId: number;
  urls: TaskUrlRecord[];
  actions: TaskActions;
  onError: (message: string) => void;
}): JSX.Element {
  const { taskId, urls, actions, onError } = props;
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [errors, setErrors] = useState<UrlFieldErrors>(NO_FIELD_ERRORS);
  const [listError, setListError] = useState<string | null>(null);

  const adding = useRef(false);

  const add = (): void => {
    if (adding.current) return;
    const parsed = parseTaskUrlInput(url, label);
    if (!parsed.ok) {
      setErrors(fieldErrors(parsed.field, parsed.reason));
      return;
    }
    adding.current = true;
    actions
      .addUrl(taskId, url, label)
      .finally(() => {
        adding.current = false;
      })
      .then(
        (r) => {
          if (r.ok) {
            setUrl('');
            setLabel('');
            setErrors(NO_FIELD_ERRORS);
            setListError(null);
          } else {
            setListError(r.reason);
          }
        },
        () => onError(FAILED),
      );
  };

  const remove = (urlId: number): void => {
    actions.removeUrl(taskId, urlId).then(
      (r) => setListError(r.ok ? null : r.reason),
      () => onError(FAILED),
    );
  };

  return (
    <section className="editor-section">
      <h4 className="editor-label">関連リンク</h4>
      {urls.length > 0 && (
        <ul className="task-url-edit-list">
          {urls.map((u) => (
            <UrlRow
              key={u.id}
              item={u}
              onUpdate={(urlId, nextUrl, nextLabel) =>
                actions.updateUrl(taskId, urlId, nextUrl, nextLabel)
              }
              onRemove={remove}
              onListError={setListError}
              onError={onError}
            />
          ))}
        </ul>
      )}
      {urls.length >= MAX_TASK_URLS ? (
        <div className="note">{TASK_URL_LIMIT_REASON}</div>
      ) : (
        <div className="task-url-add">
          <UrlInputs
            url={url}
            label={label}
            errors={errors}
            onChange={(u, l) => {
              setUrl(u);
              setLabel(l);
            }}
            onSubmit={add}
          />
          <button type="button" className="link-btn" onClick={add}>
            追加
          </button>
        </div>
      )}
      {listError && <div className="memo-error">{listError}</div>}
    </section>
  );
}

/** 依存関係の選択肢のグループ。0 件なら出さない */
function DependencyOptions(props: { label: string; tasks: TaskDependency[] }): JSX.Element | null {
  if (props.tasks.length === 0) return null;
  return (
    <optgroup label={props.label}>
      {props.tasks.map((t) => (
        <option key={t.id} value={t.id}>
          {t.title}
        </option>
      ))}
    </optgroup>
  );
}

/** 依存関係（このタスクが待っている相手）の一覧と追加欄 */
function DependenciesEditor(props: {
  /** 最新のカード。ボードが更新されるたびに作り直されるので、選択肢を取り直すきっかけにする */
  card: Card;
  actions: TaskActions;
  onError: (message: string) => void;
}): JSX.Element {
  const { card, actions, onError } = props;
  const taskId = card.task.id;
  const dependencies = card.task.dependencies;
  // 選択肢の取得が終わるまでは null
  const [tasks, setTasks] = useState<TaskDependency[] | null>(null);
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState<string | null>(null);
  const adding = useRef(false);
  // 最後に自分で選んだ値。「追加」の応答を待つ間に選び直したかを見る
  const chosen = useRef('');

  useEffect(() => {
    // 後から始めた取得があれば、古い方の結果は捨てる
    let stale = false;
    actions.listDependencyCandidates().then(
      (next) => {
        if (!stale) setTasks(next);
      },
      () => {
        if (!stale) onError(FAILED);
      },
    );
    return () => {
      stale = true;
    };
  }, [card, actions, onError]);

  const choices = dependencyChoices(tasks ?? [], taskId, dependencies);
  // 選んでいた相手が選択肢から無くなったら、選択を捨てる（後で戻っても選ばれた状態にしない）
  if (
    tasks !== null &&
    selected !== '' &&
    ![...choices.open, ...choices.done].some((t) => String(t.id) === selected)
  ) {
    setSelected('');
  }

  const add = (): void => {
    if (selected === '' || adding.current) return;
    const sent = selected;
    chosen.current = sent;
    adding.current = true;
    actions
      .addDependency(taskId, Number(sent))
      .finally(() => {
        adding.current = false;
      })
      .then(
        (r) => {
          if (r.ok) {
            // 応答を待つ間に選び直した相手は残す
            setSelected((current) => (current === sent ? '' : current));
            setReason(null);
          } else if (chosen.current === sent) {
            setReason(r.reason);
          }
        },
        () => onError(FAILED),
      );
  };

  const remove = (dependsOnId: number): void => {
    actions.removeDependency(taskId, dependsOnId).then(
      (r) => setReason(r.ok ? null : r.reason),
      () => onError(FAILED),
    );
  };

  return (
    <section className="editor-section">
      <h4 className="editor-label">依存関係</h4>
      {dependencies.length > 0 && (
        <ul className="dependency-list">
          {dependencies.map((d) => (
            <li key={d.id} className="dependency-row">
              <span className="dependency-title">{d.title}</span>
              <span className="badge">{d.doneAt !== null ? '完了' : STAGE_LABEL[d.stage]}</span>
              <button type="button" className="link-btn" onClick={() => remove(d.id)}>
                外す
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="dependency-add">
        <select
          aria-label="待つ相手のタスク"
          value={selected}
          onChange={(e) => {
            chosen.current = e.target.value;
            setSelected(e.target.value);
            setReason(null);
          }}
        >
          <option value="">待つ相手のタスクを選ぶ</option>
          <DependencyOptions label="未完了" tasks={choices.open} />
          <DependencyOptions label="完了済み" tasks={choices.done} />
        </select>
        <button type="button" className="link-btn" disabled={selected === ''} onClick={add}>
          追加
        </button>
      </div>
      {reason && <div className="memo-error">{reason}</div>}
    </section>
  );
}

function isFormControl(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

interface TaskEditorProps {
  /** 最新のカード */
  card: Card;
  /** タスクがボードから消えて閉じるとき true。入力途中の値を保存しない（D17） */
  isDiscarded: () => boolean;
  actions: TaskActions;
  onClose: () => void;
  /** 閉じた後に返った保存の失敗を、ボードのトーストに出す */
  onToast: (message: string) => void;
}

/** タスクの編集ビュー（モーダル）。各項目は項目ごとにその場で保存する */
export function TaskEditor({
  card: shown,
  isDiscarded,
  actions,
  onClose,
  onToast,
}: TaskEditorProps): JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const downOnBackdrop = useRef(false);
  const modalRef = useRef<HTMLDivElement>(null);

  // 開いたらフォーカスをモーダルの枠に移す（入力欄だと、そのままの Esc で閉じなくなる。D18）
  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // モーダルの中のボタンが消える（「外す」「削除」など）とフォーカスが body に落ち、
  // モーダルの枠の onKeyDown では拾えなくなるので、document で拾う。入力欄での Esc では閉じない
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || isFormControl(e.target)) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const task = shown.task;
  const cardRepo = shown.repo ?? '';

  // 閉じた後に失敗が返ったときはモーダルの中に出せないので、トーストに出す（D16）
  const report = (message: string): void => {
    if (mounted.current) setError(message);
    else if (!isDiscarded()) onToast(message);
  };

  const unlink = (kind: 'issue' | 'pr'): void => {
    const p = kind === 'issue' ? actions.linkIssue(task.id, null) : actions.linkPr(task.id, null);
    p.then(
      (r) => setError(r.ok ? null : r.reason),
      () => setError(FAILED),
    );
  };

  const complete = (): void => {
    // 応答より先にボードの更新が届いてモーダルが外れていることがある。
    // その後に別タスクの編集ビューが開いていても閉じないよう、まだ表示されているときだけ閉じる
    actions.complete(task.id).then(
      () => {
        if (mounted.current) onClose();
      },
      () => setError(FAILED),
    );
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (downOnBackdrop.current && e.target === e.currentTarget) onClose();
        downOnBackdrop.current = false;
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="タスクの編集"
      >
        <header className="modal-head">
          <h2>タスクの編集</h2>
          <button type="button" className="link-btn" onClick={onClose}>
            閉じる
          </button>
        </header>

        <section className="editor-section">
          <h4 className="editor-label">タイトル</h4>
          <TitleField
            title={shown.title}
            isDiscarded={isDiscarded}
            onSave={(t) => actions.rename(task.id, t)}
            onError={report}
          />
        </section>

        <section className="editor-section">
          <label className="task-stage">
            ステージ{' '}
            <select
              value={shown.stage}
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
        </section>

        <section className="editor-section">
          <h4 className="editor-label">Issue / PR</h4>
          <div className="task-links">
            {task.issueRef ? (
              <div className="task-link">
                Issue{' '}
                {shown.url ? (
                  <a
                    href={shown.url}
                    onClick={(e) => {
                      e.preventDefault();
                      if (shown.url) void window.naniyaru.openExternal(shown.url);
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
        </section>

        <DependenciesEditor card={shown} actions={actions} onError={setError} />

        <UrlsEditor taskId={task.id} urls={task.urls} actions={actions} onError={setError} />

        <section className="editor-section">
          <h4 className="editor-label">メモ</h4>
          <MemoField
            memo={task.memo}
            isDiscarded={isDiscarded}
            onSave={(m) => actions.setMemo(task.id, m)}
            onError={report}
          />
        </section>

        {error && <div className="memo-error">{error}</div>}

        <footer className="modal-foot">
          <button type="button" className="link-btn task-complete" onClick={complete}>
            完了
          </button>
        </footer>
      </div>
    </div>
  );
}
