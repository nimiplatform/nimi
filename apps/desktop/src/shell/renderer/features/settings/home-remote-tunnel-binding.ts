import {
  AppPackageSourceClass,
  type CommittedAppRelease,
  type ConfirmRemoteSourceRequest,
  type ConfirmRemoteSourceResponse,
  type RemoteAccessSource,
} from '@nimiplatform/sdk/runtime/wire-types';

export interface TunnelInstallationCandidate {
  readonly launchSelector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly version: string;
  readonly releaseRef: string;
  readonly sourceClass: AppPackageSourceClass;
  readonly isLocalDevelopment?: boolean;
}

export interface TunnelLocalDevelopmentCandidateInput {
  readonly selector: string;
  readonly appId: string;
  readonly displayName: string;
  readonly canonicalProjectRoot: string;
  readonly shell: 'electron';
}

export type TunnelBindingStatus =
  | 'not-required'
  | 'loading'
  | 'error'
  | 'no-installations'
  | 'single-auto-selected'
  | 'choice-required'
  | 'selected';

export interface TunnelBindingResolution {
  readonly required: boolean;
  readonly status: TunnelBindingStatus;
  readonly candidates: readonly TunnelInstallationCandidate[];
  readonly selectedLaunchSelector: string | undefined;
  readonly canApprove: boolean;
}

export interface ConfirmRemoteSourceWithBindingInput {
  readonly pendingRequestId: string;
  readonly expectedBindingId: string;
  readonly boundWakeLaunchSelector?: string;
}

export interface ConfirmRemoteSourceRpcPort {
  confirmRemoteSource(request: ConfirmRemoteSourceRequest): Promise<ConfirmRemoteSourceResponse>;
}

export function requiresTunnelInstallationBinding(
  source: Pick<RemoteAccessSource, 'officialManager' | 'appAccess'>,
): boolean {
  return !source.officialManager && source.appAccess.includes('remote.tunnel');
}

export function decodeInstallationLaunchSelector(raw: Uint8Array | undefined): string | null {
  if (!raw || raw.byteLength === 0) return null;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    if (!decoded || decoded.trim() !== decoded || /[\r\n\0]/u.test(decoded)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function sourceClassRank(candidate: Pick<TunnelInstallationCandidate, 'sourceClass' | 'isLocalDevelopment'>): number {
  if (candidate.isLocalDevelopment) return 2;
  return candidate.sourceClass === AppPackageSourceClass.VERIFIED ? 0 : 1;
}

export function extractInstalledWakeCapableSelectors(
  releases: readonly CommittedAppRelease[],
): ReadonlySet<string> {
  const selectors = new Set<string>();
  for (const release of releases) {
    if (
      release.sourceClass !== AppPackageSourceClass.VERIFIED
      && release.sourceClass !== AppPackageSourceClass.USER_IMPORTED
    ) {
      continue;
    }
    if (release.programFilesMissing) continue;
    const selector = decodeInstallationLaunchSelector(release.launchSelector);
    if (selector) selectors.add(selector);
  }
  return selectors;
}

export function extractTunnelInstallationCandidates(
  appId: string,
  releases: readonly CommittedAppRelease[],
  localDevRegistrations: readonly TunnelLocalDevelopmentCandidateInput[] = [],
): readonly TunnelInstallationCandidate[] {
  const seen = new Set<string>();
  const candidates: TunnelInstallationCandidate[] = [];
  for (const release of releases) {
    if (release.appId !== appId) continue;
    if (
      release.sourceClass !== AppPackageSourceClass.VERIFIED
      && release.sourceClass !== AppPackageSourceClass.USER_IMPORTED
    ) {
      continue;
    }
    if (release.programFilesMissing) continue;
    const launchSelector = decodeInstallationLaunchSelector(release.launchSelector);
    if (!launchSelector || seen.has(launchSelector)) continue;
    seen.add(launchSelector);
    candidates.push({
      launchSelector,
      appId: release.appId,
      displayName: release.displayName.trim() || release.appId,
      version: release.version.trim(),
      releaseRef: release.releaseRef.trim(),
      sourceClass: release.sourceClass,
    });
  }
  for (const registration of localDevRegistrations) {
    if (registration.appId !== appId || registration.shell !== 'electron') continue;
    const selector = registration.selector.trim();
    if (!selector || seen.has(selector)) continue;
    seen.add(selector);
    candidates.push({
      launchSelector: selector,
      appId: registration.appId,
      displayName: registration.displayName.trim() || registration.appId,
      version: '',
      releaseRef: registration.canonicalProjectRoot.trim(),
      sourceClass: AppPackageSourceClass.UNSPECIFIED,
      isLocalDevelopment: true,
    });
  }
  candidates.sort(
    (left, right) =>
      sourceClassRank(left) - sourceClassRank(right)
      || left.displayName.localeCompare(right.displayName)
      || left.version.localeCompare(right.version)
      || left.releaseRef.localeCompare(right.releaseRef)
      || left.launchSelector.localeCompare(right.launchSelector),
  );
  return candidates;
}

export function resolveTunnelBindingSelection(input: {
  readonly requiresTunnel: boolean;
  readonly loading: boolean;
  readonly error: boolean;
  readonly candidates: readonly TunnelInstallationCandidate[];
  readonly selectedLaunchSelector?: string;
}): TunnelBindingResolution {
  if (!input.requiresTunnel) {
    return {
      required: false,
      status: 'not-required',
      candidates: [],
      selectedLaunchSelector: undefined,
      canApprove: true,
    };
  }
  if (input.loading) {
    return {
      required: true,
      status: 'loading',
      candidates: [],
      selectedLaunchSelector: undefined,
      canApprove: false,
    };
  }
  if (input.error) {
    return {
      required: true,
      status: 'error',
      candidates: [],
      selectedLaunchSelector: undefined,
      canApprove: false,
    };
  }
  if (input.candidates.length === 0) {
    return {
      required: true,
      status: 'no-installations',
      candidates: [],
      selectedLaunchSelector: undefined,
      canApprove: false,
    };
  }
  if (input.candidates.length === 1) {
    return {
      required: true,
      status: 'single-auto-selected',
      candidates: input.candidates,
      selectedLaunchSelector: input.candidates[0]!.launchSelector,
      canApprove: true,
    };
  }
  const explicit = input.selectedLaunchSelector;
  const matched = explicit
    ? input.candidates.find((candidate) => candidate.launchSelector === explicit)
    : undefined;
  if (matched) {
    return {
      required: true,
      status: 'selected',
      candidates: input.candidates,
      selectedLaunchSelector: matched.launchSelector,
      canApprove: true,
    };
  }
  return {
    required: true,
    status: 'choice-required',
    candidates: input.candidates,
    selectedLaunchSelector: undefined,
    canApprove: false,
  };
}

export function confirmRemoteSourceWithBinding(
  remoteAccess: ConfirmRemoteSourceRpcPort,
  input: ConfirmRemoteSourceWithBindingInput,
): Promise<ConfirmRemoteSourceResponse> {
  const bound = typeof input.boundWakeLaunchSelector === 'string' && input.boundWakeLaunchSelector.length > 0
    ? input.boundWakeLaunchSelector
    : undefined;
  const request = bound
    ? {
        pendingRequestId: input.pendingRequestId,
        expectedBindingId: input.expectedBindingId,
        boundWakeLaunchSelector: bound,
      }
    : {
        pendingRequestId: input.pendingRequestId,
        expectedBindingId: input.expectedBindingId,
      };
  return remoteAccess.confirmRemoteSource(request as ConfirmRemoteSourceRequest);
}
