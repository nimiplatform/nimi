export function resolveSystemPythonCommand(platform = process.platform) {
  return platform === 'win32' ? 'python' : 'python3';
}
