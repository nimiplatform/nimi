import type { DemoZhiyuAgentClient } from '../components/demo-zhiyu-agent-center.js';

/** Visitor-session state for the same Local Agent across Home and App replicas. */
export function createDemoAgentClients() {
  const clients = new Map<string, DemoZhiyuAgentClient>();
  const pendingTurns = new Map<string, number>();
  return {
    has(id: string) { return clients.has(id); },
    get(id: string, create: () => DemoZhiyuAgentClient) {
      let client = clients.get(id);
      if (!client) {
        client = create();
        const turns = pendingTurns.get(id);
        if (turns) {
          client.noteConversationTurn(turns);
          pendingTurns.delete(id);
        }
        clients.set(id, client);
      }
      return client;
    },
    // Home and Zhiyu can send messages before either window opens Agent Center.
    noteConversationTurn(id: string) {
      const client = clients.get(id);
      if (client) client.noteConversationTurn();
      else pendingTurns.set(id, (pendingTurns.get(id) ?? 0) + 1);
    },
    clear() {
      clients.clear();
      pendingTurns.clear();
    },
  };
}
