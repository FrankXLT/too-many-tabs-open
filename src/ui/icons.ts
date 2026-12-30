/**
 * Crisp 16x16 single-stroke SVG icon bank constructed purely via createElementNS.
 * All path coordinates stay within [1.25, 14.75] so 1.5px strokes never clip.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

type SvgPrimitive =
  | {
      readonly tag: 'path';
      readonly d: string;
      readonly strokeOpacity?: number;
      readonly strokeDasharray?: string;
    }
  | {
      readonly tag: 'circle';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly fill?: string;
      readonly stroke?: string;
    }
  | { readonly tag: 'ellipse'; readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }
  | {
      readonly tag: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx?: number;
      readonly fill?: string;
      readonly stroke?: string;
    };

const GEAR_OUTER_PATH =
  'M6.89 3.38L7.06 1.72A6.35 6.35 0 0 1 8.94 1.72L9.11 3.38' +
  'A4.75 4.75 0 0 1 11.45 4.73L12.97 4.05A6.35 6.35 0 0 1 13.91 5.67L12.55 6.65' +
  'A4.75 4.75 0 0 1 12.55 9.35L13.91 10.33A6.35 6.35 0 0 1 12.97 11.95L11.45 11.27' +
  'A4.75 4.75 0 0 1 9.11 12.62L8.94 14.28A6.35 6.35 0 0 1 7.06 14.28L6.89 12.62' +
  'A4.75 4.75 0 0 1 4.55 11.27L3.03 11.95A6.35 6.35 0 0 1 2.09 10.33L3.45 9.35' +
  'A4.75 4.75 0 0 1 3.45 6.65L2.09 5.67A6.35 6.35 0 0 1 3.03 4.05L4.55 4.73' +
  'A4.75 4.75 0 0 1 6.89 3.38Z';

function createIconSvg(primitives: readonly SvgPrimitive[], className?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (className) {
    svg.setAttribute('class', className);
  }

  for (const primitive of primitives) {
    const node = document.createElementNS(SVG_NS, primitive.tag);
    if (primitive.tag === 'path') {
      node.setAttribute('d', primitive.d);
      if (primitive.strokeOpacity !== undefined) {
        node.setAttribute('stroke-opacity', String(primitive.strokeOpacity));
      }
      if (primitive.strokeDasharray !== undefined) {
        node.setAttribute('stroke-dasharray', primitive.strokeDasharray);
      }
    } else if (primitive.tag === 'ellipse') {
      node.setAttribute('cx', String(primitive.cx));
      node.setAttribute('cy', String(primitive.cy));
      node.setAttribute('rx', String(primitive.rx));
      node.setAttribute('ry', String(primitive.ry));
    } else if (primitive.tag === 'rect') {
      node.setAttribute('x', String(primitive.x));
      node.setAttribute('y', String(primitive.y));
      node.setAttribute('width', String(primitive.width));
      node.setAttribute('height', String(primitive.height));
      if (primitive.rx !== undefined) {
        node.setAttribute('rx', String(primitive.rx));
      }
      if (primitive.fill !== undefined) {
        node.setAttribute('fill', primitive.fill);
      }
      if (primitive.stroke !== undefined) {
        node.setAttribute('stroke', primitive.stroke);
      }
    } else {
      node.setAttribute('cx', String(primitive.cx));
      node.setAttribute('cy', String(primitive.cy));
      node.setAttribute('r', String(primitive.r));
      if (primitive.fill !== undefined) {
        node.setAttribute('fill', primitive.fill);
      }
      if (primitive.stroke !== undefined) {
        node.setAttribute('stroke', primitive.stroke);
      }
    }
    svg.appendChild(node);
  }

  return svg;
}

/** Sideways left-to-right two-headed fork arrow representing Split into Intents. */
export function createSplitForkIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M1.5 8H6' },
      { tag: 'path', d: 'M6 8C8.25 8 8.25 4 10.5 4H13.5' },
      { tag: 'path', d: 'M6 8C8.25 8 8.25 12 10.5 12H13.5' },
      { tag: 'path', d: 'M11 2l2.5 2L11 6' },
      { tag: 'path', d: 'M11 10l2.5 2L11 14' },
    ],
    className,
  );
}

/** Bookmark ribbon paired with a top-right X representing Save and Close. */
export function createSaveCloseBookmarkIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M3 2.5h4a1 1 0 0 1 1 1v10l-3-2.5-3 2.5v-10a1 1 0 0 1 1-1z' },
      { tag: 'path', d: 'M10.5 2.5l3.5 3.5M14 2.5l-3.5 3.5' },
    ],
    className,
  );
}

/** Upward arrow paired with an X representing Dissolve Subgroup Up. */
export function createDissolveUpIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M5.25 13.25V3.25' },
      { tag: 'path', d: 'M2.5 6l2.75-2.75L8 6' },
      { tag: 'path', d: 'M10 6.75l3.5 3.5M13.5 6.75l-3.5 3.5' },
    ],
    className,
  );
}

/** Clean plain X icon for close/dismiss actions. */
export function createCloseXIcon(className?: string): SVGSVGElement {
  return createIconSvg([{ tag: 'path', d: 'M4 4l8 8M12 4l-8 8' }], className);
}

/** Right-pointing chevron (rotate via CSS when expanded). */
export function createChevronIcon(className?: string): SVGSVGElement {
  return createIconSvg([{ tag: 'path', d: 'M6 4l4 4-4 4' }], className);
}

/** Small downward caret for dropdown or sort affordances. */
export function createCaretDownIcon(className?: string): SVGSVGElement {
  return createIconSvg([{ tag: 'path', d: 'M4.5 6.25L8 9.75l3.5-3.5' }], className);
}

/** Curved back undo arrow. */
export function createUndoIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M4 6.5H10a3.5 3.5 0 1 1 0 7H8.5' },
      { tag: 'path', d: 'M6.5 4L3.75 6.5 6.5 9' },
    ],
    className,
  );
}

/** Crisp plus icon for add/create actions. */
export function createPlusIcon(className?: string): SVGSVGElement {
  return createIconSvg([{ tag: 'path', d: 'M8 3.25v9.5M3.25 8h9.5' }], className);
}

/** Minimal single-stroke 6-tooth settings gear with centered inner ring. */
export function createGearIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: GEAR_OUTER_PATH },
      { tag: 'circle', cx: 8, cy: 8, r: 2.1 },
    ],
    className,
  );
}

/** Left-pointing back navigation arrow. */
export function createBackArrowIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M12.5 8H3.5' },
      { tag: 'path', d: 'M7 4.5L3.5 8 7 11.5' },
    ],
    className,
  );
}

/** Magnifying glass search icon. */
export function createSearchIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'circle', cx: 7, cy: 7, r: 4.25 },
      { tag: 'path', d: 'M10.25 10.25L13.5 13.5' },
    ],
    className,
  );
}

/** Speaker icon with a single subtle sound wave arc. */
export function createAudioIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M3 6.5h2.25L8.25 4v8L5.25 9.5H3z' },
      { tag: 'path', d: 'M10.5 5.75a3.2 3.2 0 0 1 0 4.5' },
    ],
    className,
  );
}

/** Muted speaker icon with crisp diagonal mute slash. */
export function createMutedAudioIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M3 6.5h2.25L8.25 4v8L5.25 9.5H3z' },
      { tag: 'path', d: 'M10.25 6.25l3.5 3.5M13.75 6.25l-3.5 3.5' },
    ],
    className,
  );
}

/** Monochrome wireframe globe fallback icon replacing grey letter-circle avatars. */
export function createGlobeIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'circle', cx: 8, cy: 8, r: 5.5 },
      { tag: 'ellipse', cx: 8, cy: 8, rx: 2.4, ry: 5.5 },
      { tag: 'path', d: 'M2.75 8h10.5' },
    ],
    className,
  );
}

/** Edit pencil icon. */
export function createPencilIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [{ tag: 'path', d: 'M10.75 2.75l2.5 2.5-7.75 7.75H3v-2.5z' }],
    className,
  );
}

const DRAG_GRIP_XS = [5.5, 10.5] as const;
const DRAG_GRIP_YS = [3.5, 8, 12.5] as const;

/** Six-dot vertical drag grip icon (2 columns x 3 rows). */
export function createDragGripIcon(className?: string): SVGSVGElement {
  const dots: SvgPrimitive[] = DRAG_GRIP_YS.flatMap((cy) =>
    DRAG_GRIP_XS.map((cx) => ({
      tag: 'circle' as const,
      cx,
      cy,
      r: 0.9,
      fill: 'currentColor',
      stroke: 'none',
    })),
  );
  return createIconSvg(dots, className);
}

/** Tilted pushpin outline for pinning a domain rule to a category. */
export function createPinIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M9.75 2.25l4 4' },
      { tag: 'path', d: 'M10.25 2.75l-2.5 3-2.5.5 4.5 4.5.5-2.5 3-2.5' },
      { tag: 'path', d: 'M7.5 8.5L2.5 13.5' },
    ],
    className,
  );
}

/** Vertical smartphone outline with bottom home bar for Mobile Group actions. */
export function createMobilePhoneIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      {
        tag: 'path',
        d: 'M6 2h4a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 10 14H6a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 6 2z',
      },
      { tag: 'path', d: 'M6.75 11.75h2.5' },
    ],
    className,
  );
}

/** Subtle external window focus icon for cross-window tab jumping. */
export function createWindowSwitchIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'path', d: 'M7.5 3H4a1.5 1.5 0 0 0-1.5 1.5v7.5A1.5 1.5 0 0 0 4 13.5h7.5a1.5 1.5 0 0 0 1.5-1.5V8.5' },
      { tag: 'path', d: 'M9.5 2.5h4v4' },
      { tag: 'path', d: 'M13.5 2.5L7.75 8.25' },
    ],
    className,
  );
}

/** Clean bookmark ribbon outline icon. */
export function createBookmarkOutlineIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [{ tag: 'path', d: 'M5 2.25h6a1 1 0 0 1 1 1v10.5l-4-3-4 3V3.25a1 1 0 0 1 1-1z' }],
    className,
  );
}

/** Circle outline with a crisp left-pointing arrow for returning to Live Tabs. */
export function createCircleBackArrowIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      { tag: 'circle', cx: 8, cy: 8, r: 6.25 },
      { tag: 'path', d: 'M11.25 8H4.75' },
      { tag: 'path', d: 'M7.5 5.25L4.75 8l2.75 2.75' },
    ],
    className,
  );
}

/** Minimalist folder outline for Chrome Bookmarks Tree folder rows. */
export function createFolderIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      {
        tag: 'path',
        d: 'M2 4.25A1.25 1.25 0 0 1 3.25 3h3l1.5 2h5A1.25 1.25 0 0 1 14 6.25v5.5A1.25 1.25 0 0 1 12.75 13H3.25A1.25 1.25 0 0 1 2 11.75z',
      },
    ],
    className,
  );
}

/**
 * Monochrome browser window with top-toolbar band icon (`16x16` viewBox)
 * reflecting Bookmark Toolbar state: `'full'`, `'partial'`, or `'none'`.
 */
export function createToolbarWindowIcon(state: 'full' | 'partial' | 'none', className?: string): SVGSVGElement {
  const primitives: SvgPrimitive[] = [];

  if (state === 'full') {
    primitives.push({
      tag: 'rect',
      x: 1.75,
      y: 2.75,
      width: 12.5,
      height: 3.75,
      rx: 1.2,
      fill: 'currentColor',
      stroke: 'none',
    });
  } else if (state === 'partial') {
    primitives.push({
      tag: 'rect',
      x: 1.75,
      y: 2.75,
      width: 6.25,
      height: 3.75,
      rx: 1,
      fill: 'currentColor',
      stroke: 'none',
    });
  }

  primitives.push({
    tag: 'rect',
    x: 1.75,
    y: 2.75,
    width: 12.5,
    height: 10.5,
    rx: 1.75,
  });

  if (state === 'partial') {
    primitives.push({
      tag: 'path',
      d: 'M1.75 6.5h12.5',
      strokeOpacity: 0.6,
      strokeDasharray: '1.25 2.75',
    });
  } else {
    primitives.push({
      tag: 'path',
      d: 'M1.75 6.5h12.5',
    });
  }

  const svg = createIconSvg(primitives, className);
  svg.setAttribute('stroke-width', '1.4');
  return svg;
}

/** Compact folder outline with a right-pointing arrow entering, representing Move to category. */
export function createMoveToCategoryIcon(className?: string): SVGSVGElement {
  return createIconSvg(
    [
      {
        tag: 'path',
        d: 'M4.5 6V4a1.25 1.25 0 0 1 1.25-1.25h2.5L9.5 4.5h3.75A1.25 1.25 0 0 1 14.5 5.75V12a1.25 1.25 0 0 1-1.25 1.25h-7.5A1.25 1.25 0 0 1 4.5 12',
      },
      { tag: 'path', d: 'M1.5 9h7.75' },
      { tag: 'path', d: 'M7 6.75L9.25 9 7 11.25' },
    ],
    className,
  );
}
