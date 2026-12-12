import { getNimiShell } from '@nimiplatform/app-shell';
import { Conversations } from '../../product/conversations.js';
import { useAppNavigation } from './app-navigation.js';

export function ProductArea() {
  const { sidebarVisible } = useAppNavigation();
  return (
    <Conversations
      sidebarVisible={sidebarVisible}
      openModels={() => getNimiShell()?.openCenter({ section: 'models' })}
      openPartnerSettings={() => getNimiShell()?.openCenter({ section: 'agents' })}
    />
  );
}
