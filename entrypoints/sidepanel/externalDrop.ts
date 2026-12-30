/**
 * @module entrypoints/sidepanel/externalDrop
 * Validates and binds external HTTP(S) link drag-and-drop targets in the side panel,
 * ignoring internal tree drags and rejecting non-HTTP(S) schemes or prose text.
 */

export interface ExternalDropTarget {
  categoryKey?: string | null;
  subgroupId?: string | null;
}

export interface ParsedExternalLink {
  url: string;
  title?: string;
}

const EXTERNAL_DROP_OVER_CLASS = 'external-drop-over';
const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const internalDragPredicates = new Set<() => boolean>();

/**
 * Registers an internal drag predicate so external drop detection rejects active
 * internal drags without circular imports. Returns an unsubscribe function.
 */
export function registerInternalDragPredicate(predicate: () => boolean): () => void {
  internalDragPredicates.add(predicate);
  return () => {
    internalDragPredicates.delete(predicate);
  };
}

/** Returns `true` if any registered internal drag predicate is currently active. */
export function isAnyInternalDragActive(): boolean {
  for (const predicate of internalDragPredicates) {
    if (predicate()) return true;
  }
  return false;
}

function validateHttpUrl(raw: string): string | null {
  if (!raw || /\s/.test(raw) || !HTTP_URL_RE.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Extracts a strictly validated `http:` or `https:` URL from a drop DataTransfer.
 * Returns `null` if no DataTransfer is provided, an internal tree drag is active,
 * or the payload contains non-HTTP(S) schemes or multi-word prose.
 */
export function parseExternalDropData(dt: DataTransfer | null | undefined): ParsedExternalLink | null {
  if (!dt || isAnyInternalDragActive()) return null;

  const uriList = dt.getData('text/uri-list') ?? '';
  const firstCandidate = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('#'));

  if (firstCandidate !== undefined) {
    const url = validateHttpUrl(firstCandidate);
    return url ? { url } : null;
  }

  const plain = (dt.getData('text/plain') ?? '').trim();
  const url = validateHttpUrl(plain);
  return url ? { url } : null;
}

/**
 * Returns whether a `dragover` DataTransfer may represent an external link drag
 * (not an internal tree drag) based on advertised MIME types.
 */
export function isPotentialExternalDrag(dt: DataTransfer | null | undefined): boolean {
  if (!dt || isAnyInternalDragActive()) return false;
  const types = Array.from(dt.types ?? []);
  return types.includes('text/uri-list') || types.includes('text/plain');
}

/**
 * Binds `dragover`, `dragleave`, and `drop` handlers on `zone` to accept validated
 * external HTTP(S) links and invoke `onDrop`. Returns a cleanup function.
 */
export function bindExternalLinkDropZone(
  zone: HTMLElement,
  target: ExternalDropTarget,
  onDrop: (link: ParsedExternalLink, target: ExternalDropTarget) => void,
): () => void {
  const onDragOver = (event: DragEvent): void => {
    if (!isPotentialExternalDrag(event.dataTransfer)) {
      zone.classList.remove(EXTERNAL_DROP_OVER_CLASS);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    zone.classList.add(EXTERNAL_DROP_OVER_CLASS);
  };

  const onDragLeave = (event: DragEvent): void => {
    const related = event.relatedTarget as Node | null;
    if (!related || typeof zone.contains !== 'function' || !zone.contains(related)) {
      zone.classList.remove(EXTERNAL_DROP_OVER_CLASS);
    }
  };

  const onZoneDrop = (event: DragEvent): void => {
    zone.classList.remove(EXTERNAL_DROP_OVER_CLASS);
    const link = parseExternalDropData(event.dataTransfer);
    if (!link) {
      const types = Array.from(event.dataTransfer?.types ?? []);
      if (!isAnyInternalDragActive() && types.includes('text/uri-list')) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onDrop(link, target);
  };

  zone.addEventListener('dragover', onDragOver);
  zone.addEventListener('dragleave', onDragLeave);
  zone.addEventListener('drop', onZoneDrop);

  return () => {
    zone.classList.remove(EXTERNAL_DROP_OVER_CLASS);
    zone.removeEventListener('dragover', onDragOver);
    zone.removeEventListener('dragleave', onDragLeave);
    zone.removeEventListener('drop', onZoneDrop);
  };
}
