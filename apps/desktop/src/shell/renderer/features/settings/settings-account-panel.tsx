import { useCallback, useEffect, useRef } from 'react';
import { selectMediaImage } from '@nimiplatform/kit/features/media/headless';
import { uploadNimiRealmResourceFile } from '@nimiplatform/sdk/realm';
import { Button, InlineAlert } from '@nimiplatform/kit/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAppStore, useAppStoreApi, useHomeNavigation } from '../../app-shell/providers/app-store.js';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';
import { useRealmSocialData } from '../social/data/realm-social-data-context.js';
import { useCurrentUserProfileProjection } from '../profile/current-user-profile.js';
import { toHumanProfileData } from '../profile/profile-model.js';
import { PublicProfileEditor } from '../profile/public-profile-editor.js';
import { privacySettingsOptions } from './settings-privacy-page.js';
import { openHomeSettings } from './settings-entry.js';
import { Card, PageShell } from './settings-layout-components.js';

// @nimi-authority: rule.nimi.desktop.product-surfaces.r030
export function ProfilePage() {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  const navigation = useHomeNavigation();
  const social = useRealmSocialData();
  const store = useAppStoreApi();
  const applyCurrentUserProfile = useAppStore((state) => state.applyCurrentUserProfile);
  const environment = useAppStore((state) => String(state.auth.user?.realmEnvironmentId || ''));
  const accountId = useAppStore((state) => String(state.auth.user?.id || ''));
  const realmBaseUrl = useAppStore((state) => String(state.runtimeDefaults?.realm.realmBaseUrl || ''));
  const { query, queryKey } = useCurrentUserProfileProjection();
  const queryClient = useQueryClient();
  const operations = useRef(new Set<NonNullable<ReturnType<typeof captureAccountActionScope>>>());
  const pendingWebHandleSync = useRef(false);

  useEffect(() => () => {
    for (const scope of operations.current) scope.dispose();
    operations.current.clear();
  }, []);

  const refreshProfileAfterWebHandoff = useCallback(() => {
    if (!pendingWebHandleSync.current) return;
    pendingWebHandleSync.current = false;
    void queryClient.invalidateQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey: ['user-profile'] });
    void queryClient.invalidateQueries({ queryKey: ['human-profile-detail'] });
    void queryClient.invalidateQueries({ queryKey: ['contacts'] });
  }, [queryClient, queryKey]);

  useEffect(() => {
    const events = bindings.app?.events;
    if (!events) return undefined;
    const stopFocus = events.subscribeWindowFocus?.((focused) => {
      if (focused) refreshProfileAfterWebHandoff();
    });
    const stopVisibility = events.subscribeDocumentVisibility?.((visible) => {
      if (visible) refreshProfileAfterWebHandoff();
    });
    return () => {
      stopFocus?.();
      stopVisibility?.();
    };
  }, [bindings, refreshProfileAfterWebHandoff]);

  const privacyOptions = {
    ...privacySettingsOptions(bindings.sdk, realmBaseUrl, accountId),
    staleTime: 0,
    retry: false,
  };
  const privacyQuery = useQuery({ ...privacyOptions, enabled: Boolean(accountId) });

  const begin = () => {
    const scope = captureAccountActionScope(store);
    if (!scope || scope.accountId !== accountId || scope.realmBaseUrl !== queryKey[1]
      || scope.realmEnvironmentId !== environment || store.getState().auth.authorizationRevision !== queryKey[4]) {
      scope?.dispose();
      throw new Error(t('Profile.accountUnavailable'));
    }
    operations.current.add(scope);
    return scope;
  };
  const finish = (scope: NonNullable<ReturnType<typeof captureAccountActionScope>>) => {
    operations.current.delete(scope);
    scope.dispose();
  };

  if (!query.data || query.data.id !== accountId) {
    return (
      <PageShell title={t('Profile.pageTitle')} description={t('Profile.pageDescription')}>
        <Card>
          {query.isError ? (
            <div className="flex flex-col items-start gap-3">
              <InlineAlert tone="danger">{t('Profile.profileLoadFailed')}</InlineAlert>
              <Button tone="secondary" size="sm" onClick={() => { void query.refetch(); }}>{t('Common.retry')}</Button>
            </div>
          ) : (
            <p role="status">{t('Common.loading')}</p>
          )}
        </Card>
      </PageShell>
    );
  }

  const profile = toHumanProfileData(query.data);
  return (
    <PublicProfileEditor
      key={queryKey.slice(0, 4).join('|')}
      profile={profile}
      profileVisibility={privacyQuery.data?.profileVisibility ?? null}
      onCopyHandle={bindings.app?.commands?.writeClipboardText
        ? (handle) => bindings.app.commands.writeClipboardText(handle)
        : undefined}
      onManageUsernameInWeb={bindings.app?.commands?.openAccountManagement
        ? async () => {
          await bindings.app.commands.openAccountManagement('profile');
          pendingWebHandleSync.current = true;
        }
        : undefined}
      onOpenPrivacy={() => { void openHomeSettings(navigation, 'privacy'); }}
      onOpenFullProfile={() => { void navigation.push({ id: 'profile', profileId: accountId }); }}
      onSave={async (patch) => {
        const scope = begin();
        try {
          const updated = await social.updateUserProfile(patch);
          if (!scope.isCurrent()) return null;
          queryClient.setQueryData(queryKey, updated);
          applyCurrentUserProfile({ ...updated }, environment);
          void queryClient.invalidateQueries({ queryKey: ['user-profile'] });
          void queryClient.invalidateQueries({ queryKey: ['human-profile-detail'] });
          void queryClient.invalidateQueries({ queryKey: ['contacts'] });
          return toHumanProfileData(updated);
        } finally {
          finish(scope);
        }
      }}
      onUploadAvatar={async (file) => {
        const scope = begin();
        try {
          const { profileVisibility } = await queryClient.fetchQuery(privacyOptions);
          if (!scope.isCurrent()) return null;
          const uploaded = await uploadNimiRealmResourceFile(bindings.sdk.realm(), {
            kind: 'image',
            file,
            fileName: file.name,
            deliveryAccess: profileVisibility === 'PUBLIC' ? 'PUBLIC' : 'SIGNED',
            destination: { kind: 'profile', objectId: accountId, purpose: 'avatar' },
            failureMessage: t('Profile.avatarUploadFailed'),
            options: { signal: scope.signal },
            cancelOnAbort: false,
          });
          if (!scope.isCurrent()) return null;
          const avatarMedia = uploaded.resource.delivery;
          const avatarUrl = selectMediaImage(avatarMedia, 'avatar')?.src;
          if (!avatarUrl) throw new Error(t('Profile.avatarUploadFailed'));
          const { resourceId, session: { requestId } } = uploaded;
          return {
            avatarUrl, avatarMedia, avatarResourceId: resourceId,
            cancel: async () => {
              const cancellation = begin();
              try {
                const receipt = await bindings.sdk.realm().resources.cancelResourceUpload({
                  path: { resourceId }, body: { requestId },
                }, { signal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(5000)]) });
                const upload = receipt.deliveryStatus.upload;
                return cancellation.isCurrent() && receipt.id === resourceId
                  && upload?.requestId === requestId && upload.state === 'CANCELED';
              } finally {
                finish(cancellation);
              }
            },
          };
        } finally {
          finish(scope);
        }
      }}
    />
  );
}
