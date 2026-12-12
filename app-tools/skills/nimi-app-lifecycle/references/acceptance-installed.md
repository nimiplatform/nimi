# Installed App checks

Select the actual installation source. Local import, Catalog installation and a later version update establish separate results.

## Local desktop package

On the matching host, use the declared target. For example, a managed Web App uses `desktop-universal`.

```sh
pnpm exec nimi-app check
pnpm exec nimi-app build --target desktop-universal
pnpm exec nimi-app pack --target desktop-universal --production
```

The ordinary check verifies installed dependencies against the lockfile. Local production packing checks the applicable native signatures and execution permissions. It allows complete local `.tgz` overrides and does not publish. Plain `pack` creates a development archive that Runtime rejects for installation. [Public release checks](upgrade-platform.md#local-tarball-iteration-vs-public-release) require registry resolutions.

In Desktop, open Apps → Add App → Import local package. Review the preview, install and launch that source. Verify the requested action with the installed App's actual permissions.

## Catalog and updates

For a declared release target, verify Catalog discovery, download, installation, exact Host launch, current access and real business use on an ordinary machine without the source workspace or development runtimes. Report missing external services. GitHub owns publisher builds and Releases, Registry owns admission, Runtime owns packages and access, and Desktop owns running processes.

Test N to N+1 and promised data retention once two versions are separately admitted. Reuse Runtime failure tests for old-version preservation. If a real update fails, confirm N is still available before retrying the same update. Avoid inventing an N+2 release, downgrade path or fault-injection service.

For authorized uninstall checks, verify that Desktop stops the Host and Runtime removes the exact managed package. App-owned OS storage remains in place. Describe any App cleanup action separately. Uninstall does not authorize data deletion, repair or arbitrary rollback.
