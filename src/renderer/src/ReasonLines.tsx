import type { JSX } from 'react';
import { splitReasonLines } from '../../shared/projectForm';

/** 改行区切りの拒否理由を 1 行ずつ出す */
export function ReasonLines({ reason }: { reason: string }): JSX.Element {
  return (
    <div className="form-error" role="alert">
      {splitReasonLines(reason).map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </div>
  );
}
