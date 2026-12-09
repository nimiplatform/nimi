import { defineEntry } from '@earendil-works/pi-durable';

export type HomeMessage = { role: 'user' | 'assistant'; text: string };
export const HomeHistory = defineEntry<{ messages: HomeMessage[] }>('nimi.home-chat-history');
