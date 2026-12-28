// Desktop supplies the canonical origin from the supervised development plan.
export function labRendererOrigin(argv: readonly string[]): string {
  const flag = '--nimi-dev-renderer-url';
  const origins = argv.filter(arg => arg.startsWith(flag + '='));
  if (argv.includes(flag) || origins.length !== 1) {
    throw new Error('Start Lab from Home with one development renderer URL.');
  }
  const raw = origins[0].slice(flag.length + 1);
  const url = new URL(raw);
  if (url.origin !== raw || url.protocol !== 'http:' || !Number(url.port)
    || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Nimi development renderer URL must be an exact loopback origin.');
  }
  return url.origin;
}
