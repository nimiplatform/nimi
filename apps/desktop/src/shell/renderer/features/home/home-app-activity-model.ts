import { mergeHomeActivities, unreadConversationReplies } from '@nimiplatform/home-shell-ui/messages';
import {
  NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE,
  NimiAppActivityMergeState,
  type NimiAppActivityRecord,
  type NimiAppActivityViewSnapshot,
} from '@nimiplatform/sdk/app';

// @nimi-authority: rule.nimi.desktop.product-surfaces.r035
export function isConversationReply(record: NimiAppActivityRecord): boolean {
  return record.source.kind === 'runtime-agent' && record.type === NIMI_APP_ACTIVITY_RUNTIME_TURN_TYPE;
}

export function unreadCompanionReplies(records: readonly NimiAppActivityRecord[]) {
  return unreadConversationReplies(records.filter(isConversationReply));
}

/** Display name of the record's source; Runtime-origin records are shown by their Agent. */
export function activitySourceLabel(record: NimiAppActivityRecord): string | null {
  if (record.source.kind === 'runtime-agent') return record.agent?.displayName || null;
  return record.source.displayName || record.source.appId || null;
}

/** Only records with an App-owned source object offer an open action. */
export function isOpenable(record: NimiAppActivityRecord): boolean {
  return record.source.kind === 'app' && record.objectRef !== null;
}

/**
 * Joins the open-todo and recent views into one projection. An activityId
 * present in both is taken at its highest change sequence before state or
 * unread is judged; the SDK merge state compares the decimal sequences
 * without converting them to Number.
 */
export function mergeActivitySnapshots(
  ...snapshots: readonly NimiAppActivityViewSnapshot[]
): readonly NimiAppActivityRecord[] {
  return mergeHomeActivities(new NimiAppActivityMergeState(), snapshots);
}

export function messageCenterActivities(...views: readonly NimiAppActivityViewSnapshot[]) {
  return mergeActivitySnapshots(...views).filter(record => !isConversationReply(record));
}
