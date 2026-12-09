import type { OfflineTier } from '@nimiplatform/kit/core/offline-coordinator';
import { DEFAULT_VIEW_MODE_BY_SOURCE_TARGET } from '../../features/chat/chat-shell-types';
import { emitFeedbackToast } from '../../ui/feedback/emit-feedback-toast';
import { homePartnerDraftKey } from '../../features/home/home-partner-draft.js';
import type { AppStoreSet, AppStoreState } from './store-types';

type UiSlice = Pick<AppStoreState,
  | 'bootstrapReady'
  | 'bootstrapError'
  | 'runtimeMaintenance'
  | 'viewModeBySourceTarget'
  | 'homePartnerDrafts'
  | 'profileDetailOverlayOpen'
  | 'primaryRailVisible'
  | 'setPrimaryRailVisible'
  | 'offlineTier'
  | 'setOfflineTier'
  | 'setBootstrapReady'
  | 'setBootstrapError'
  | 'setRuntimeMaintenance'
  | 'setChatViewMode'
  | 'setHomePartnerDraft'
  | 'setProfileDetailOverlayOpen'
  | 'setStatusBanner'
>;

export function createUiSlice(set: AppStoreSet): UiSlice {
  return {
    bootstrapReady: false,
    bootstrapError: null,
    runtimeMaintenance: null,
    viewModeBySourceTarget: { ...DEFAULT_VIEW_MODE_BY_SOURCE_TARGET },
    homePartnerDrafts: {},
    profileDetailOverlayOpen: false,
    primaryRailVisible: true,
    setPrimaryRailVisible: (visible) => set({ primaryRailVisible: visible }),
    offlineTier: 'L0' as OfflineTier,
    setOfflineTier: (tier) => set({ offlineTier: tier }),
    setBootstrapReady: (ready) => set({ bootstrapReady: ready }),
    setBootstrapError: (message) => set({ bootstrapError: message }),
    setRuntimeMaintenance: (reasonCode) => set({ runtimeMaintenance: reasonCode }),
    setChatViewMode: (source, targetId, mode) =>
      set((state) => ({
        viewModeBySourceTarget: {
          ...state.viewModeBySourceTarget,
          [`${source}:${targetId}`]: mode,
        },
      })),
    setHomePartnerDraft: (accountId, partnerRef, text) =>
      set((state) => {
        const key = homePartnerDraftKey(accountId, partnerRef);
        if (!key || (state.homePartnerDrafts[key] ?? '') === text) return {};
        const { [key]: _previous, ...rest } = state.homePartnerDrafts;
        return { homePartnerDrafts: text ? { ...rest, [key]: text } : rest };
      }),
    setProfileDetailOverlayOpen: (open) => set({ profileDetailOverlayOpen: open }),
    setStatusBanner: (banner) => emitFeedbackToast(banner),
  };
}
