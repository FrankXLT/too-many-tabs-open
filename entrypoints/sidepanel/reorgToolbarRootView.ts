import type { ReorgProposalBookmark, RetainedToolbarItem } from '../../src/models/wave5Types';

function getSafeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function renderRetainedRow(
  item: RetainedToolbarItem,
  onFileItem: (bookmarkId: string) => void,
): HTMLLIElement {
  const row = createEl('li', 'bm-reorg-retained-row');
  row.dataset.bookmarkId = item.bookmarkId;

  const host = getSafeHostname(item.url);
  const titleText = item.title.trim() || host || item.url || 'Untitled';
  const info = createEl('div', 'bm-reorg-retained-info');
  const titleEl = createEl('span', 'bm-reorg-retained-item-title', titleText);
  titleEl.title = host ? `${titleText} — ${host}` : titleText;
  info.appendChild(titleEl);

  const reason = item.reason.trim();
  const subtitleParts = [host, reason].filter((part) => part.length > 0);
  if (subtitleParts.length > 0) {
    const subtitleText = subtitleParts.join(' · ');
    const subtitleEl = createEl('span', 'bm-reorg-retained-subtitle', subtitleText);
    subtitleEl.title = subtitleText;
    info.appendChild(subtitleEl);
  }

  const fileBtn = createEl('button', 'bm-reorg-inline-action', 'File');
  fileBtn.type = 'button';
  fileBtn.dataset.action = 'file-root-item';
  fileBtn.dataset.bookmarkId = item.bookmarkId;
  fileBtn.title = 'Move into proposed category';
  fileBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    onFileItem(item.bookmarkId);
  });

  row.append(info, fileBtn);
  return row;
}

/**
 * Renders the flat CR2023 Quiet UI section listing loose Bookmarks Bar root
 * items kept out of folders during bookmark reorganization dry-run previews.
 */
export function renderKeptOnToolbarRootSection(
  items: ReadonlyArray<RetainedToolbarItem>,
  onFileItem: (bookmarkId: string) => void,
): HTMLElement {
  const section = createEl('section', 'bm-reorg-retained-section');
  section.dataset.testid = 'kept-toolbar-root';
  section.setAttribute('aria-label', 'Kept on Toolbar Root');

  const header = createEl('div', 'bm-reorg-retained-header');
  const title = createEl('span', 'bm-reorg-retained-title', 'Kept on Toolbar Root');
  const count = createEl('span', 'bm-reorg-retained-count', String(items.length));
  header.append(title, count);

  const list = createEl('ul', 'bm-reorg-retained-list');
  for (const item of items) {
    list.appendChild(renderRetainedRow(item, onFileItem));
  }

  section.append(header, list);
  return section;
}

/**
 * Appends a subtle neutral root badge and 1-click "Keep on bar" override button
 * to dry-run bookmark rows that originated directly on the Bookmarks Bar root.
 */
export function decorateToolbarRootBookmarkRow(
  row: HTMLElement,
  bookmark: ReorgProposalBookmark,
  onKeepOnBar: (bookmarkId: string) => void,
): void {
  if (bookmark.originToolbarRoot !== true) return;
  if (row.querySelector('[data-action="keep-on-bar"]')) return;

  const badge = createEl('span', 'bm-reorg-root-badge', 'Toolbar root');
  const keepBtn = createEl('button', 'bm-reorg-inline-action', 'Keep on bar');
  keepBtn.type = 'button';
  keepBtn.dataset.action = 'keep-on-bar';
  keepBtn.dataset.bookmarkId = bookmark.bookmarkId;
  keepBtn.title = 'Keep on Bookmarks Bar root';
  keepBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    onKeepOnBar(bookmark.bookmarkId);
  });

  row.append(badge, keepBtn);
}
