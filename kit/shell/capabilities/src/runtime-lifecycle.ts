import { NIMI_STANDARD_SHELL_COMMANDS } from './commands.js';

export const NIMI_RUNTIME_LIFECYCLE_SHELL_COMMANDS = Object.freeze({
  status: NIMI_STANDARD_SHELL_COMMANDS['runtime-lifecycle.status'],
  start: NIMI_STANDARD_SHELL_COMMANDS['runtime-lifecycle.start'],
  restart: NIMI_STANDARD_SHELL_COMMANDS['runtime-lifecycle.restart'],
});

const maintenanceCauses = [
  'RUNTIME_MAINTENANCE_CAUSE_AI_CONFIG_SLOT_CONVERSION',
  'RUNTIME_MAINTENANCE_CAUSE_AGENT_SOURCE_SNAPSHOT_CONVERSION',
  'RUNTIME_MAINTENANCE_CAUSE_MEMORY_EXECUTION_REPAIR',
  'RUNTIME_MAINTENANCE_CAUSE_CONVERSATION_REPAIR',
] as const;

export type RuntimeMaintenanceCause = (typeof maintenanceCauses)[number];

export function readRuntimeMaintenanceCause(value: unknown): RuntimeMaintenanceCause | undefined {
  if (value == null) return undefined;
  const cause = maintenanceCauses.find((candidate) => candidate === value);
  if (!cause) throw new Error('Unknown Runtime maintenance cause');
  return cause;
}
