import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import type { PageItem } from './model.js';
import { displaySize, type LoadedSource } from './pdf.js';
import { PageCanvas, type PageLink } from './PageCanvas.js';
import { toScreenRect, type Rect } from './textGeometry.js';

/** How pages are laid out: one scrolling column, one page at a time, or side by side in pairs (optionally with the cover alone). */
export type PageLayout = 'continuous' | 'single' | 'two' | 'two-cover';

/** The rows of the layout: page indexes shown side by side. */
export function layoutRows(count: number, layout: PageLayout): number[][] {
  const all = Array.from({ length: count }, (_, i) => i);
  if (layout === 'continuous' || layout === 'single') return all.map((i) => [i]);
  const rows: number[][] = [];
  let i = 0;
  if (layout === 'two-cover' && count) { rows.push([0]); i = 1; }
  for (; i < count; i += 2) rows.push(i + 1 < count ? [i, i + 1] : [i]);
  return rows;
}

/** Highlights to draw per page id, in PDF user space of that page's source. */
export type Highlights = Map<string, Array<{ rect: Rect; active: boolean }>>;

export interface ViewerHandle {
  scrollToPage(index: number): void;
  /** scroll so a rectangle (PDF user space) on a page is centred in view */
  scrollToRect(index: number, rect: Rect): void;
  /** inner size available for pages, used by fit-width / fit-page */
  viewportSize(): { width: number; height: number };
}

interface Props {
  pages: PageItem[];
  loaded: LoadedSource[];
  scale: number;
  onCurrentPage(index: number): void;
  onResize(): void;
  highlights?: Highlights;
  onLink?(link: PageLink, fromPage: number): void;
  /** extra layer drawn over each page (pending edits, drawing tools), in full-page CSS pixels */
  overlay?(args: { item: PageItem; index: number; view: number[]; rotation: number; scale: number; width: number; height: number }): ReactNode;
  /** page layout (default: one continuous column) */
  layout?: PageLayout;
  /** the current page, which single-page view shows */
  current?: number;
}

/** Absolute rotation and visible box needed to place things on a page item. */
export function placement(item: PageItem, loaded: LoadedSource[]): { rotation: number; view: number[] } {
  if (item.kind === 'blank') return { rotation: item.rotate, view: [0, 0, item.width, item.height] };
  const g = loaded[item.source]?.pages[item.page];
  return { rotation: ((g?.rotate ?? 0) + item.rotate) % 360, view: g?.view ?? [0, 0, 612, 792] };
}

export const GAP = 16;
const PAD = 24;

/** Displayed size at scale 1 of the visible part of a page (its crop, if any). */
export function itemSize(item: PageItem, loaded: LoadedSource[]) {
  if (item.kind === 'page' && item.crop) {
    const { rotation } = placement(item, loaded);
    return rotation % 180 === 0 ? { width: item.crop.width, height: item.crop.height } : { width: item.crop.height, height: item.crop.width };
  }
  return fullSize(item, loaded);
}

/** Displayed size at scale 1 of the whole page, ignoring a user crop. */
export function fullSize(item: PageItem, loaded: LoadedSource[]) {
  if (item.kind === 'blank') return displaySize({ width: item.width, height: item.height }, item.rotate);
  const g = loaded[item.source]?.pages[item.page];
  return g ? displaySize(g, item.rotate) : { width: 612, height: 792 };
}

/** The css-pixel window of a cropped page within its full rendering, or undefined. */
export function clipFor(item: PageItem, loaded: LoadedSource[], scale: number) {
  if (item.kind !== 'page' || !item.crop) return undefined;
  const { rotation, view } = placement(item, loaded);
  const r = toScreenRect(item.crop, view, rotation, scale);
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

export const Viewer = forwardRef<ViewerHandle, Props>(function Viewer({ pages, loaded, scale, onCurrentPage, onResize, highlights, onLink, overlay, layout = 'continuous', current = 0 }, ref) {
  const single = layout === 'single';
  /** in single-page view a scroll request for another page first turns to it, then scrolls once it is drawn */
  const pendingScroll = useRef<(() => void) | null>(null);
  useEffect(() => { const f = pendingScroll.current; pendingScroll.current = null; if (f) requestAnimationFrame(f); });
  const scroller = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const pageEls = useRef(new Map<string, HTMLDivElement>());

  useImperativeHandle(ref, () => ({
    scrollToPage(index) {
      if (single) { onCurrentPage(Math.max(0, Math.min(pages.length - 1, index))); scroller.current?.scrollTo({ top: 0 }); return; }
      const item = pages[index];
      const el = item && pageEls.current.get(item.id);
      if (el && scroller.current) scroller.current.scrollTo({ top: el.offsetTop - PAD / 2 });
    },
    scrollToRect(index, rect) {
      if (single && index !== current) { pendingScroll.current = () => this.scrollToRect(index, rect); onCurrentPage(index); return; }
      const item = pages[index];
      const el = item && pageEls.current.get(item.id);
      const sc = scroller.current;
      if (!el || !sc || !item) return;
      const { rotation, view } = placement(item, loaded);
      const r = toScreenRect(rect, view, rotation, scale);
      const clip = clipFor(item, loaded, scale);
      if (clip) { r.x -= clip.x; r.y -= clip.y; }
      sc.scrollTo({
        top: el.offsetTop + r.y + r.height / 2 - sc.clientHeight / 2,
        left: Math.max(0, el.offsetLeft + r.x + r.width / 2 - sc.clientWidth / 2),
      });
    },
    viewportSize() {
      const el = scroller.current;
      return el ? { width: el.clientWidth - PAD * 2, height: el.clientHeight - PAD * 2 } : { width: 800, height: 600 };
    },
  }), [pages, loaded, scale, single, current, onCurrentPage]);

  const reportCurrent = useCallback(() => {
    const el = scroller.current;
    if (!el || single) return; // single-page view: the current page is chosen, not scrolled to
    const probe = el.scrollTop + el.clientHeight * 0.35;
    let current = 0;
    pages.forEach((p, i) => { const pe = pageEls.current.get(p.id); if (pe && pe.offsetTop <= probe) current = i; });
    onCurrentPage(current);
  }, [pages, onCurrentPage, single]);

  // single-page view: Page Up/Down and the arrow keys (outside text fields) turn pages
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!single || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
    const el = scroller.current;
    const atTop = !el || el.scrollTop <= 0, atBottom = !el || el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    const next = e.key === 'PageDown' || (e.key === 'ArrowRight') || (e.key === 'ArrowDown' && atBottom);
    const prev = e.key === 'PageUp' || (e.key === 'ArrowLeft') || (e.key === 'ArrowUp' && atTop);
    if (next && current < pages.length - 1) { e.preventDefault(); onCurrentPage(current + 1); el?.scrollTo({ top: 0 }); }
    else if (prev && current > 0) { e.preventDefault(); onCurrentPage(current - 1); el?.scrollTo({ top: 0 }); }
  };
  const rows = single ? (pages[current] ? [[current]] : []) : layoutRows(pages.length, layout);

  useEffect(() => { reportCurrent(); }, [reportCurrent, scale]);

  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => onResizeRef.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      className="viewer"
      ref={(el) => { scroller.current = el; setRoot(el); }}
      onScroll={reportCurrent}
      onKeyDown={onKeyDown}
      tabIndex={0}
      aria-label="Document pages"
      style={{ padding: PAD, gap: GAP }}
    >
      {rows.map((row) => (
      <div key={row.map((i) => pages[i]!.id).join('+')} className={row.length > 1 || layout.startsWith('two') ? 'viewer-row spread' : 'viewer-row'} style={{ gap: GAP }}>
      {row.map((i) => {
        const item = pages[i]!;
        const size = fullSize(item, loaded);
        const w = Math.round(size.width * scale), h = Math.round(size.height * scale);
        const src = item.kind === 'page' ? loaded[item.source] : undefined;
        const { rotation, view } = placement(item, loaded);
        const clip = clipFor(item, loaded, scale);
        const marks = highlights?.get(item.id);
        return (
          <div
            key={item.id}
            className="viewer-page"
            data-page-id={item.id}
            ref={(el) => { if (el) pageEls.current.set(item.id, el); else pageEls.current.delete(item.id); }}
            aria-label={`Page ${i + 1}`}
          >
            <PageCanvas
              doc={src?.doc ?? null}
              pageIndex={item.kind === 'page' ? item.page : 0}
              rotation={rotation}
              scale={scale}
              width={w}
              height={h}
              textLayer
              root={root}
              onLink={onLink ? (l) => onLink(l, i) : undefined}
              clip={clip}
            >
              {marks?.map((m, k) => {
                const r = toScreenRect(m.rect, view, rotation, scale);
                return <div key={k} className={`hit${m.active ? ' active' : ''}`} style={{ left: r.x, top: r.y, width: r.width, height: r.height }} />;
              })}
              {overlay?.({ item, index: i, view, rotation, scale, width: w, height: h })}
            </PageCanvas>
          </div>
        );
      })}
      </div>
      ))}
    </div>
  );
});
