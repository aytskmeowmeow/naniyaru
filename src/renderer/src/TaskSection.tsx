import type { JSX } from 'react';
import { completionNotice } from '../../shared/task';
import type { Card, IssueRef, TaskView } from '../../shared/types';
import { STAGE_LABEL } from '../../shared/types';
import { PrRow, refLabel } from './PrRow';

function refText(ref: IssueRef): string {
  return `${ref.repo}#${ref.number}`;
}

interface TaskSectionProps {
  card: Card;
  task: TaskView;
}

/** タスクカードの中に出す、タスク固有の部分（タイトル・警告・紐づけの表示）。表示だけで、操作は編集ビューで行う */
export function TaskSection({ card, task }: TaskSectionProps): JSX.Element {
  const cardRepo = card.repo ?? '';
  const hasLinks = task.issueRef !== null || task.prRef !== null;
  const notice = completionNotice(card.stage, task.completable);

  return (
    <div className="task">
      <h3 className="card-title task-title">{card.title}</h3>

      {task.unknown && <div className="warn">状態を取得できません</div>}
      {task.conflict && task.computedStage && (
        <div className="warn">⚠ GitHub の状況では「{STAGE_LABEL[task.computedStage]}」です</div>
      )}
      {notice && <div className="note task-completable">{notice}</div>}

      {hasLinks && (
        <div className="task-links">
          {task.issueRef && (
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
            </div>
          )}

          {task.prRef &&
            (task.pr ? (
              <PrRow pr={task.pr} cardRepo={cardRepo} state={task.pr.state} />
            ) : (
              <div className="task-link">
                PR {refLabel(task.prRef, cardRepo)} <span className="badge">状態不明</span>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
