// The Registry trust anchor belongs to the Runtime linker, never to the running process environment.
export function registryLinkerFlag(env, { required = false, supervisor = false } = {}) {
  const value = env.NIMI_REGISTRY_PUBLIC_KEY;
  if (!required && !value) return '';
  const bytes = Buffer.from(value ?? '', 'base64');
  if (bytes.length !== 32 || bytes.toString('base64') !== value) {
    throw new Error('NIMI_REGISTRY_PUBLIC_KEY must be the standard Base64 encoding of the 32-byte Registry Ed25519 public key');
  }
  const target = supervisor ? 'main' : 'github.com/nimiplatform/nimi/runtime/internal/publicappregistry';
  return `-X ${target}.registryPublicKey=${value}`;
}

if (import.meta.main) registryLinkerFlag(process.env, { required: process.argv[2] !== '--development' });
