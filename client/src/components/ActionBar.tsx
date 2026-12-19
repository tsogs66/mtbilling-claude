import {
  useEffect,
  useId,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { Loader2, MoreHorizontal, Search, X } from 'lucide-react';
import { registerNativeSheet } from '../lib/nativeShell';

type ActionIcon = LucideIcon | ((props: { size?: number; className?: string }) => ReactNode);

/** Local copy of SearchInput so ActionBar can live beside ui.tsx without a cycle. */
function ActionBarSearchField({
  value,
  onChange,
  placeholder,
  className = '',
  fluid = false,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  fluid?: boolean;
}) {
  return (
    <div className={`relative min-w-0 ${fluid ? 'flex-1 w-full' : ''} ${className}`}>
      <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="input pl-9 py-2 w-full min-w-0"
      />
    </div>
  );
}

export type ActionTone = 'default' | 'amber' | 'sky' | 'emerald' | 'indigo' | 'rose' | 'brand';

export type ActionItem = {
  key: string;
  label: string;
  /** Compact mobile label for the primary button (e.g. "Add" vs "Add New User"). */
  shortLabel?: string;
  icon?: ActionIcon;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  title?: string;
  tone?: ActionTone;
  destructive?: boolean;
  hidden?: boolean;
  className?: string;
  /** Keep the action tappable in `panel-readonly` (browse-only controls). */
  allowWrite?: boolean;
  /** External URL (e.g. GenieACS UI). Rendered as a real link so targets stay intact. */
  href?: string;
  /** In-app route. Rendered as a React Router link. */
  to?: string;
  target?: string;
  rel?: string;
};

export type ActionBarSearch = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
};

export type MobileOverflowClusterProps = {
  /** Original desktop controls, shown inline from `md` up. */
  children: ReactNode;
  /** Compact mobile CTA kept beside the ⋯ button. */
  primary?: ReactNode;
  actions: ActionItem[];
  sheetTitle?: string;
  className?: string;
};

export type ActionBarBulk = {
  count: number;
  actions: ActionItem[];
  label?: ReactNode;
  /** Optional mobile control to drop the current selection and leave bulk mode. */
  onClear?: () => void;
};

export type ActionSheetProps = {
  open: boolean;
  onClose: () => void;
  title?: string;
  actions: ActionItem[];
};

export type OverflowActionsProps = {
  actions: ActionItem[];
  label?: string;
  sheetTitle?: string;
  className?: string;
};

export type ActionBarProps = {
  /** Count / router / helper text. Shown on the left on desktop; a compact line under the mobile row. */
  meta?: ReactNode;
  search?: ActionBarSearch;
  /** Extra filter controls (selects, chips) kept visible next to search. */
  filters?: ReactNode;
  primary?: ActionItem | ReactNode;
  /** Secondary actions: inline on desktop, listed in the mobile ⋯ sheet. */
  actions?: ActionItem[];
  /**
   * Compact bulk-selection mode. When `count > 0`, desktop still lists the bulk
   * buttons inline; mobile collapses them into a slim selected-count + ⋯ bar.
   */
  bulk?: ActionBarBulk;
  /** Always-mounted extras such as a hidden file input. */
  extra?: ReactNode;
  className?: string;
  sheetTitle?: string;
};

const TONE_BTN: Record<ActionTone, string> = {
  default: '',
  amber: 'text-amber-800 border-amber-200 hover:bg-amber-50',
  sky: 'text-sky-700 border-sky-200 hover:bg-sky-50',
  emerald: 'text-emerald-700 border-emerald-200 hover:bg-emerald-50',
  indigo: 'text-indigo-700 border-indigo-200 hover:bg-indigo-50',
  rose: 'text-rose-700 border-rose-200 hover:bg-rose-50',
  brand: 'text-brand-700 border-brand-200 hover:bg-brand-50',
};

function visibleActions(actions: ActionItem[] | undefined): ActionItem[] {
  return (actions ?? []).filter((a) => !a.hidden);
}

function isActionItem(value: ActionItem | ReactNode | undefined): value is ActionItem {
  return !!value && typeof value === 'object' && 'key' in value && 'label' in value && 'onClick' in value;
}

function actionLabel(action: ActionItem, compact = false) {
  if (action.loading && action.loadingLabel) return action.loadingLabel;
  if (compact && action.shortLabel) return action.shortLabel;
  return action.label;
}

function ActionGlyph({ action, size }: { action: ActionItem; size: number }) {
  if (action.loading) return <Loader2 size={size} className="animate-spin" />;
  const Icon = action.icon;
  return Icon ? <Icon size={size} /> : null;
}

function actionControlClass(action: ActionItem, extra = '') {
  const tone = action.destructive ? 'rose' : (action.tone ?? 'default');
  return ['btn-secondary', TONE_BTN[tone], action.className, extra].filter(Boolean).join(' ');
}

function runAction(action: ActionItem) {
  action.onClick?.();
}

function DesktopActionButton({ action }: { action: ActionItem }) {
  const disabled = action.disabled || action.loading;
  const className = actionControlClass(action);
  const body = (
    <>
      <ActionGlyph action={action} size={16} />
      {actionLabel(action)}
    </>
  );
  if (action.href && !disabled) {
    return (
      <a
        href={action.href}
        target={action.target}
        rel={action.rel}
        className={`${className} no-underline`}
        title={action.title || action.label}
        data-allow-write={action.allowWrite ? true : undefined}
        onClick={() => runAction(action)}
      >
        {body}
      </a>
    );
  }
  if (action.to && !disabled) {
    return (
      <Link
        to={action.to}
        className={`${className} no-underline`}
        title={action.title || action.label}
        data-allow-write={action.allowWrite ? true : undefined}
        onClick={() => runAction(action)}
      >
        {body}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={className}
      onClick={() => runAction(action)}
      disabled={disabled}
      title={action.title || action.label}
      data-allow-write={action.allowWrite ? true : undefined}
    >
      {body}
    </button>
  );
}

function PrimaryButton({
  primary,
  compact = false,
}: {
  primary: ActionItem | ReactNode;
  compact?: boolean;
}) {
  if (!isActionItem(primary)) return <>{primary}</>;
  return (
    <button
      type="button"
      className={['btn-primary shrink-0', compact ? 'px-3 text-xs sm:text-sm' : '', primary.className]
        .filter(Boolean)
        .join(' ')}
      onClick={() => runAction(primary)}
      disabled={primary.disabled || primary.loading}
      title={primary.title || primary.label}
      data-allow-write={primary.allowWrite ? true : undefined}
    >
      <ActionGlyph action={primary} size={16} />
      {actionLabel(primary, compact)}
    </button>
  );
}

export function ActionSheet({ open, onClose, title = 'Actions', actions }: ActionSheetProps) {
  const titleId = useId();
  const items = visibleActions(actions);

  useEffect(() => {
    registerNativeSheet(open, onClose);
    return () => registerNativeSheet(false, () => {});
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div role="presentation">
      <button
        type="button"
        aria-label="Close actions"
        className="theme-action-sheet-backdrop fixed inset-0 z-[70] bg-slate-900/50 backdrop-blur-sm animate-fade-in"
        onClick={onClose}
      />
      <div
        className="theme-action-sheet fixed inset-x-0 bottom-0 z-[80] flex max-h-[min(88dvh,640px)] flex-col rounded-t-2xl shadow-2xl animate-fade-in-up"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="theme-action-sheet-header flex items-center justify-between px-4 py-3 shrink-0 border-b">
          <span id={titleId} className="text-sm font-semibold">
            {title}
          </span>
          <button
            type="button"
            className="theme-topbar-icon-btn p-2"
            aria-label="Close actions"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-2 py-2">
          {items.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-slate-400">No actions available.</p>
          ) : (
            <ul className="space-y-0.5">
              {items.map((action) => {
                const destructive = action.destructive || action.tone === 'rose';
                const disabled = action.disabled || action.loading;
                const itemClass = [
                  'theme-action-sheet-item flex w-full items-center gap-3 rounded-xl px-3 py-3 min-h-12 text-left text-sm font-medium transition-colors',
                  destructive ? 'is-destructive' : '',
                  disabled ? 'opacity-50 cursor-not-allowed' : '',
                ].join(' ');
                const body = (
                  <>
                    <span className="theme-action-sheet-icon flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
                      {action.icon || action.loading ? (
                        <ActionGlyph action={action} size={18} />
                      ) : (
                        <MoreHorizontal size={18} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">{actionLabel(action)}</span>
                  </>
                );
                const activate = () => {
                  if (disabled) return;
                  runAction(action);
                  // Links need the default navigation to start before the sheet unmounts.
                  if (action.href || action.to) window.setTimeout(onClose, 0);
                  else onClose();
                };
                return (
                  <li key={action.key}>
                    {action.href && !disabled ? (
                      <a
                        href={action.href}
                        target={action.target}
                        rel={action.rel}
                        className={`${itemClass} no-underline`}
                        title={action.title || action.label}
                        data-allow-write={action.allowWrite ? true : undefined}
                        onClick={activate}
                      >
                        {body}
                      </a>
                    ) : action.to && !disabled ? (
                      <Link
                        to={action.to}
                        className={`${itemClass} no-underline`}
                        title={action.title || action.label}
                        data-allow-write={action.allowWrite ? true : undefined}
                        onClick={activate}
                      >
                        {body}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className={itemClass}
                        disabled={disabled}
                        title={action.title || action.label}
                        data-allow-write={action.allowWrite ? true : undefined}
                        onClick={activate}
                      >
                        {body}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]" />
      </div>
    </div>,
    document.body
  );
}

export function OverflowActions({
  actions,
  label = 'More actions',
  sheetTitle = 'Actions',
  className = '',
}: OverflowActionsProps) {
  const [open, setOpen] = useState(false);
  const items = visibleActions(actions);
  if (items.length === 0) return null;

  return (
    <>
      <button
        type="button"
        className={['btn-secondary shrink-0 px-0 min-w-10 w-10', className].filter(Boolean).join(' ')}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-allow-write
        onClick={() => setOpen(true)}
      >
        <MoreHorizontal size={18} />
      </button>
      <ActionSheet open={open} onClose={() => setOpen(false)} title={sheetTitle} actions={items} />
    </>
  );
}

/** Desktop keeps the original inline cluster; phones get a primary CTA + ⋯ sheet. */
export function MobileOverflowCluster({
  children,
  primary,
  actions,
  sheetTitle = 'Actions',
  className = '',
}: MobileOverflowClusterProps) {
  return (
    <div className={className}>
      <div className="hidden md:flex flex-wrap items-center gap-2">{children}</div>
      <div className="flex md:hidden items-center gap-2 min-w-0">
        {primary}
        <OverflowActions
          actions={actions}
          sheetTitle={sheetTitle}
          className={primary ? '' : 'ml-auto'}
        />
      </div>
    </div>
  );
}

export function ActionBar({
  meta,
  search,
  filters,
  primary,
  actions,
  bulk,
  extra,
  className = '',
  sheetTitle = 'Actions',
}: ActionBarProps) {
  const secondary = visibleActions(actions);
  const bulkActions = visibleActions(bulk?.actions);
  const bulkActive = !!bulk && bulk.count > 0;
  const bulkLabel = bulk?.label ?? `${bulk?.count ?? 0} selected`;

  return (
    <div className={className}>
      {extra}

      {/* Desktop: same inline toolbar as the existing `Toolbar`. */}
      <div className="hidden md:flex items-center justify-between px-5 py-3 gap-3 flex-wrap border-b border-slate-100/80 bg-slate-50/40">
        <div className="text-sm text-slate-500">{meta}</div>
        <div className="flex items-center gap-2 flex-wrap">
          {bulkActive && bulkActions.map((action) => <DesktopActionButton key={action.key} action={action} />)}
          {search && (
            <ActionBarSearchField
              value={search.value}
              onChange={search.onChange}
              placeholder={search.placeholder}
              className={search.className ?? 'w-64'}
            />
          )}
          {filters}
          {secondary.map((action) => (
            <DesktopActionButton key={action.key} action={action} />
          ))}
          {primary ? <PrimaryButton primary={primary} /> : null}
        </div>
      </div>

      {/* Mobile: one compact row; secondary / bulk actions live in the ⋯ sheet. */}
      <div className="md:hidden px-3 py-2.5 border-b border-slate-100/80 bg-slate-50/40 space-y-1.5">
        {bulkActive ? (
          <div className="flex items-center gap-2 min-w-0">
            <div className="min-w-0 flex-1 text-sm font-medium text-brand-600 truncate">{bulkLabel}</div>
            {bulk?.onClear ? (
              <button
                type="button"
                className="btn-secondary shrink-0 px-3 text-xs"
                onClick={bulk.onClear}
              >
                Clear
              </button>
            ) : null}
            <OverflowActions actions={bulkActions} label="Bulk actions" sheetTitle="Bulk actions" />
          </div>
        ) : search || primary || secondary.length > 0 ? (
          <div className="flex items-center gap-2 min-w-0">
            {search && (
              <ActionBarSearchField
                fluid
                value={search.value}
                onChange={search.onChange}
                placeholder={search.placeholder}
              />
            )}
            {primary ? <PrimaryButton primary={primary} compact /> : null}
            <OverflowActions actions={secondary} sheetTitle={sheetTitle} className="ml-auto" />
          </div>
        ) : null}
        {filters ? <div className="min-w-0">{filters}</div> : null}
        {meta ? <div className="text-xs text-slate-500 truncate">{meta}</div> : null}
      </div>
    </div>
  );
}
