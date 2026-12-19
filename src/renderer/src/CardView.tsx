import type { JSX } from 'react';
import type { BlockerPlace, BlockerView, Card, IssueKey } from '../../shared/types';
import { STAGE_LABEL } from '../../shared/types';
import { isCardMergeable } from '../../shared/task';
import { Memo } from './Memo';
import { PrRow, refLabel } from './PrRow';
import { TaskSection, type TaskActions } from './TaskSection';

function placeLabel(place: BlockerPlace): string {
  switch (place) {
    case 'closed':
      return '完了';
    case 'external':
      return 'open';
    case 'offBoard':
      return 'ボード外';
    case 'unknown':
      return '状態不明';
    default:
      return STAGE_LABEL[place];
  }
}

interface CardViewProps {
  card: Card;
  memo: string;
  highlighted: boolean;
  actions: TaskActions;
  onJump: (target: BlockerView) => void;
  onSaveMemo: (memo: string) => Promise<void>;
  registerRef: (key: IssueKey, el: HTMLElement | null) => void;
}

export function CardView(props: CardViewProps): JSX.Element {
  const { card, memo, highlighted, actions, onJump, onSaveMemo, registerRef } = props;
  const cardRepo = card.repo ?? '';
  const cardUrl = card.url;
  return (
    <article
      ref={(el) => {
        registerRef(card.key, el);
        for (const k of card.aliasKeys) registerRef(k, el);
      }}
      className={`card ${highlighted ? 'card-highlight' : ''} ${isCardMergeable(card) ? 'card-mergeable' : ''}`}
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
          <span className="card-num">{card.task ? 'タスク' : ''}</span>
        )}
        {memo !== '' && (
          <span className="memo-icon" title="メモあり">
            📝
          </span>
        )}
      </header>
      {card.task ? (
        <TaskSection card={card} task={card.task} actions={actions} />
      ) : (
        <h3 className="card-title">{card.title}</h3>
      )}

      {card.inCycle && (
        <div className="warn">⚠ 循環依存があります。blocked by の関係を見直してください。</div>
      )}
      {card.openBlockers.some((b) => b.place === 'offBoard') && (
        <div className="warn">⚠ ボード外のブロッカーがあります。</div>
      )}
      {card.depSource === 'body' && (
        <div className="note">依存関係は本文の「Blocked by」行から取得</div>
      )}

      {card.assignees.length > 0 && <div className="meta">担当: {card.assignees.join(', ')}</div>}

      {card.openBlockers.length > 0 && (
        <section className="deps">
          <div className="deps-title">ブロッカー</div>
          <ul>
            {card.openBlockers.map((b) => (
              <li key={b.key}>
                <button type="button" className="dep-link" onClick={() => onJump(b)}>
                  {refLabel(b, cardRepo)}
                </button>{' '}
                <span className="dep-title">{b.title ?? ''}</span>{' '}
                <span className="badge">{placeLabel(b.place)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {card.blocking.length > 0 && (
        <section className="deps">
          <div className="deps-title">このIssueが待たせているタスク</div>
          <div className="dep-inline">
            {card.blocking.map((b) => (
              <button
                key={b.key}
                type="button"
                className="dep-link"
                title={b.title ?? ''}
                onClick={() => onJump(b)}
              >
                {refLabel(b, cardRepo)}
              </button>
            ))}
          </div>
        </section>
      )}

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

      <Memo value={memo} onSave={onSaveMemo} />
    </article>
  );
}
