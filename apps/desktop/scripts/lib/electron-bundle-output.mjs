import path from 'node:path';

export function electronBundleOutput(appRoot, args) {
  const developmentDir = path.join(appRoot, 'dist-electron');
  if (args.length === 0) return { releaseBuild: false, outDir: developmentDir };
  if (args.length !== 2 || args[0] !== '--release' || !path.isAbsolute(args[1])) {
    throw new Error('Expected --release <absolute bundle directory> or no arguments for development');
  }
  const outDir = path.resolve(args[1]);
  if (outDir.toLowerCase() === developmentDir.toLowerCase()) {
    throw new Error('Release bundles cannot overwrite the development Electron directory');
  }
  return { releaseBuild: true, outDir };
}
