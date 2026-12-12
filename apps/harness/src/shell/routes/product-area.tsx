import { getNimiShell, type NimiAppScope } from '@nimiplatform/app-shell';
import { Conversations } from '../../product/conversations.js';
import { useAppNavigation } from './app-navigation.js';

export function ProductArea({ scope }: { scope: NimiAppScope }) {
  const { sidebarVisible } = useAppNavigation();
  return (
    <Conversations
      appScope={scope}
      sidebarVisible={sidebarVisible}
      openTranscription={() => getNimiShell()?.openCenter({ section: 'models', slotId: 'transcription' })}
      openPartnerSettings={() => getNimiShell()?.openCenter({ section: 'agents' })}
    />
  );
}
