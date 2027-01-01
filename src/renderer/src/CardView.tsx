import { useRef, type JSX } from 'react';
import type { Card, IssueKey, TaskUrlRecord } from '../../shared/types';
import { isCardMergeable } from '../../shared/task';
import { linkDisplayText } from '../../shared/taskUrl';
import { dragMime, WINDOW_DRAG_ID } from './dragStage';
import { MemoView } from './Memo';
import { PrRow } from './PrRow';
import { TaskSection } from './TaskSection';

interface CardViewProps {
  card: Card;
  memo: string;
  highlighted: boolean;
  dragging: boolean;
  onEdit: () => void;
  onDragStart: (card: Card) => void;
  onDragEnd: () => void;
  registerRef: (key: IssueKey, el: HTMLElement | null) => void;
}

/** 関連リンクの一覧。追加順に 1 行ずつ。0 件なら出さない */
function TaskUrlList({ urls }: { urls: TaskUrlRecord[] }): JSX.Element | null {
  if (urls.length === 0) return null;
  return (
    <ul className="task-urls">
      {urls.map((u) => (
        <li key={u.id}>
          <a
            href={u.url}
            title={u.url}
            onClick={(e) => {
              e.preventDefault();
              void window.naniyaru.openExternal(u.url);
            }}
          >
            {linkDisplayText(u.url, u.label)}
          </a>
        </li>
      ))}
    </ul>
  );
}

export function CardView(props: CardViewProps): JSX.Element {
  const { card, memo, highlighted, dragging, onEdit, onDragStart, onDragEnd, registerRef } = props;
  // 掴み始めがリンク・ボタンか。dragstart の target はカード自身になるので pointerdown で覚える（D9）
  const grabbedInteractive = useRef(false);
  const cardRepo = card.repo ?? '';
  const cardUrl = card.url;
  return (
    <article
      ref={(el) => {
        registerRef(card.key, el);
        for (const k of card.aliasKeys) registerRef(k, el);
      }}
      className={`card ${highlighted ? 'card-highlight' : ''} ${card.blocked ? 'card-blocked' : isCardMergeable(card) ? 'card-mergeable' : ''} ${dragging ? 'card-dragging' : ''}`}
      draggable
      onPointerDown={(e) => {
        grabbedInteractive.current =
          e.target instanceof Element && e.target.closest('a, button') !== null;
      }}
      onDragStart={(e) => {
        if (grabbedInteractive.current) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.setData(dragMime(WINDOW_DRAG_ID), String(card.task.id));
        e.dataTransfer.effectAllowed = 'move';
        onDragStart(card);
      }}
      onDragEnd={onDragEnd}
    >
      <header className="card-head">
        {card.repo !== null && cardUrl !== null ? (
          <a
            className="card-num"
            href={cardUrl}
            onClick={(e) => {
              e.preventDefault();
              void window.naniyaru.openExternal(cardUrl);
            }}
          >
            {card.repo}#{card.number}
          </a>
        ) : (
          <span className="card-num">タスク</span>
        )}
        <span className="card-head-actions">
          {card.blocked && <span className="badge">ブロック中</span>}
          {memo !== '' && (
            <span className="memo-icon" title="メモあり">
              📝
            </span>
          )}
          <button
            type="button"
            className="link-btn"
            data-edit-task-id={card.task.id}
            onClick={onEdit}
          >
            編集
          </button>
        </span>
      </header>
      <TaskSection card={card} task={card.task} />
      {card.assignees.length > 0 && <div className="meta">担当: {card.assignees.join(', ')}</div>}

      {card.prs.length > 0 && (
        <section className="prs">
          {card.goal && (
            <div className="goal">
              <div className="deps-title">ゴール</div>
              <div className="goal-body">{card.goal}</div>
            </div>
          )}
          {card.prs.map((pr) => (
            <PrRow key={`${pr.repo}#${pr.number}`} pr={pr} cardRepo={cardRepo} />
          ))}
        </section>
      )}

      <TaskUrlList urls={card.task.urls} />

      <MemoView value={memo} />
    </article>
  );
}
