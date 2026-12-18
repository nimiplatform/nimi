// Only a definitive file rejection leaves the current revision safe for a
// second selection. A transport error still requires a fresh manager read.
export function appearanceFileIssue(reasonCode: unknown) {
  switch (reasonCode) {
    case 'agent-presentation-asset-type-invalid': return 'wrongFormat';
    case 'agent-presentation-asset-too-large': return 'resourceLimit';
    case 'agent-presentation-asset-structure-invalid':
    case 'agent-presentation-asset-integrity-mismatch': return 'damagedFile';
    case 'agent-presentation-asset-dependency-missing':
    case 'agent-presentation-asset-not-validated': return 'missingMaterial';
    case 'agent-presentation-backend-incompatible': return 'incompatibleWork';
    default: return undefined;
  }
}
