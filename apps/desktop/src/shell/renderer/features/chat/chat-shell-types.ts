import type { ConversationViewMode } from '@nimiplatform/kit/features/chat/headless';

export type HomeChatMode = 'human';
export type ViewModeBySourceTarget = Partial<Record<string, ConversationViewMode>>;
export const DEFAULT_VIEW_MODE_BY_SOURCE_TARGET: ViewModeBySourceTarget = {};
