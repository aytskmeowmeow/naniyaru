import type { JSX } from 'react';
import type {
  BlockerPlace,
  BlockerView,
  Card,
  CiState,
  IssueKey,
  MergeableState,
  PrView,
  ReviewState,
} from '../../shared/types';
import { STAGE_LABEL } from '../../shared/types';
import { Memo } from './Memo';

function placeLabel(place: BlockerPlace): string {
  switch (place) {
    case 'closed':
      return '完了';
    case 'external':
      return 'ボード外 (open)';
    case 'unknown':
      return '状態不明';
    default:
      return STAGE_LABEL[place];
  }
}

const CI_LABEL: Record<CiState, string> = {
  SUCCESS: 'CI ✓',
  FAILURE: 'CI ✗',
  PENDING: 'CI 実行中',
  NONE: 'CI なし',
};
const REVIEW_LABEL: Record<ReviewState, string> = {
  APPROVED: '承認済み',
  CHANGES_REQUESTED: '変更要求',
  REVIEW_REQUIRED: 'レビュー待ち',
  NONE: 'レビューなし',
};
const MERGEABLE_LABEL: Record<MergeableState, string> = {
  MERGEABLE: 'コンフリクトなし',
  CONFLICTING: 'コンフリクトあり',
  UNKNOWN: 'コンフリクト判定中',
};

function refLabel(ref: { repo: string; number: number }, cardRepo: string): string {
  return ref.repo === cardRepo ? `#${ref.number}` : `${ref.repo}#${ref.number}`;
}

interface CardViewProps {
  card: Card;
  memo: string;
  highlighted: boolean;
  onJump: (target: BlockerView) => void;
  onSaveMemo: (memo: string) => Promise<void>;
  registerRef: (key: IssueKey, el: HTMLElement | null) => void;
}

function PrRow({ pr, cardRepo }: { pr: PrView; cardRepo: string }): JSX.Element {
  return (
    <div className={`pr ${pr.ready ? 'pr-ready' : ''}`}>
      <a
        href={pr.url}
        onClick={(e) => {
          e.preventDefault();
          void window.naniyaru.openExternal(pr.url);
        }}
      >
        PR {refLabel(pr, cardRepo)}
      </a>
      {pr.ready && <span className="badge badge-ok">マージ可能</span>}
      <span
        className={`badge ${pr.ci === 'SUCCESS' ? 'badge-ok' : pr.ci === 'FAILURE' ? 'badge-ng' : ''}`}
      >
        {CI_LABEL[pr.ci]}
      </span>
      <span
        className={`badge ${pr.review === 'APPROVED' ? 'badge-ok' : pr.review === 'CHANGES_REQUESTED' ? 'badge-ng' : ''}`}
      >
        {REVIEW_LABEL[pr.review]}
      </span>
      <span
        className={`badge ${pr.mergeable === 'MERGEABLE' ? 'badge-ok' : pr.mergeable === 'CONFLICTING' ? 'badge-ng' : ''}`}
      >
        {MERGEABLE_LABEL[pr.mergeable]}
      </span>
    </div>
  );
}

export function CardView(props: CardViewProps): JSX.Element {
  const { card, memo, highlighted, onJump, onSaveMemo, registerRef } = props;
  return (
    <article
      ref={(el) => registerRef(card.key, el)}
      className={`card ${highlighted ? 'card-highlight' : ''} ${card.prs.some((p) => p.ready) ? 'card-mergeable' : ''}`}
    >
      <header className="card-head">
        <a
          className="card-num"
          href={card.url}
          onClick={(e) => {
            e.preventDefault();
            void window.naniyaru.openExternal(card.url);
          }}
        >
          {card.repo}#{card.number}
        </a>
        {memo !== '' && (
          <span className="memo-icon" title="メモあり">
            📝
          </span>
        )}
      </header>
      <h3 className="card-title">{card.title}</h3>

      {card.inCycle && (
        <div className="warn">⚠ 循環依存があります。blocked by の関係を見直してください。</div>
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
                  {refLabel(b, card.repo)}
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
                {refLabel(b, card.repo)}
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
            <PrRow key={`${pr.repo}#${pr.number}`} pr={pr} cardRepo={card.repo} />
          ))}
        </section>
      )}

      <Memo value={memo} onSave={onSaveMemo} />
    </article>
  );
}
