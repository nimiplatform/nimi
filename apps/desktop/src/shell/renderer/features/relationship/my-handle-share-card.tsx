import { HomeHandleShareCard } from '@nimiplatform/home-shell-ui';
import { useTranslation } from 'react-i18next';
import { useDesktopRendererBindings } from '../../renderer/binding-context.js';

export function MyHandleShareCard({ handle, title }: { handle: string; title?: string }) {
  const { t } = useTranslation();
  const bindings = useDesktopRendererBindings();
  return (
    <HomeHandleShareCard
      handle={handle}
      title={title ?? t('Relationship.contacts.myUsernameLabel')}
      labels={{
        copy: t('Relationship.contacts.copyUsername'),
        copied: t('Relationship.contacts.usernameCopied'),
        failed: t('Relationship.contacts.copyUsernameFailed'),
      }}
      onCopy={async (value) => {
        if (bindings.app?.commands?.writeClipboardText) {
          await bindings.app.commands.writeClipboardText(value);
        } else {
          await navigator.clipboard.writeText(value);
        }
      }}
    />
  );
}
