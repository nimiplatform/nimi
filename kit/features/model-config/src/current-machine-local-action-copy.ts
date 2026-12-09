import type { ModelConfigCurrentMachineLocalActionCopy } from './types.js';

const ENGLISH_CURRENT_MACHINE_LOCAL_ACTION_COPY: ModelConfigCurrentMachineLocalActionCopy = Object.freeze({
  title: 'On-device models',
  label: 'Apply',
  appliedLabel: 'Applied',
  hint: 'Apply this device\'s selected models to this app.',
  loadingLabel: 'Checking on-device models…',
  retryLabel: 'Retry',
  noSelectionLabel: 'No on-device model is selected for these capabilities.',
  savingLabel: 'Saving model settings…',
  committedLabel: 'Selected on-device models are now in use.',
  conflictLabel: 'Configuration changed elsewhere. Your draft was kept.',
  conflictCurrentLabel: 'Current revision {{revision}}: {{summary}}',
  currentConfigEmptyLabel: 'not configured',
  currentConfigLocalLabel: 'on-device',
  currentConfigCloudLabel: 'cloud',
  currentConfigExternalLabel: 'external',
  currentConfigUnsetLabel: 'not configured',
  failedLabel: 'Selected on-device models could not be applied.',
  unavailableLabel: 'The selected on-device models are unavailable for this configuration.',
  technicalDetailsLabel: 'Technical details',
});

const CHINESE_CURRENT_MACHINE_LOCAL_ACTION_COPY: ModelConfigCurrentMachineLocalActionCopy = Object.freeze({
  title: '本机模型',
  label: '一键应用',
  appliedLabel: '已应用',
  hint: '将本机已选的模型应用到此 App。',
  loadingLabel: '正在检查本机模型…',
  retryLabel: '重试',
  noSelectionLabel: '本机尚未为这些能力选择模型。',
  savingLabel: '正在保存模型设置…',
  committedLabel: '已改为使用本机已选模型。',
  conflictLabel: '配置已在其他位置变更，当前草稿已保留。',
  conflictCurrentLabel: '当前版本 {{revision}}：{{summary}}',
  currentConfigEmptyLabel: '未配置',
  currentConfigLocalLabel: '本机',
  currentConfigCloudLabel: '云端',
  currentConfigExternalLabel: '外部执行器',
  currentConfigUnsetLabel: '未配置',
  failedLabel: '无法应用本机已选模型。',
  unavailableLabel: '当前配置无法使用本机模型。',
  technicalDetailsLabel: '技术详情',
});

export const MODEL_CONFIG_CURRENT_MACHINE_LOCAL_ACTION_COPY = Object.freeze({
  en: ENGLISH_CURRENT_MACHINE_LOCAL_ACTION_COPY,
  zh: CHINESE_CURRENT_MACHINE_LOCAL_ACTION_COPY,
});

export function resolveModelConfigCurrentMachineLocalActionCopy(
  language: string | null | undefined,
  ownerKey?: string,
): ModelConfigCurrentMachineLocalActionCopy {
  const chinese = language?.trim().toLowerCase().startsWith('zh');
  const copy = chinese
    ? CHINESE_CURRENT_MACHINE_LOCAL_ACTION_COPY
    : ENGLISH_CURRENT_MACHINE_LOCAL_ACTION_COPY;
  if (ownerKey === 'account-default-ai-config') {
    return { ...copy, hint: chinese ? '将本机已选的模型设为账号默认模型。' : 'Set this device’s selected models as your account defaults.' };
  }
  return ownerKey === 'shared-local-agent-ai-config'
    ? { ...copy, hint: chinese ? '将本机已选模型应用到当前账号的共享伙伴配置，这会影响所有使用该配置的伙伴和 App。' : 'Apply this device’s selected models to this account’s shared partner configuration, affecting all partners and Apps that use it.' }
    : copy;
}
