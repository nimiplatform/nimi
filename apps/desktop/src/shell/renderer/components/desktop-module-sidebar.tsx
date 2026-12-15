import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchField,
  SidebarShell,
  cn,
} from '@nimiplatform/kit/ui';
import { ChevronDown, PanelLeft } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';

const COMPACT_QUERY = '(max-width: 767px)';

const DesktopModuleSidebarContext = createContext<{ close: () => void }>({
  close: () => {},
});

/** Closes the enclosing compact DesktopModuleSidebar popover from a list-selection handler. */
export function useDesktopModuleSidebarClose(): () => void {
  return useContext(DesktopModuleSidebarContext).close;
}

export type DesktopModuleSidebarHandle = {
  focusSearch: () => void;
  open: () => void;
  close: () => void;
};

type DesktopSidebarSearchProps = Pick<ComponentProps<typeof SearchField>,
  'ref' | 'clearButtonTestId' | 'clearLabel' | 'aria-keyshortcuts' | 'maxLength'
> & {
  value: string;
  onValueChange: (value: string) => void;
  label: string;
  placeholder?: string;
  results?: { count: number; label: string };
  children?: ReactNode;
  'data-testid'?: string;
};

/** One search row for the Home module list and its adjacent actions. */
export function DesktopSidebarSearch({
  value, onValueChange, label, placeholder = label, results, children,
  'data-testid': testId, ...field
}: DesktopSidebarSearchProps) {
  return (
    <div className={cn('flex min-w-0 shrink-0 items-center gap-1 pb-1 pl-3 pt-3', children ? 'pr-2' : 'pr-3')} data-testid={testId}>
      <SearchField
        {...field}
        value={value}
        aria-label={label}
        placeholder={placeholder}
        onChange={event => onValueChange(event.target.value)}
        onClear={() => onValueChange('')}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') onValueChange('');
          if (event.key === 'ArrowDown') {
            // Skip fixed navigation, notices and footer actions. Enter remains the explicit selection.
            const first = event.currentTarget.closest('.desktop-module-sidebar')
              ?.querySelector<HTMLButtonElement>('button[data-sidebar-result]:enabled');
            if (first) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
        className={cn(
          'h-8 min-h-8 min-w-0 flex-1 gap-1.5 rounded-[var(--nimi-radius-sm)] px-2',
          // Reclaim the magnifier's space when the clear button appears.
          value && 'gap-1 pr-0.5 [&>span:has(+input)]:hidden [&>input+span]:flex [&>input+span]:items-center',
        )}
        trailing={results && (
          <span role="status" className="text-xs tabular-nums text-[var(--nimi-text-muted)]">
            <span className="sr-only">{results.label} </span>
            {results.count}
          </span>
        )}
      />
      {children}
    </div>
  );
}

export type DesktopModuleSidebarProps = {
  children: ReactNode;
  label: string;
  selectionKey?: string | null;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  collapseQuery?: string;
  /** Optional slot rendered at the top of the sidebar before children. */
  header?: ReactNode;
  /** Optional sticky footer slot rendered below children. */
  footer?: ReactNode;
  className?: string;
  ref?: Ref<DesktopModuleSidebarHandle>;
  dataTestId?: string;
  'data-testid'?: string;
};

/**
 * Joined left navigation pane inside DesktopUnifiedStageCard (`248px` default,
 * solid `--nimi-sidebar-canvas`, `1px` right hairline divider `--nimi-sidebar-border`)
 * with compact popover fallback.
 */
export function DesktopModuleSidebar({
  children,
  label,
  selectionKey,
  searchInputRef,
  collapseQuery = COMPACT_QUERY,
  header,
  footer,
  className,
  ref,
  dataTestId,
  'data-testid': attrTestId,
}: DesktopModuleSidebarProps) {
  const testId = attrTestId ?? dataTestId;
  const suppressCloseOnSelectionChangeRef = useRef(false);
  const [compact, setCompact] = useState(() => globalThis.window?.matchMedia?.(collapseQuery).matches ?? false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const media = window.matchMedia?.(collapseQuery);
    if (!media) return;
    const update = () => {
      setCompact(media.matches);
      setOpen(false);
    };
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [collapseQuery]);

  useEffect(() => {
    if (suppressCloseOnSelectionChangeRef.current) return;
    setOpen(false);
  }, [selectionKey]);

  useEffect(() => {
    suppressCloseOnSelectionChangeRef.current = false;
  });

  const close = useCallback(() => {
    suppressCloseOnSelectionChangeRef.current = false;
    setOpen(false);
  }, []);

  const sidebarContextValue = useMemo(() => ({ close }), [close]);

  useImperativeHandle(ref, () => ({
    focusSearch() {
      if (compact) {
        suppressCloseOnSelectionChangeRef.current = true;
        setOpen(true);
      }
      searchInputRef?.current?.focus();
      searchInputRef?.current?.select();
    },
    open() {
      if (compact) {
        suppressCloseOnSelectionChangeRef.current = true;
        setOpen(true);
      }
    },
    close,
  }), [compact, searchInputRef, close]);

  const sidebar = (
    <DesktopModuleSidebarContext.Provider value={sidebarContextValue}>
      <SidebarShell
        className={cn(
          'desktop-sidebar desktop-module-sidebar @container h-full min-h-0 rounded-none border-0 border-r border-[var(--nimi-sidebar-border)] bg-[var(--nimi-sidebar-canvas)] shadow-none',
          className,
        )}
        aria-label={label}
        data-testid={testId}
      >
        {header}
        {children}
        {footer}
      </SidebarShell>
    </DesktopModuleSidebarContext.Provider>
  );

  if (!compact) return sidebar;

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button tone="secondary" size="sm" className="desktop-module-sidebar-trigger justify-start" aria-label={label}>
          <PanelLeft size={16} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="nimi-ui-module--desktop desktop-module-sidebar-popover p-0"
        onOpenAutoFocus={searchInputRef ? (event) => {
          event.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        } : undefined}
      >
        {sidebar}
      </PopoverContent>
    </Popover>
  );
}
