import { ExploreSourceSkeleton } from '@nimiplatform/home-shell-ui/explore';
import { DesktopStageContent } from '../../components/desktop-unified-stage-shell.js';

// Match the unified 1040px banner, portrait identity grid, and 60/40 container-query layout.
export function SourceDetailSkeleton({ variant = 'standalone' }: { variant?: 'standalone' | 'partner' } = {}) {
  const partner = variant === 'partner';
  const skeletonBody = <ExploreSourceSkeleton partner={partner} />;
  return (
    <div
      data-testid="source-detail-skeleton"
      data-skeleton-variant={variant}
      aria-busy="true"
      aria-live="polite"
      className="flex min-h-0 flex-1 flex-col"
    >
      {partner ? (
        <div className="@container min-w-0 flex-1">
          {skeletonBody}
        </div>
      ) : (
        <DesktopStageContent className="min-w-0 flex-1">
          {skeletonBody}
        </DesktopStageContent>
      )}
    </div>
  );
}
