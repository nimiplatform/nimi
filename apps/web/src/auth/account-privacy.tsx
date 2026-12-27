import { useEffect, useRef, useState } from 'react';
import {
  HOME_PRIVACY_FIELDS, HomePrivacySettings, HomeRecessedWell, HomeSettingsHeading as AccountHeading,
} from '@nimiplatform/home-shell-ui';
import { Button, NimiText } from '@nimiplatform/kit/ui';
import { useTranslation } from 'react-i18next';
import { Link, type Blocker } from 'react-router-dom';
import { type RealmModel } from '@nimiplatform/sdk/realm';
import { createWebAccountRealm } from './browser-realm.js';
import { AccountDraftDialog, AccountFeedback } from './account-center-layout.js';
import { accountReadProblem, useAccountCopy } from './account-center-copy.js';

const labels = {
  visibilitySectionTitle: ['Visibility', '可见性'],
  visibilitySectionDescription: ['Your default visibility for profile, social, and interactions', '设置个人主页、社交关系与互动的默认可见范围'],
  visibilityModeTitle: ['Visibility Mode', '可见性模式'],
  visibilityModeDescription: ['Quick switch between preset privacy configurations', '快速切换预设隐私配置'],
  customModeHint: ['Using custom settings. Select a preset mode above to reset.', '当前为自定义设置，选择上方模式可重置为预设'],
  ssotDefaultsTitle: ['About default settings', '关于默认值'],
  ssotDefaultsDescription: ['These settings control who can see your profile, friends and online status, and who can send requests or messages.', '这些设置用于管理谁可以查看你的个人资料、社交信息和在线状态，以及谁可以向你发送好友申请或私信。'],
  tagProfile: ['Profile', '主页'],
  tagRequests: ['Requests', '请求'],
  tagSocial: ['Social', '社交'],
  tagDirectMessage: ['DM', '私信'],
  modeOpen: ['Open', '开放'],
  modeStrict: ['Strict', '严格'],
  messagingSectionTitle: ['Direct Messages', '私信'],
  messagingSectionDescription: ['Choose who can send you direct messages', '选择谁可以向你发送私信'],
  visibilityPublic: ['Public', '公开'],
  visibilityFriends: ['Friends', '好友'],
  visibilityPrivate: ['Private', '仅自己'],
  profileVisibilityLabel: ['Profile Visibility', '个人主页可见性'],
  profileVisibilityHelper: ['Who can view your full profile', '谁可以查看你的完整资料'],
  friendRequestVisibilityLabel: ['New friend requests', '新的好友申请'],
  friendRequestVisibilityHelper: ['Turning off new requests won’t affect your current friends or existing requests.', '关闭后不再接收新申请，现有好友和已有申请会保留。'],
  friendListVisibilityLabel: ['Friend List Visibility', '好友列表可见性'],
  friendListVisibilityHelper: ['Who can see your friend list and friend count', '谁可以看到你的好友名单和好友数量'],
  onlineStatusVisibilityLabel: ['Online Status Visibility', '在线状态可见性'],
  onlineStatusVisibilityHelper: ['Who can see your online status', '谁可以看到你的在线状态'],
  directMessageVisibilityLabel: ['Direct Message Visibility', '私信可见性'],
  directMessageVisibilityHelper: ['Who can send you direct messages', '谁可以直接给你发消息'],
  modeFriendsOnly: ['Friends can message', '好友私信'],
  requestsAllowed: ['Allow requests', '允许申请'],
  requestsClosed: ['No new requests', '关闭新申请'],
} as const;

type Settings = RealmModel<'UserSettingsDto'>;
export function AccountPrivacy({
  accountId,
  onDirty,
  blocker,
}: {
  accountId: string;
  onDirty: (dirty: boolean, saving: boolean) => void;
  blocker: Blocker;
}) {
  const c = useAccountCopy();
  const { i18n } = useTranslation();
  const language = i18n.language.startsWith('zh') ? 1 : 0;
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(true);
  const changed = HOME_PRIVACY_FIELDS.filter((key) => saved && draft[key] !== saved[key]);
  const complete = HOME_PRIVACY_FIELDS.every((key) => draft[key] !== undefined);
  useEffect(() => {
    onDirty(changed.length > 0, busy);
  }, [changed.length, busy, onDirty]);
  const load = () => {
    setError(null);
    return createWebAccountRealm(accountId).account.getMySettings({ path: {} })
      .then((result) => {
        if (active.current) {
          setSaved(result);
          setDraft(result);
        }
      })
      .catch((reason) => {
        if (active.current) setError(accountReadProblem(reason, c));
      });
  };
  useEffect(() => {
    active.current = true;
    void load();
    return () => {
      active.current = false;
      onDirty(false, false);
    };
  }, [accountId, onDirty]);
  return (
    <>
      <AccountHeading title={c('privacy')} description={c('privacyIntro')} />
      <AccountFeedback error={error} message={message} />
      <AccountDraftDialog blocker={blocker} dirty={changed.length > 0} saving={busy} />
      {!saved ? (
        <HomeRecessedWell>
          {error ? (
            <Button tone="secondary" size="sm" onClick={() => void load()}>
              {c('retry')}
            </Button>
          ) : (
            <p role="status">{c('loading')}</p>
          )}
        </HomeRecessedWell>
      ) : (
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!complete || !changed.length || busy) return;
            setBusy(true);
            setError(null);
            setMessage(null);
            try {
              if (!active.current) return;
              const result = await createWebAccountRealm(accountId).account.updateMySettings({
                path: {},
                body: Object.fromEntries(changed.map((key) => [key, draft[key]])),
              });
              if (active.current) {
                setSaved(result);
                setDraft(result);
                setMessage(c('saved'));
              }
            } catch (reason) {
              if (active.current)
                setError(reason instanceof Error ? reason.message : c('unavailable'));
            } finally {
              if (active.current) setBusy(false);
            }
          }}
        >
          <HomePrivacySettings
            form={draft}
            label={(key) => labels[key][language]}
            privateMessageLabel={c('nobody')}
            disabled={busy}
            onEdit={(patch) => {
              setDraft({ ...draft, ...patch });
              setMessage(null);
            }}
          >
            <Link className="ac-text-link ml-auto" to="/account/friends?view=blocked">
              {c('blocked')}
            </Link>
          </HomePrivacySettings>
          {changed.length > 0 && (
            <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-card)] py-3">
              <NimiText role="caption">{c('privacyNote')}</NimiText>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  tone="secondary"
                  disabled={busy}
                  onClick={() => {
                    setDraft(saved);
                    setError(null);
                    setMessage(null);
                  }}
                >
                  {c('cancel')}
                </Button>
                <Button tone="primary" type="submit" disabled={busy || !complete}>
                  {busy ? c('saving') : c('save')}
                </Button>
              </div>
            </div>
          )}
        </form>
      )}
    </>
  );
}
