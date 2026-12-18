import type { JSX } from 'react';
import { isAllowedExternalUrl, splitLinks } from '../../shared/parse';

/** テキスト中の https:// URL だけをリンクにする。開くのは main 側の shell.openExternal */
export function Linkified({ text }: { text: string }): JSX.Element {
  return (
    <>
      {splitLinks(text).map((seg, i) =>
        seg.kind === 'link' && isAllowedExternalUrl(seg.url) ? (
          <a
            key={i}
            href={seg.url}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void window.naniyaru.openExternal(seg.url);
            }}
          >
            {seg.url}
          </a>
        ) : (
          <span key={i}>{seg.kind === 'link' ? seg.url : seg.text}</span>
        ),
      )}
    </>
  );
}
