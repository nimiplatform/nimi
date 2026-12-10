export type LocalDevelopmentRegistration = {
  readonly receiverSelectorDigest?: string;
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly shell: 'electron';
  readonly appAccess: readonly string[];
  readonly aiConfigAllowedRoutes: readonly ('local' | 'cloud' | 'external')[];
  /** App-declared capability_contract_refs from nimi.app.yaml; presentation grouping only. */
  readonly capabilityContractRefs: readonly string[];
  readonly sourceGeneration: number;
  readonly declarationGeneration: number;
  readonly registeredAtUnixMs: number;
  readonly updatedAtUnixMs: number;
};

export type LocalDevelopmentRun = {
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly shell: 'electron';
  readonly state: string;
  readonly message: string;
  readonly reasonCode?: string;
  readonly retryable: boolean;
  readonly hostGeneration: number;
};

export type LocalDevelopmentWebRun = {
  readonly runId: string;
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly origin: string;
  readonly shell: 'web';
  readonly state: 'running';
  readonly startedAtUnixMs: number;
};

export type LocalDevelopmentWebRegistration = {
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly shell: 'web';
  readonly appAccess: readonly string[];
  readonly capabilityContractRefs: readonly string[];
  readonly sourceGeneration: number;
  readonly declarationGeneration: number;
  readonly registeredAtUnixMs: number;
  readonly updatedAtUnixMs: number;
};

export type LocalDevelopmentWebApproval = {
  readonly requestId: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly origin: string;
  readonly appAccess: readonly string[];
  readonly capabilityContractRefs: readonly string[];
  readonly accountDisplayName: string;
  readonly createdAtUnixMs: number;
};
