import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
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
