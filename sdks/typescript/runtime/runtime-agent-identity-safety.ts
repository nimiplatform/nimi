import {
  projectRuntimeLocalAgentIdentity,
  type RuntimeLocalAgentIdentityInput,
} from './agent-local-identity';
import { normalizeNimiRuntimeAgentText } from './runtime-agent-values';

export const NIMI_RUNTIME_AGENT_IDENTITY_SAFETY_SCHEMA_VERSION = 1;

export type NimiRuntimeAgentIdentitySafetyState = 'ready' | 'blocked';

export interface NimiRuntimeAgentIdentitySafetyInput {
  readonly identity?: RuntimeLocalAgentIdentityInput;
  readonly conversationAnchorId?: string | null;
  readonly observedAt?: string;
}

export interface NimiRuntimeAgentIdentitySafetyIdentity {
  readonly state: 'ready' | 'blocked';
  readonly ownerUserId: string | null;
  readonly runtimeSourceRef: string | null;
  readonly localAgentRef: string | null;
  readonly conversationAnchorId: string | null;
  readonly reasonCode: string;
  readonly source: 'runtime-agent-local-identity';
}

export interface NimiRuntimeAgentIdentitySafetyProjection {
  readonly schemaVersion: typeof NIMI_RUNTIME_AGENT_IDENTITY_SAFETY_SCHEMA_VERSION;
  readonly observedAt: string;
  readonly state: NimiRuntimeAgentIdentitySafetyState;
  readonly identity: NimiRuntimeAgentIdentitySafetyIdentity;
}

export function projectNimiRuntimeAgentIdentitySafety(
  input: NimiRuntimeAgentIdentitySafetyInput,
): NimiRuntimeAgentIdentitySafetyProjection {
  const identity = projectIdentity(input.identity, input.conversationAnchorId);
  return {
    schemaVersion: NIMI_RUNTIME_AGENT_IDENTITY_SAFETY_SCHEMA_VERSION,
    observedAt: normalizeNimiRuntimeAgentText(input.observedAt) || new Date(0).toISOString(),
    state: identity.state,
    identity,
  };
}

function projectIdentity(
  identityInput: RuntimeLocalAgentIdentityInput | undefined,
  conversationAnchorId: string | null | undefined,
): NimiRuntimeAgentIdentitySafetyIdentity {
  try {
    const identity = identityInput ? projectRuntimeLocalAgentIdentity(identityInput) : null;
    if (!identity) {
      return blockedIdentity('runtime-agent-local-identity-required');
    }
    return {
      state: 'ready',
      ownerUserId: identity.ownerUserId,
      runtimeSourceRef: identity.runtimeSourceRef,
      localAgentRef: identity.localAgentRef,
      conversationAnchorId: normalizeNimiRuntimeAgentText(conversationAnchorId) || null,
      reasonCode: 'runtime-agent-local-identity-ready',
      source: 'runtime-agent-local-identity',
    };
  } catch {
    return blockedIdentity('runtime-agent-local-identity-invalid');
  }
}

function blockedIdentity(reasonCode: string): NimiRuntimeAgentIdentitySafetyIdentity {
  return {
    state: 'blocked',
    ownerUserId: null,
    runtimeSourceRef: null,
    localAgentRef: null,
    conversationAnchorId: null,
    reasonCode,
    source: 'runtime-agent-local-identity',
  };
}
