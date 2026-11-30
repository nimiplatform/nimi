import { Button, ConfirmDialog, InlineAlert, LoadingSkeleton, OverlayShell, ScrollShell } from '@nimiplatform/kit/ui';
import type { NimiLoadoutRecipe, NimiMachineLoadout, NimiRuntimeLocalVerifiedAssetDescriptor, NimiRuntimeModelAssetRecord } from '@nimiplatform/sdk/runtime';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RuntimeCapabilityCustomize } from './runtime-capability-customize.js';
import { capabilityModelIdentity, modelDisplayTitle, modelSetupUnavailable } from './runtime-capability-presentation.js';
import type { RuntimeSetupTaskDraft } from './runtime-setup-task-store.js';

// @nimi-authority: rule.nimi.desktop.ai-consumption.capability-workspace
export function RuntimeCapabilitySettingsDialog(props: {
  readonly recipe?: NimiLoadoutRecipe;
  readonly selected?: NimiMachineLoadout;
  readonly missingConfiguration: boolean;
  readonly current: boolean;
  readonly onChooseConfiguration?: (configuration?: NimiMachineLoadout) => void;
  readonly catalog: readonly NimiRuntimeLocalVerifiedAssetDescriptor[];
  readonly assets: readonly NimiRuntimeModelAssetRecord[];
  readonly loading: boolean;
  readonly readFailed: boolean;
  readonly disabled: boolean;
  readonly onRetry?: () => void;
  readonly onClose: () => void;
  readonly onApply: (draft: RuntimeSetupTaskDraft) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [dirty, setDirty] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const onStateChange = useCallback((changed: boolean, pending: boolean) => { setDirty(changed); setApplying(pending); }, []);
  const close = () => { if (!applying) { if (dirty) setConfirmClose(true); else props.onClose(); } };
  const identity = capabilityModelIdentity(props.selected, props.recipe ? [props.recipe] : [], props.catalog, props.assets);
  const name = identity.shortTitle || (props.recipe ? modelDisplayTitle(props.recipe.title) : props.selected?.displayName) || '';
  const unavailable = props.readFailed || !props.recipe || props.missingConfiguration;
  return (
    <>
      <OverlayShell open kind="dialog" size="lg" onClose={applying ? undefined : close} closeOnBackdrop={!applying}
        closeLabel={t('Common.close')}
        panelClassName="flex max-h-[calc(100dvh-4rem)] flex-col overflow-hidden" contentClassName="flex min-h-0 flex-col p-0"
        title={t('runtimeConfig.product.settings.title', { model: name })}
        data-testid="capability-model-settings">
        <ScrollShell className="space-y-4 px-6 pt-2 pb-4" data-testid="capability-settings-content" data-loadout-id={props.selected?.loadoutId} data-recipe-id={props.recipe?.recipeId}>
          <div className="text-sm text-[var(--nimi-text-secondary)]">
            <p className="font-medium text-[var(--nimi-text-primary)]">{props.selected?.displayName || t('runtimeConfig.product.settings.recommended')}{identity.versionShort ? ` · ${identity.versionShort}` : ''}</p>
            <p className="mt-1">{t(!props.selected ? 'runtimeConfig.product.settings.newScope'
              : props.current ? 'runtimeConfig.product.settings.currentScope' : 'runtimeConfig.product.settings.otherScope')}</p>
          </div>
          {props.loading ? <LoadingSkeleton lines={4} /> : unavailable ? (
            <InlineAlert tone="warning">{t(props.missingConfiguration ? 'runtimeConfig.localModels.configurationMissing' : 'runtimeConfig.product.customization.unavailable')}
              {props.onRetry ? <Button tone="secondary" size="sm" onClick={props.onRetry}>{t('Common.retry')}</Button> : null}
            </InlineAlert>
          ) : <RuntimeCapabilityCustomize key={props.selected?.loadoutId ?? 'new'} selected={props.selected} recipe={props.recipe!} catalog={props.catalog} assets={props.assets}
            disabled={props.disabled || modelSetupUnavailable(props.recipe, props.selected)} onStateChange={onStateChange} onApply={props.onApply}
            onCancel={close} applyLabel={t(props.current ? 'runtimeConfig.product.customization.apply' : 'runtimeConfig.product.settings.applyAndSelect')} />}
        </ScrollShell>
      </OverlayShell>
      <ConfirmDialog open={confirmClose} title={t('runtimeConfig.product.settings.discardTitle')} message={t('runtimeConfig.product.settings.discardMessage')}
        confirmLabel={t('runtimeConfig.product.customization.discard')} cancelLabel={t('runtimeConfig.product.settings.keepEditing')}
        onClose={() => setConfirmClose(false)} onConfirm={props.onClose} />
    </>
  );
}
