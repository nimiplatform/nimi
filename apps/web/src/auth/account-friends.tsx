import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  HomeAddFriendForm, HomeBlockedActions, HomeFriendListEmpty, HomeFriendRequestActions,
  HomeFriendRequestSwitch, HomeFriendsEmpty, HomeFriendsTabs, HomeFriendSearchEmpty, HomeHandleShareCard,
  HomeRecessedWell, HomeSettingsHeading as AccountHeading,
} from '@nimiplatform/home-shell-ui';
import { UserPlus, RefreshCw, MoreHorizontal } from 'lucide-react';
import {
  AnimatePresence, Avatar, Button, IconButton, NimiText, SearchField,
  motion, nimiOverlayPanelMotion, useNimiReducedMotion,
} from '@nimiplatform/kit/ui';
import {
  applyNimiRealmFriendshipAction,
  fetchNimiRealmPendingFriendRequests,
  loadNimiRealmBlockedUserPage,
  loadNimiRealmFriendListPage,
  type Realm,
} from '@nimiplatform/sdk/realm';
import { createWebAccountRealm } from './browser-realm.js';
import { withLocaleQuery } from '../shared/locale.js';
import { AccountAvatar, AccountFeedback } from './account-center-layout.js';
import { accountReadProblem, useAccountCopy, type AccountCopyKey } from './account-center-copy.js';
import { accountHandle } from './account-center-model.js';
import { asNimiError } from '@nimiplatform/sdk/types';

export function friendRequestFailure(error: unknown): { uncertain: boolean; copy: AccountCopyKey } {
  const status = asNimiError(error).details?.status;
  if (typeof status !== 'number' || status < 400 || status === 408 || status >= 500)
    return { uncertain: true, copy: 'requestUnknown' };
  return {
    uncertain: false,
    copy:
      status === 404
        ? 'userNotFound'
        : status === 403
          ? 'requestDenied'
          : status === 401
            ? 'sessionExpired'
            : status === 429
              ? 'tooManyRequests'
              : 'requestRejected',
  };
}

export type PeopleView = 'friends' | 'received' | 'sent' | 'blocked';
export type AccountPerson = {
  id: string;
  displayName: string | null;
  handle: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  relationshipId?: string;
  isDeleted: boolean;
  requestMessage?: string | null;
};
export type PeoplePage = { items: AccountPerson[]; total: number; nextCursor: string | null };
export async function loadAccountPeople(
  realm: Realm,
  view: PeopleView,
  cursor?: string,
  query?: string,
): Promise<PeoplePage> {
  if (view === 'friends') {
    const page = await loadNimiRealmFriendListPage(realm, { cursor, query, limit: 20 });
    return { ...page, items: [...page.items] };
  }
  if (view === 'blocked') {
    const page = await loadNimiRealmBlockedUserPage(realm, { cursor, limit: 20 });
    return { ...page, items: [...page.items] };
  }
  const page = await fetchNimiRealmPendingFriendRequests(realm, () => {}, {
    cursor,
    direction: view,
    limit: 20,
  });
  return { ...page, items: page.items.map((person) => ({ ...person, id: person.userId })) };
}

const FRIEND_HANDLE_LIMIT = 40;

type Action = 'accept' | 'reject' | 'cancel' | 'remove' | 'block' | 'unblock';

function HandleShare({ myHandle }: { myHandle: string }) {
  const c = useAccountCopy();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  return (
    <HomeHandleShareCard
      handle={myHandle}
      title={zh ? '分享我的用户名' : 'Share your username'}
      labels={{ copy: zh ? '复制' : 'Copy', copied: zh ? '已复制' : 'Copied', failed: c('copyFailed') }}
      onCopy={(text) => navigator.clipboard.writeText(text)}
    />
  );
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-web-005f
export function AccountFriends({ accountId, myHandle = '', pendingReceivedCount, onRequestsChanged }: {
  accountId: string;
  myHandle?: string;
  pendingReceivedCount?: number | null;
  onRequestsChanged: () => void;
}) {
  const c = useAccountCopy();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const route = params.get('view');
  const view: PeopleView | 'add' = route === 'received' || route === 'sent' || route === 'blocked'
    ? route : location.state?.addFriend ? 'add' : 'friends';
  const addButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [working, setWorking] = useState(false);
  const [prefill, setPrefill] = useState('');
  const [listRevision, setListRevision] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [totals, setTotals] = useState<Partial<Record<PeopleView, number>>>({});
  const requestCount = view === 'received' ? totals.received ?? pendingReceivedCount : pendingReceivedCount;
  const reportTotal = useCallback((view: PeopleView, total: number) => {
    setTotals((old) => ({ ...old, [view]: total }));
  }, []);
  useEffect(() => {
    if (view === 'friends') setPrefill('');
    if (view === 'friends' && restoreFocus.current) {
      restoreFocus.current = false;
      addButton.current?.focus();
    }
  }, [view]);
  const navigate = (next: PeopleView | 'add', message: string | null = null) => {
    setNotice(message);
    const search = new URLSearchParams(params);
    if (next === 'add' || next === 'friends') search.delete('view');
    else search.set('view', next);
    setParams(search, { state: next === 'add' ? { addFriend: true } : null });
  };
  const openAdd = (username = '') => {
    setPrefill(username);
    navigate('add');
  };
  const close = () => {
    restoreFocus.current = true;
    navigate('friends');
  };

  if (view === 'friends') {
    return (
      <>
        <AccountHeading
          title={c('friends')}
          description={c('friendsIntro')}
          action={(
            <Button
              ref={addButton}
              tone="primary"
              size="sm"
              leadingIcon={<UserPlus size={15} />}
              onClick={() => openAdd()}
            >
              {c('add')}
            </Button>
          )}
        />
        <AccountFeedback message={notice} />
        <nav className="flex min-w-0 flex-wrap items-center gap-1" aria-label={c('friends')}>
          {(['received', 'sent', 'blocked'] as const).map((key) => (
            <Button key={key} size="sm" tone="ghost" asChild>
              <Link to={withLocaleQuery(`/account/friends?view=${key}`, zh ? 'zh' : 'en')}>
                {c(key)}
                {key === 'received' && Boolean(pendingReceivedCount) && <span>{pendingReceivedCount}</span>}
              </Link>
            </Button>
          ))}
        </nav>
        <PeopleList
          accountId={accountId}
          view="friends"
          myHandle={myHandle}
          onAdd={openAdd}
          onRequestsChanged={onRequestsChanged}
        />
        <NimiText role="caption">{c('chatHome')}</NimiText>
      </>
    );
  }

  return (
    <div
      className="mx-auto -mt-1 flex w-full max-w-[720px] min-w-0 flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || working) return;
        event.preventDefault();
        close();
      }}
    >
      <HomeFriendsTabs
        view={view}
        setView={navigate}
        onClose={close}
        closeDisabled={working}
        requestCount={requestCount}
        total={totals.blocked}
        labels={{
          title: c('friends'),
          add: zh ? '添加' : 'Add',
          requests: zh ? '申请' : 'Requests',
          blocked: c('blocked'),
          close: zh ? '关闭' : 'Close',
        }}
        actions={view !== 'add' && (
          <IconButton
            size="sm"
            aria-label={c('refresh')}
            icon={<RefreshCw size={14} />}
            onClick={() => setListRevision((revision) => revision + 1)}
          />
        )}
      />
      {(view === 'received' || view === 'sent') && (
        <div className="mt-4">
          <HomeFriendRequestSwitch
            view={view}
            setView={navigate}
            requestCount={requestCount}
            sentCount={totals.sent}
            labels={{
              title: zh ? '好友申请' : 'Friend requests',
              received: zh ? '收到的' : c('received'),
              sent: zh ? '发出的' : c('sent'),
            }}
          />
        </div>
      )}
      <div className="min-w-0 space-y-1 px-1 pt-3 pb-8">
        <AccountFeedback message={notice} />
        <div hidden={view !== 'add'}>
          <AddFriend
            accountId={accountId}
            myHandle={myHandle}
            initialHandle={prefill}
            autoFocus={view === 'add'}
            working={working}
            setWorking={setWorking}
            onSent={(outcome) => {
              if (outcome === 'accepted' || outcome === null) onRequestsChanged();
              setListRevision((revision) => revision + 1);
              const message = outcome ? c(outcome === 'requested' ? 'requestSent' : outcome === 'accepted' ? 'alreadyFriends' : 'unchanged') : null;
              navigate(outcome === 'accepted' || outcome === 'unchanged' ? 'friends' : 'sent', message);
            }}
          />
        </div>
        {view !== 'add' && (
          <PeopleList
            key={`${view}:${listRevision}`}
            accountId={accountId}
            view={view}
            onAdd={openAdd}
            onRequestsChanged={onRequestsChanged}
            onTotal={reportTotal}
          />
        )}
      </div>
    </div>
  );
}

function AddFriend({
  accountId, myHandle, initialHandle, autoFocus, working, setWorking, onSent,
}: {
  accountId: string;
  myHandle: string;
  initialHandle: string;
  autoFocus: boolean;
  working: boolean;
  setWorking: (working: boolean) => void;
  onSent: (outcome: 'requested' | 'accepted' | 'unchanged' | null) => void;
}) {
  const c = useAccountCopy();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const [handle, setHandle] = useState(initialHandle);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const active = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      setWorking(false);
    };
  }, [setWorking]);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  function finish(outcome: 'requested' | 'accepted' | 'unchanged' | null) {
    setHandle('');
    setNote('');
    setUncertain(false);
    setError(null);
    onSent(outcome);
  }
  return (
    <HomeAddFriendForm
      handleInputRef={input}
      handle={handle}
      handleLimit={FRIEND_HANDLE_LIMIT}
      required
      requestMessage={note}
      messageLimit={200}
      pending={working}
      locked={uncertain}
      onHandleChange={(value) => {
        setHandle(value);
        setError(null);
      }}
      onMessageChange={setNote}
      labels={{
        title: c('add'),
        username: c('username'),
        handlePlaceholder: zh ? '输入完整用户名，如 @alex' : 'Enter their full username, e.g. @alex',
        message: zh ? '附言（可选）' : 'Message (optional)',
        messagePlaceholder: zh ? '打个招呼，或说说你们在哪里认识的' : 'Say hello or mention how you met',
        send: working ? c('sending') : (zh ? '发送好友申请' : 'Send friend request'),
        privacyNote: c('addHint'),
      }}
      shareCard={myHandle ? <HandleShare myHandle={myHandle} /> : null}
      onSubmit={async (event) => {
        event.preventDefault();
        const username = accountHandle(handle);
        if (working || uncertain || !username) return;
        setWorking(true);
        setError(null);
        try {
          const result = await createWebAccountRealm(accountId).social.addFriendByHandle({
            path: { handle: username },
            body: note.trim() ? { requestMessage: note.trim() } : {},
          });
          if (active.current) finish(result.outcome);
        } catch (reason) {
          if (active.current) {
            const failure = friendRequestFailure(reason);
            setUncertain(failure.uncertain);
            setError(c(failure.copy));
          }
        } finally {
          if (active.current) setWorking(false);
        }
      }}
    >
      <AccountFeedback error={error} />
      {uncertain && (
        <Button tone="primary" onClick={() => finish(null)}>
          {c('checkSent')}
        </Button>
      )}
    </HomeAddFriendForm>
  );
}

function PeopleList({
  accountId,
  view,
  myHandle,
  onAdd,
  onRequestsChanged,
  onTotal,
}: {
  accountId: string;
  view: PeopleView;
  myHandle?: string;
  onAdd: (handle?: string) => void;
  onRequestsChanged: () => void;
  onTotal?: (view: PeopleView, total: number) => void;
}) {
  const c = useAccountCopy();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const [page, setPage] = useState<PeoplePage | null>(null);
  const [query, setQuery] = useState('');
  const search = query.trim();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{
    person: AccountPerson;
    action: 'remove' | 'block' | 'unblock';
  } | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const actionOrigin = useRef<HTMLElement | null>(null);
  const menuContainerRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const menuTriggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const reducedMotion = useNimiReducedMotion();
  const menuMotion = nimiOverlayPanelMotion({
    kind: 'popover',
    side: 'bottom',
    align: 'end',
    reducedMotion,
  });
  useEffect(() => {
    if (confirm) confirmation.current?.focus();
  }, [confirm]);
  useEffect(() => {
    if (!openMenuId) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      const container = menuContainerRefs.current.get(openMenuId);
      if (container?.contains(event.target)) return;
      setOpenMenuId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const trigger = menuTriggerRefs.current.get(openMenuId);
      setOpenMenuId(null);
      trigger?.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuId]);
  function reviewAction(
    person: AccountPerson,
    kind: 'remove' | 'block' | 'unblock',
    button: HTMLButtonElement,
  ) {
    actionOrigin.current = menuTriggerRefs.current.get(person.id) ?? button;
    setOpenMenuId(null);
    setConfirm({ person, action: kind });
  }
  const sequence = useRef(0);
  const active = useRef(true);
  const load = useCallback(
    async (cursor?: string) => {
      const request = ++sequence.current;
      setLoading(true);
      setError(null);
      try {
        if (!active.current || request !== sequence.current) return;
        const next = await loadAccountPeople(createWebAccountRealm(accountId), view, cursor, search);
        if (!active.current || request !== sequence.current) return;
        onTotal?.(view, next.total);
        setPage((old) => ({
          ...next,
          items:
            cursor && old
              ? [
                  ...old.items,
                  ...next.items.filter(
                    (item) => !old.items.some((previous) => previous.id === item.id),
                  ),
                ]
              : next.items,
        }));
      } catch (reason) {
        if (active.current && request === sequence.current) setError(accountReadProblem(reason, c));
      } finally {
        if (active.current && request === sequence.current) setLoading(false);
      }
    },
    [accountId, view, search, c, onTotal],
  );
  useEffect(() => {
    active.current = true;
    setPage(null);
    setConfirm(null);
    setOpenMenuId(null);
    void load();
    return () => {
      active.current = false;
      sequence.current += 1;
    };
  }, [load]);
  async function action(person: AccountPerson, kind: Action) {
    if (busy) return;
    setBusy(person.id);
    setError(null);
    setMessage(null);
    try {
      if (!active.current) return;
      const realm = createWebAccountRealm(accountId);
      if (kind === 'block') await realm.social.blockUser({ path: { id: person.id }, body: {} });
      else if (kind === 'unblock') await realm.social.unblockUser({ path: { id: person.id } });
      else {
        if (!person.relationshipId) throw new Error(c('stateChanged'));
        await applyNimiRealmFriendshipAction(realm, person.id, {
          action: kind,
          relationshipId: person.relationshipId,
        });
      }
      if (kind === 'accept' || kind === 'reject' || kind === 'block') onRequestsChanged();
      if (!active.current) return;
      setConfirm(null);
      setMessage(c('actionDone'));
      await load();
    } catch (reason) {
      if (active.current) setError(reason instanceof Error ? reason.message : c('stateChanged'));
    } finally {
      if (active.current) setBusy(null);
    }
  }
  const empty = {
    received: zh ? '没有待处理的好友申请。' : 'No pending requests received.',
    sent: zh ? '没有等待确认的申请。' : 'No pending requests sent.',
    blocked: zh ? '还没有屏蔽任何账号。' : 'No blocked accounts.',
  };
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {view === 'friends' && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <SearchField
            className="min-w-0 max-w-md flex-1 basis-56"
            clearLabel={c('clearSearch')}
            onClear={() => setQuery('')}
            aria-label={c('search')}
            placeholder={c('search')}
            value={query}
            disabled={Boolean(busy)}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing && query) {
                event.preventDefault();
                setQuery('');
              }
            }}
          />
          <Button tone="ghost" size="sm" disabled={loading || Boolean(busy)} onClick={() => void load()}>
            {c('refresh')}
          </Button>
        </div>
      )}
      <AccountFeedback error={error} message={message} />
      {loading && !page ? (
        <HomeRecessedWell role="status">
          <NimiText role="helper">{c('loading')}</NimiText>
        </HomeRecessedWell>
      ) : null}
      {!loading && !page && error ? (
        <Button
          className="self-start"
          tone="secondary"
          onClick={() => void load()}
        >
          {c('retry')}
        </Button>
      ) : null}
      {page?.items.length === 0 && (view !== 'friends' ? (
        <HomeFriendListEmpty>{empty[view]}</HomeFriendListEmpty>
      ) : search ? (
        <HomeFriendSearchEmpty
          query={search}
          handleLimit={FRIEND_HANDLE_LIMIT}
          onAdd={onAdd}
          onClear={() => setQuery('')}
          labels={{
            empty: zh ? `已有好友中未找到「${search}」` : `No friends match “${search}”.`,
            add: c('add'),
            addHandle: (handle) => zh ? `按用户名「${handle}」添加好友` : `Add ${handle} by username`,
            clear: c('clearSearch'),
          }}
        />
      ) : (
        <HomeFriendsEmpty title={c('emptyFriends')} description={c('emptyFriendsBody')} action={c('add')} onAdd={() => onAdd()}>
          {myHandle && <HandleShare myHandle={myHandle} />}
        </HomeFriendsEmpty>
      ))}
      {page && page.items.length > 0 ? (
        <>
          {view === 'friends' && (
            <NimiText role="caption" className="tabular-nums">
              {c(search ? 'searchResults' : 'allFriends')} {page.total}
            </NimiText>
          )}
          <ul className={view === 'friends'
            ? 'divide-y divide-[var(--nimi-border-subtle)] rounded-[var(--nimi-radius-md)] border border-[var(--nimi-border-subtle)] bg-[var(--nimi-surface-panel)] px-4 py-1'
            : 'space-y-0.5'}>
            {page.items.map((person) => (
              <li key={person.id}>
                <div className={view === 'friends' ? 'ac-person-row' : 'flex min-h-[52px] items-center gap-2.5 px-2.5 py-2 text-sm'}>
                  {view === 'friends' ? <AccountAvatar user={person} /> : (
                    <Avatar
                      seed={person.id}
                      alt={person.displayName || person.handle || c('deletedUser')}
                      src={person.isDeleted ? null : person.avatarUrl}
                      className="h-9 w-9"
                    />
                  )}
                  <div className="ac-person-copy">
                    <strong>
                      {person.isDeleted ? c('deletedUser') : person.displayName || person.handle}
                    </strong>
                    {!person.isDeleted && person.handle ? (
                      <span>@{accountHandle(person.handle)}</span>
                    ) : null}
                    {!person.isDeleted && view === 'friends' && (person.requestMessage || person.bio) ? (
                      <p>{person.requestMessage || person.bio}</p>
                    ) : null}
                  </div>
                  <div className="ac-person-actions">
                    {view === 'friends' && (() => {
                      const personName = person.isDeleted
                        ? c('deletedUser')
                        : person.displayName || (person.handle ? `@${accountHandle(person.handle)}` : '');
                      const isMenuOpen = openMenuId === person.id;
                      const menuAriaLabel = personName ? `${c('actions')} · ${personName}` : c('actions');
                      return (
                        <div
                          className="ac-person-menu"
                          ref={(node) => {
                            if (node) menuContainerRefs.current.set(person.id, node);
                            else menuContainerRefs.current.delete(person.id);
                          }}
                        >
                          <button
                            ref={(node) => {
                              if (node) menuTriggerRefs.current.set(person.id, node);
                              else menuTriggerRefs.current.delete(person.id);
                            }}
                            type="button"
                            className="ac-person-menu-trigger"
                            aria-label={menuAriaLabel}
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                            onClick={() => setOpenMenuId((prev) => (prev === person.id ? null : person.id))}
                          >
                            <MoreHorizontal size={22} aria-hidden="true" />
                          </button>
                          <AnimatePresence>
                            {isMenuOpen ? (
                              <motion.div
                                role="menu"
                                className="ac-person-menu-panel"
                                {...menuMotion}
                                style={{ ...menuMotion.style, transformOrigin: 'top right' }}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={Boolean(busy)}
                                  onClick={(event) => reviewAction(person, 'remove', event.currentTarget)}
                                >
                                  {c('remove')}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={Boolean(busy) || person.isDeleted}
                                  onClick={(event) => reviewAction(person, 'block', event.currentTarget)}
                                >
                                  {c('block')}
                                </button>
                              </motion.div>
                            ) : null}
                          </AnimatePresence>
                        </div>
                      );
                    })()}
                  </div>
                </div>
                {!person.isDeleted && person.requestMessage && view !== 'friends' && (
                  <p className="mx-3 mb-2 ml-[62px] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg bg-[var(--nimi-surface-panel)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--nimi-text-secondary)]">
                    {person.requestMessage}
                  </p>
                )}
                {(view === 'received' || view === 'sent') && (
                  <HomeFriendRequestActions
                    view={view}
                    busy={Boolean(busy)}
                    deleted={person.isDeleted}
                    labels={{
                      accept: c('accept'), reject: c('reject'), cancel: c('cancelRequest'),
                      awaiting: zh ? '等待对方确认' : 'Awaiting confirmation',
                    }}
                    onAction={(kind) => void action(person, kind)}
                  />
                )}
                {view === 'blocked' && (
                  <div className="space-y-2 px-3 pb-2.5 pl-[62px]">
                    <HomeBlockedActions
                      label={c('unblock')}
                      busy={Boolean(busy)}
                      onUnblock={(button) => reviewAction(person, 'unblock', button)}
                    />
                  </div>
                )}
                {confirm?.person.id === person.id ? (
                  <div
                    ref={confirmation}
                    className="ac-inline-confirm"
                    role="group"
                    tabIndex={-1}
                    aria-labelledby={`confirm-${person.id}`}
                  >
                    <p id={`confirm-${person.id}`}>
                      <strong>{person.displayName || person.handle}</strong>
                      {' · '}
                      {c(
                        confirm.action === 'remove'
                          ? 'confirmRemove'
                          : confirm.action === 'block'
                            ? 'confirmBlock'
                            : 'confirmUnblock',
                      )}
                    </p>
                    <div className="ac-actions">
                      <Button
                        size="sm"
                        tone="danger"
                        disabled={Boolean(busy)}
                        onClick={() => void action(confirm.person, confirm.action)}
                      >
                        {c(confirm.action)}
                      </Button>
                      <Button
                        size="sm"
                        tone="secondary"
                        disabled={Boolean(busy)}
                        onClick={() => {
                          setConfirm(null);
                          actionOrigin.current?.focus();
                        }}
                      >
                        {c('cancel')}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {page?.nextCursor ? (
        <Button
          className="self-center"
          tone="secondary"
          disabled={loading || Boolean(busy)}
          onClick={() => void load(page.nextCursor!)}
        >
          {loading ? c('loading') : c('more')}
        </Button>
      ) : null}
    </div>
  );
}
