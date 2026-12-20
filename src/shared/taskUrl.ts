/** 1 タスクあたりの関連リンクの上限（D1） */
export const MAX_TASK_URLS = 5;
/** URL の上限（前後の空白を除いた後の文字数。D9） */
export const MAX_TASK_URL_LENGTH = 2000;
/** ラベルの上限（前後の空白を除いた後の文字数。D10） */
export const MAX_TASK_URL_LABEL_LENGTH = 100;

export const TASK_URL_INVALID_REASON = 'https:// で始まる URL を入力してください';
export const TASK_URL_TOO_LONG_REASON = `URL は ${MAX_TASK_URL_LENGTH.toLocaleString('en-US')} 文字までです`;
export const TASK_URL_LABEL_TOO_LONG_REASON = `ラベルは ${MAX_TASK_URL_LABEL_LENGTH} 文字までです`;
export const TASK_URL_LIMIT_REASON = `関連リンクは ${MAX_TASK_URLS} 件までです`;

export type TaskUrlInputResult =
  { ok: true; url: string; label: string } | { ok: false; field: 'url' | 'label'; reason: string };

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 関連リンクの入力の判定。保存するのは前後の空白を除いただけの文字列（正規化はしない）。
 * URL とラベルの両方が不正なら URL を先に返す
 */
export function parseTaskUrlInput(url: string, label: string): TaskUrlInputResult {
  const trimmedUrl = url.trim();
  const trimmedLabel = label.trim();
  if (!isHttpsUrl(trimmedUrl)) {
    return { ok: false, field: 'url', reason: TASK_URL_INVALID_REASON };
  }
  if (trimmedUrl.length > MAX_TASK_URL_LENGTH) {
    return { ok: false, field: 'url', reason: TASK_URL_TOO_LONG_REASON };
  }
  if (trimmedLabel.length > MAX_TASK_URL_LABEL_LENGTH) {
    return { ok: false, field: 'label', reason: TASK_URL_LABEL_TOO_LONG_REASON };
  }
  return { ok: true, url: trimmedUrl, label: trimmedLabel };
}

/** カードに出す文字。ラベルが空でなければラベル、空なら URL のホスト名（ポートなし・小文字） */
export function linkDisplayText(url: string, label: string): string {
  if (label !== '') return label;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
