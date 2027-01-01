import type { JSX } from 'react';
import type { CiState, MergeableState, PrState, PrView, ReviewState } from '../../shared/types';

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

export function refLabel(ref: { repo: string; number: number }, cardRepo: string): string {
  return ref.repo === cardRepo ? `#${ref.number}` : `${ref.repo}#${ref.number}`;
}

interface PrRowProps {
  pr: PrView;
  cardRepo: string;
  /** 紐づけ PR の状態。merged / closed のときはバッジだけ出す */
  state?: PrState;
  onUnlink?: () => void;
}

export function PrRow({ pr, cardRepo, state = 'OPEN', onUnlink }: PrRowProps): JSX.Element {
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
      {state === 'MERGED' && <span className="badge badge-ok">merged</span>}
      {state === 'CLOSED' && <span className="badge badge-ng">closed</span>}
      {state === 'OPEN' && (
        <>
          {/* badge-mergeable は、ブロック中のカードでグレーにするための目印 */}
          {pr.ready && <span className="badge badge-ok badge-mergeable">マージ可能</span>}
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
        </>
      )}
      {onUnlink && (
        <button type="button" className="link-btn" onClick={onUnlink}>
          外す
        </button>
      )}
    </div>
  );
}
