// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-042e
import { isDeepStrictEqual } from 'node:util';
import { readNimiAppArchive } from './app-pack.mjs';
import {
  PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
  inspectPublicStorefrontImage,
  readPublicStorefront,
} from './public-storefront.mjs';

export function verifyPublicStorefrontArchive(document, archive) {
  const { manifest, refs } = readPublicStorefront(document);
  const entries = readNimiAppArchive(archive, {
    storeOnly: true,
    maxArchiveBytes: PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
    maxTotalUncompressedBytes: PUBLIC_STOREFRONT_ARCHIVE_MAX_BYTES,
  });
  if (entries.size !== refs.size) throw new Error('Storefront archive differs from its manifest');
  const warnings = [];
  for (const [name, entry] of entries) {
    const expected = refs.get(name);
    if (!expected || entry.mode !== 0o644) throw new Error('Invalid storefront archive entry: ' + name);
    for (const role of expected.roles) {
      const actual = inspectPublicStorefrontImage(entry.bytes, role, name, warnings);
      if (!isDeepStrictEqual(actual, expected.ref))
        throw new Error('Storefront image differs from its reviewed reference: ' + name);
    }
    if (expected.roles.has('capsule_wide') && expected.roles.has('showcase'))
      warnings.push({ reason: 'capsule-reused-in-showcase', sha256: expected.ref.sha256 });
  }
  return { manifest, refs, entries, warnings };
}
