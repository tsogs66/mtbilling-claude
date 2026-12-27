import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Info, X } from 'lucide-react';
import { registerNativeSheet } from '../lib/nativeShell';

const MD_MQ = '(min-width: 768px)';
const VIEW_PAD = 8;
const POPOVER_GAP = 6;
const POPOVER_WIDTH = 320;

function isDesktopViewport() {
  return typeof window !== 'undefined' && window.matchMedia(MD_MQ).matches;
}

function clampPopover(anchor: DOMRect, pop: { width: number; height: number }) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(POPOVER_WIDTH, vw - VIEW_PAD * 2);
  const height = pop.height || 160;

  let top = anchor.bottom + POPOVER_GAP;
  if (top + height > vh - VIEW_PAD) {
    const above = anchor.top - POPOVER_GAP - height;
    top = above >= VIEW_PAD ? above : Math.max(VIEW_PAD, vh - VIEW_PAD - height);
  }

  let left = anchor.left;
  if (left + width > vw - VIEW_PAD) left = vw - VIEW_PAD - width;
  if (left < VIEW_PAD) left = VIEW_PAD;

  return { top, left, width };
}

export function InfoButton({
  title,
  children,
  helpTopic,
  label,
  className = '',
}: {
  title?: string;
  children: ReactNode;
  helpTopic?: string;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [desktop, setDesktop] = useState(isDesktopViewport);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: POPOVER_WIDTH });
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const ariaLabel = label || title || 'More information';
  const heading = title || 'Information';

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const mq = window.matchMedia(MD_MQ);
    const onChange = () => setDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!open || desktop) {
      registerNativeSheet(false, () => {});
      return;
    }
    registerNativeSheet(true, close);
    return () => registerNativeSheet(false, () => {});
  }, [open, desktop, close]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  useEffect(() => {
    if (!open || desktop) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open, desktop]);

  useEffect(() => {
    if (!open || !desktop) return;
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || popRef.current?.contains(t)) return;
      close();
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open, desktop, close]);

  const place = useCallback(() => {
    const btn = btnRef.current;
    const pop = popRef.current;
    if (!btn) return;
    const next = clampPopover(btn.getBoundingClientRect(), {
      width: pop?.offsetWidth || POPOVER_WIDTH,
      height: pop?.offsetHeight || 160,
    });
    setCoords((prev) =>
      prev.top === next.top && prev.left === next.left && prev.width === next.width ? prev : next
    );
  }, []);

  useLayoutEffect(() => {
    if (!open || !desktop) return;
    place();
  }, [open, desktop, place, children, title, helpTopic]);

  useEffect(() => {
    if (!open || !desktop) return;
    const onReposition = () => place();
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [open, desktop, place]);

  const guideHref = helpTopic ? `/help#${encodeURIComponent(helpTopic)}` : '';

  const body = (
    <>
      <div className="text-sm text-slate-600 leading-relaxed space-y-2">{children}</div>
      {helpTopic ? (
        <Link
          to={guideHref}
          className="mt-3 inline-flex items-center text-sm font-semibold text-brand-600 hover:text-brand-700"
          data-allow-write
          onClick={close}
        >
          Full guide →
        </Link>
      ) : null}
    </>
  );

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={[
          'info-button inline-flex items-center justify-center min-h-8 min-w-8 h-8 w-8 -my-1 rounded-lg',
          'text-slate-400 hover:text-slate-600 hover:bg-slate-500/15 transition-colors shrink-0',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400/60',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-allow-write
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <Info size={15} aria-hidden />
      </button>

      {open && desktop
        ? createPortal(
            <div
              ref={popRef}
              role="dialog"
              aria-modal="false"
              aria-labelledby={titleId}
              className="info-popover fixed z-[2100] rounded-xl border p-3.5 shadow-xl animate-scale-in"
              style={{ top: coords.top, left: coords.left, width: coords.width, maxWidth: `calc(100vw - ${VIEW_PAD * 2}px)` }}
            >
              <div className="flex items-start justify-between gap-2 mb-2">
                <h3 id={titleId} className="text-sm font-semibold text-slate-900 leading-snug">
                  {heading}
                </h3>
                <button
                  type="button"
                  className="inline-flex items-center justify-center min-h-8 min-w-8 -mr-1 -mt-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                  aria-label="Close"
                  data-allow-write
                  onClick={close}
                >
                  <X size={16} />
                </button>
              </div>
              {body}
            </div>,
            document.body
          )
        : null}

      {open && !desktop
        ? createPortal(
            <div role="presentation">
              <button
                type="button"
                aria-label="Close information"
                className="theme-action-sheet-backdrop fixed inset-0 z-[2100] bg-slate-900/50 backdrop-blur-sm animate-fade-in"
                data-allow-write
                onClick={close}
              />
              <div
                className="theme-action-sheet fixed inset-x-0 bottom-0 z-[2110] flex max-h-[min(88dvh,640px)] flex-col rounded-t-2xl shadow-2xl animate-fade-in-up"
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
              >
                <div className="theme-action-sheet-header flex items-center justify-between px-4 py-3 shrink-0 border-b">
                  <span id={titleId} className="text-sm font-semibold">
                    {heading}
                  </span>
                  <button
                    type="button"
                    className="theme-topbar-icon-btn p-2"
                    aria-label="Close information"
                    data-allow-write
                    onClick={close}
                  >
                    <X size={18} />
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3">{body}</div>
                <div className="shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]" />
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
