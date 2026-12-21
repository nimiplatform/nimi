import {
  parseNimiPortableAIProfile,
  serializeNimiPortableAIProfile,
  type NimiPortableAIProfile,
  type NimiPortableAIProfileInput,
  type NimiPortableAIProfileLoadoutAxis,
} from '@nimiplatform/sdk/ai';
import type { NimiJsonObject } from '@nimiplatform/sdk/contracts';
import { createNimiError } from '@nimiplatform/sdk/types';
import type {
  NimiLoadoutRecipe,
  NimiMachineLoadout,
  NimiRuntimeLocalVerifiedAssetDescriptor,
  NimiRuntimeModelAssetRecord,
} from '@nimiplatform/sdk/runtime';

export type RuntimeConfigAIProfileTransferAxis = {
  readonly capabilityContract: string;
  readonly slotId: string;
  readonly contentId: string;
  readonly expectedHash: string;
  readonly displayLabel: string;
  readonly sizeBytes: number;
  readonly state: 'matched' | 'download-required' | 'content-only' | 'hash-mismatch';
  readonly modelAssetId?: string;
  readonly templateId?: string;
  readonly source?: NimiPortableAIProfileLoadoutAxis['source'];
  readonly reasonCode?: string;
};

export type RuntimeConfigAIProfileTransferCapability = {
  readonly capabilityContract: string;
  readonly recipeId: string;
  readonly state: 'ready' | 'upgrade-required';
  readonly recipe?: NimiLoadoutRecipe;
  readonly axes: readonly RuntimeConfigAIProfileTransferAxis[];
  readonly reasonCode?: string;
};

export type RuntimeConfigAIProfileTransferPlan = {
  readonly bindingProfile?: NimiPortableAIProfile;
  readonly profile: NimiPortableAIProfile;
  readonly capabilities: readonly RuntimeConfigAIProfileTransferCapability[];
  readonly downloads: readonly RuntimeConfigAIProfileTransferAxis[];
  readonly totalDownloadBytes: number | null;
  readonly networkStarted: false;
};

export type RuntimeConfigLoadoutExportPortability = {
  readonly status: 'auto-downloadable' | 'manual-import-required';
  readonly manualSlotIds: readonly string[];
  readonly reason: 'all-downloadable' | 'missing-source' | 'uncataloged-multifile';
};

/**
 * Projects whether a recipient can download every bound model file of a shared
 * Loadout automatically on a fresh device, following the exact same rule as
 * `planRuntimeConfigAIProfileTransfer` (`rule.nimi.runtime.local-compute.r028`).
 */
// @nimi-authority: rule.nimi.runtime.local-compute.r028
export function classifyRuntimeConfigLoadoutExportPortability(input: {
  readonly loadout: NimiMachineLoadout;
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
  readonly verifiedAssets: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
}): RuntimeConfigLoadoutExportPortability {
  const assetsById = new Map(input.assets.map((asset) => [asset.modelAssetId, asset]));
  const manualSlotIds: string[] = [];
  let sawMissingSource = false;
  let sawUncatalogedMultifile = false;
  for (const axis of input.loadout.modelAxes) {
    if (axis.resolution === 'not-configured') continue;
    if (axis.presence === 'optional-conditional' && !axis.modelAssetId) continue;
    const asset = axis.modelAssetId ? assetsById.get(axis.modelAssetId) : undefined;
    if (!asset || asset.contentId !== axis.expectedContentId) {
      manualSlotIds.push(axis.slotId);
      sawMissingSource = true;
      continue;
    }
    const entry = verifiedModelAssetEntry(asset);
    const repo = textFact(asset.provenance?.source_repo);
    const revision = textFact(asset.provenance?.source_revision);
    if (!entry || !repo || !revision) {
      manualSlotIds.push(axis.slotId);
      sawMissingSource = true;
      continue;
    }
    const entryHash = exactSHA256(entry.sha256, `${input.loadout.displayName}: ${axis.slotId}`);
    if (asset.contentId !== entryHash) {
      const descriptor = verifiedDescriptorForPortableSource(
        { repo, revision, file: entry.relativePath, sizeBytes: asset.totalSizeBytes },
        entryHash,
        asset.contentId,
        input.verifiedAssets,
      );
      if (!descriptor?.templateId) {
        manualSlotIds.push(axis.slotId);
        sawUncatalogedMultifile = true;
      }
    }
  }
  if (manualSlotIds.length === 0) {
    return Object.freeze({ status: 'auto-downloadable' as const, manualSlotIds: Object.freeze([]), reason: 'all-downloadable' as const });
  }
  return Object.freeze({
    status: 'manual-import-required' as const,
    manualSlotIds: Object.freeze(manualSlotIds),
    reason: sawUncatalogedMultifile && !sawMissingSource ? 'uncataloged-multifile' as const : 'missing-source' as const,
  });
}

export function portableAxesFromSavedLoadout(loadout: NimiMachineLoadout, assets: ReadonlyMap<string, NimiRuntimeModelAssetRecord>): NimiPortableAIProfileLoadoutAxis[] {
  return loadout.modelAxes
    .filter((axis) => {
      if (axis.resolution === 'not-configured') return false;
      // An optional-conditional slot that stays unbound is legally absent
      // from the export; a required slot without a binding fails below.
      return axis.presence !== 'optional-conditional' || Boolean(axis.modelAssetId);
    })
    .map((axis) => {
      if (!axis.modelAssetId) {
        throw new Error(`${loadout.displayName}: ${axis.slotId} requires a bound model but has none.`);
      }
      const asset = assets.get(axis.modelAssetId);
      if (!asset || asset.contentId !== axis.expectedContentId) {
        throw new Error(`${loadout.displayName}: ${axis.slotId} has no matching verified ModelAsset.`);
      }
      const entry = verifiedModelAssetEntry(asset);
      if (!entry) throw new Error(`${loadout.displayName}: ${axis.slotId} has no verified payload file.`);
      const repo = textFact(asset.provenance?.source_repo);
      const revision = textFact(asset.provenance?.source_revision);
      const portableSource = Boolean(repo && revision);
      return Object.freeze({
        slotId: axis.slotId,
        contentId: asset.contentId as `sha256:${string}`,
        expectedHash: exactSHA256(entry.sha256, `${loadout.displayName}: ${axis.slotId}`),
        ...(portableSource ? {
          source: Object.freeze({
            repo,
            revision,
            file: entry.relativePath,
            sizeBytes: asset.totalSizeBytes,
          }),
        } : {}),
      });
    })
    .sort((left, right) => left.slotId.localeCompare(right.slotId));
}

// @nimi-authority: rule.nimi.runtime.local-compute.r028
export function exportRuntimeConfigAIProfileFromLoadouts(input: {
  readonly profileId: string;
  readonly title: string;
  readonly loadouts: readonly NimiMachineLoadout[];
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
}): { readonly profile: NimiPortableAIProfile; readonly artifactJson: string } {
  if (input.loadouts.length === 0) throw new Error('Select at least one Loadout to export.');
  const assets = new Map(input.assets.map((asset) => [asset.modelAssetId, asset]));
  const capabilities: Record<string, NimiPortableAIProfile['capabilities'][string]> = {};
  for (const loadout of input.loadouts) {
    if (capabilities[loadout.capabilityContract]) {
      throw new Error(`Only one Loadout per capability can be exported: ${loadout.capabilityContract}.`);
    }
    const axes = portableAxesFromSavedLoadout(loadout, assets);
    const portableOptions = portableJsonObject(loadout.options);
    capabilities[loadout.capabilityContract] = Object.freeze({
      route: 'local',
      requiredFeatures: Object.freeze([...loadout.configuredFeatures]),
      implementation: Object.freeze({
        ...loadout.implementation,
        supportedFeatures: Object.freeze([...loadout.implementationSupportedFeatures]),
      }),
      driverPortableConfig: portableOptions,
      loadout: Object.freeze({
        recipeId: loadout.recipeId,
        axes: Object.freeze(axes),
        options: portableOptions,
      }),
    });
  }
  const profile = parseNimiPortableAIProfile({
    profileId: input.profileId,
    title: input.title,
    capabilities,
    displayMetadata: { exportedLoadoutCount: input.loadouts.length },
  });
  return Object.freeze({ profile, artifactJson: serializeNimiPortableAIProfile(profile) });
}

/** Resolve a verified bundle's acquisition hint to the entry the Driver will open.
 * The portable artifact keeps its original source and digest for sharing. */
export function resolvePortableProfileEntries(profile: NimiPortableAIProfile, catalog: readonly NimiRuntimeLocalVerifiedAssetDescriptor[]): NimiPortableAIProfile {
  const capabilities = Object.fromEntries(Object.entries(profile.capabilities).map(([contract, capability]) => {
    if (capability.route !== 'local' || !capability.loadout) return [contract, capability];
    const axes = capability.loadout.axes.map(axis => {
      if (!axis.source) return axis;
      const descriptor = verifiedDescriptorForPortableSource(axis.source, axis.expectedHash, axis.contentId, catalog);
      if (!descriptor || descriptor.entry === axis.source.file) return axis;
      const hash = descriptor.hashes[descriptor.entry];
      if (!hash) throw new Error(`Missing entry digest for ${descriptor.templateId}`);
      return { ...axis, expectedHash: exactSHA256(hash, descriptor.entry), source: { ...axis.source, file: descriptor.entry } };
    });
    return [contract, { ...capability, loadout: { ...capability.loadout, axes } }];
  }));
  return { ...profile, capabilities };
}

export async function planRuntimeConfigAIProfileTransfer(input: {
  readonly profile: NimiPortableAIProfileInput;
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
  readonly recipes: readonly NimiLoadoutRecipe[];
  readonly verifiedAssets: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
}): Promise<RuntimeConfigAIProfileTransferPlan> {
  const profile = parseNimiPortableAIProfile(input.profile);
  const assetsByContent = new Map<string, NimiRuntimeModelAssetRecord[]>();
  for (const asset of input.assets) {
    const list = assetsByContent.get(asset.contentId);
    if (list) list.push(asset);
    else assetsByContent.set(asset.contentId, [asset]);
  }
  const capabilities: RuntimeConfigAIProfileTransferCapability[] = [];
  const bindingProfile = resolvePortableProfileEntries(profile, input.verifiedAssets);
  for (const [capabilityContract, capability] of Object.entries(bindingProfile.capabilities)) {
    if (capability.route !== 'local' || !capability.loadout) continue;
    const recipe = input.recipes.find((item) =>
      item.capabilityContract === capabilityContract && item.recipeId === capability.loadout?.recipeId);
    const slots = new Map(recipe?.slots.map(slot => [slot.slotId, slot]));
    const unknownSlot = capability.loadout.axes.some(axis => !slots.has(axis.slotId));
    const compatibleImplementation = recipe && sameImplementation(recipe, capability.implementation);
    if (!recipe || !compatibleImplementation || unknownSlot) {
      capabilities.push(Object.freeze({
        capabilityContract,
        recipeId: capability.loadout.recipeId,
        state: 'upgrade-required' as const,
        axes: Object.freeze([]),
        reasonCode: !recipe
          ? 'AI_PROFILE_RECIPE_UPGRADE_REQUIRED'
          : !compatibleImplementation
            ? 'AI_PROFILE_RECIPE_IMPLEMENTATION_MISMATCH'
            : 'AI_PROFILE_LOADOUT_SLOT_UNKNOWN',
      }));
      continue;
    }
    const axes = capability.loadout.axes.map((axis) => {
      const slot = slots.get(axis.slotId)!;
      const existingCandidates = (assetsByContent.get(axis.contentId) ?? []).filter(asset => matchesPortableAxisEntry(asset, axis));
      if (existingCandidates.length > 0) {
        const matched = matchPortableModelAsset(existingCandidates, axis);
        const existing = matched ?? [...existingCandidates].sort((a, b) => a.modelAssetId.localeCompare(b.modelAssetId))[0]!;
        const hashMatches = matched !== undefined;
        return Object.freeze({
          capabilityContract,
          slotId: axis.slotId,
          contentId: axis.contentId,
          expectedHash: axis.expectedHash,
          displayLabel: slot.displayLabel,
          sizeBytes: existing.totalSizeBytes,
          state: hashMatches ? 'matched' as const : 'hash-mismatch' as const,
          modelAssetId: existing.modelAssetId,
          ...(axis.source ? { source: axis.source } : {}),
          ...(hashMatches ? {} : { reasonCode: 'AI_PROFILE_MODEL_HASH_MISMATCH' }),
        });
      }
      const recommendationIndex = slot.recommendedContentIds.indexOf(axis.contentId);
      const recommendedTemplateId = recommendationIndex >= 0 ? slot.recommendedVariantIds[recommendationIndex] : undefined;
      const descriptor = axis.source
        ? verifiedDescriptorForPortableSource(
          axis.source,
          axis.expectedHash,
          axis.contentId,
          input.verifiedAssets,
          recommendedTemplateId,
        )
        : undefined;
      const templateId = descriptor?.templateId;
      if (axis.source) {
        if (axis.contentId !== axis.expectedHash && !templateId) {
          return Object.freeze({
            capabilityContract,
            slotId: axis.slotId,
            contentId: axis.contentId,
            expectedHash: axis.expectedHash,
            displayLabel: slot.displayLabel,
            sizeBytes: 0,
            state: 'content-only' as const,
            reasonCode: 'AI_PROFILE_MODEL_SOURCE_REQUIRED',
            source: axis.source,
          });
        }
        return Object.freeze({
          capabilityContract,
          slotId: axis.slotId,
          contentId: axis.contentId,
          expectedHash: axis.expectedHash,
          displayLabel: slot.displayLabel,
          sizeBytes: descriptor?.totalSizeBytes ?? axis.source.sizeBytes ?? 0,
          state: 'download-required' as const,
          ...(templateId ? { templateId } : {}),
          source: axis.source,
        });
      }
      return Object.freeze({
        capabilityContract,
        slotId: axis.slotId,
        contentId: axis.contentId,
        expectedHash: axis.expectedHash,
        displayLabel: slot.displayLabel,
        sizeBytes: 0,
        state: 'content-only' as const,
        reasonCode: 'AI_PROFILE_MODEL_SOURCE_REQUIRED',
      });
    });
    capabilities.push(Object.freeze({
      capabilityContract,
      recipeId: recipe.recipeId,
      state: 'ready' as const,
      recipe,
      axes: Object.freeze(axes),
    }));
  }
  const downloads = groupRuntimeConfigAIProfileDownloads(capabilities);
  return Object.freeze({
    profile, bindingProfile,
    capabilities: Object.freeze(capabilities),
    downloads,
    totalDownloadBytes: downloads.every((item) => Number.isFinite(item.sizeBytes) && item.sizeBytes > 0)
      ? downloads.reduce((total, item) => total + item.sizeBytes, 0)
      : null,
    networkStarted: false as const,
  });
}

function groupRuntimeConfigAIProfileDownloads(
  capabilities: readonly RuntimeConfigAIProfileTransferCapability[],
): readonly RuntimeConfigAIProfileTransferAxis[] {
  const grouped = new Map<string, RuntimeConfigAIProfileTransferAxis[]>();
  for (const capability of capabilities) {
    for (const axis of capability.axes) {
      const existing = grouped.get(axis.contentId);
      if (existing) existing.push(axis);
      else grouped.set(axis.contentId, [axis]);
    }
  }
  return Object.freeze([...grouped.entries()].flatMap(([contentId, occurrences]) => {
    if (occurrences.every(axis => axis.state === 'matched')) return [];
    const sourceOccurrences = occurrences.filter((axis) => axis.source);
    const firstSourceOccurrence = sourceOccurrences[0];
    if (firstSourceOccurrence) {
      for (const occurrence of sourceOccurrences.slice(1)) {
        if (normalizeHash(firstSourceOccurrence.expectedHash) !== normalizeHash(occurrence.expectedHash)
          || portableSourceIdentity(firstSourceOccurrence.source) !== portableSourceIdentity(occurrence.source)) {
          throw new Error(`AIProfile content ${contentId} has conflicting acquisition intent.`);
        }
      }
    }
    const acquisitionOccurrences = occurrences.filter((axis) => axis.state === 'download-required');
    const first = acquisitionOccurrences[0];
    if (!first) return [];
    for (const occurrence of acquisitionOccurrences.slice(1)) {
      if (!sameRuntimeConfigAIProfileAcquisitionIntent(first, occurrence)) {
        throw new Error(`AIProfile content ${contentId} has conflicting acquisition intent.`);
      }
    }
    const positiveSizes = new Set(acquisitionOccurrences
      .map((axis) => axis.sizeBytes)
      .filter((size) => Number.isFinite(size) && size > 0));
    if (positiveSizes.size > 1) {
      throw new Error(`AIProfile content ${contentId} has conflicting acquisition size facts.`);
    }
    const sizeBytes = acquisitionOccurrences.every((axis) => Number.isFinite(axis.sizeBytes) && axis.sizeBytes > 0)
      ? acquisitionOccurrences[0]!.sizeBytes
      : 0;
    return [Object.freeze({ ...first, sizeBytes })];
  }));
}

function sameRuntimeConfigAIProfileAcquisitionIntent(
  left: RuntimeConfigAIProfileTransferAxis,
  right: RuntimeConfigAIProfileTransferAxis,
): boolean {
  const leftTemplateId = textFact(left.templateId);
  const rightTemplateId = textFact(right.templateId);
  if (leftTemplateId || rightTemplateId) return leftTemplateId === rightTemplateId;
  return normalizeHash(left.expectedHash) === normalizeHash(right.expectedHash)
    && portableSourceIdentity(left.source) === portableSourceIdentity(right.source);
}

function portableSourceIdentity(source: NimiPortableAIProfileLoadoutAxis['source']): string {
  if (!source) return '';
  return JSON.stringify([
    source.repo.trim(),
    source.revision.trim(),
    source.file.trim(),
  ]);
}

export function verifiedModelAssetEntry(asset: NimiRuntimeModelAssetRecord) {
  return asset.files.find(file => normalizeRelativeFile(file.relativePath) === normalizeRelativeFile(asset.entry));
}

type PortableEntryIdentity = {
  readonly contentId: string;
  readonly expectedHash?: string;
  readonly source?: { readonly file: string };
};

function matchesPortableAxisEntry(asset: NimiRuntimeModelAssetRecord, axis: PortableEntryIdentity): boolean {
  if (!axis.source || normalizeRelativeFile(asset.entry) === normalizeRelativeFile(axis.source.file)) return true;
  // Runtime's content identity is the file digest for a single-file asset.
  return asset.files.length === 1 && axis.expectedHash !== undefined
    && normalizeHash(axis.expectedHash) === normalizeHash(axis.contentId);
}

export function matchesExpectedAxisIntegrity(asset: NimiRuntimeModelAssetRecord, axis: PortableEntryIdentity): boolean {
  if (asset.contentId !== axis.contentId) return false;
  if (!axis.source && !axis.expectedHash) return true;
  const entry = verifiedModelAssetEntry(asset);
  return Boolean(entry && matchesPortableAxisEntry(asset, axis)
    && (!axis.expectedHash || normalizeHash(entry.sha256) === normalizeHash(axis.expectedHash)));
}

export function matchPortableModelAsset(assets: readonly NimiRuntimeModelAssetRecord[], axis: PortableEntryIdentity) {
  const matches = assets.filter(asset => matchesExpectedAxisIntegrity(asset, axis))
    .sort((left, right) => left.modelAssetId.localeCompare(right.modelAssetId));
  const sourceFile = axis.source && normalizeRelativeFile(axis.source.file);
  return (sourceFile ? matches.find(asset => normalizeRelativeFile(asset.entry) === sourceFile) : undefined)
    ?? matches[0];
}

function sameImplementation(
  recipe: NimiLoadoutRecipe,
  profile: Extract<NimiPortableAIProfile['capabilities'][string], { readonly route: 'local' }>['implementation'],
): boolean {
  return profile !== undefined &&
    recipe.implementation.implementationId === profile.implementationId &&
    recipe.implementation.driverId === profile.driverId &&
    recipe.implementation.driverDialect === profile.driverDialect &&
    sameFeatureSet(recipe.implementationSupportedFeatures, profile.supportedFeatures);
}

function sameFeatureSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const normalizedLeft = [...left].sort();
  const normalizedRight = [...right].sort();
  return normalizedLeft.every((feature, index) => feature === normalizedRight[index]);
}

function verifiedDescriptorForPortableSource(
  source: NonNullable<NimiPortableAIProfileLoadoutAxis['source']>,
  expectedHash: string,
  expectedContentId: string,
  descriptors: readonly NimiRuntimeLocalVerifiedAssetDescriptor[],
  preferredTemplateId?: string,
): NimiRuntimeLocalVerifiedAssetDescriptor | undefined {
  const repo = source.repo.trim().toLowerCase();
  const revision = source.revision.trim();
  const file = normalizeRelativeFile(source.file);
  const fileHash = normalizeHash(expectedHash);
  const contentId = normalizeHash(expectedContentId);
  const matches = (descriptor: NimiRuntimeLocalVerifiedAssetDescriptor): boolean => {
    if (!descriptor.files.some(path => normalizeRelativeFile(path) === file)) return false;
    const declaredHash = Object.entries(descriptor.hashes)
      .find(([relativePath]) => normalizeRelativeFile(relativePath) === file)?.[1];
    return String(descriptor.repo ?? '').trim().toLowerCase() === repo &&
      String(descriptor.revision ?? '').trim() === revision &&
      normalizeHash(declaredHash ?? '') === fileHash &&
      normalizeHash(descriptor.contentId) === contentId;
  };
  const matching = descriptors.filter(matches);
  const entries = matching.filter(item => normalizeRelativeFile(item.entry) === file);
  const candidates = entries.length ? entries : matching;
  if (new Set(candidates.map(item => item.entry)).size !== 1) return undefined;
  return candidates.find(item => item.templateId === preferredTemplateId)
    ?? [...candidates].sort((a, b) => a.templateId.localeCompare(b.templateId))[0];
}

function normalizeHash(value: string): string {
  return value.trim().toLowerCase().replace(/^sha256:/u, '');
}

function normalizeRelativeFile(value: string): string {
  return value.trim().replaceAll('\\', '/');
}

function exactSHA256(value: string, label: string): `sha256:${string}` {
  const hash = normalizeHash(value);
  if (!/^[a-f0-9]{64}$/u.test(hash)) throw new Error(`${label} has no exact SHA-256.`);
  return `sha256:${hash}`;
}

function textFact(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function portableJsonObject(value: Readonly<Record<string, unknown>>): NimiJsonObject {
  return JSON.parse(JSON.stringify(value)) as NimiJsonObject;
}

export function runtimeConfigAIProfileHashMismatch(message: string): Error {
  return createNimiError({
    message,
    reasonCode: 'AI_PROFILE_MODEL_HASH_MISMATCH',
    actionHint: 'check_profile_model_integrity',
    source: 'sdk',
  });
}
