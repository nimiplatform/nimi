import { useEffect, useState } from 'react';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { SceneLightboxImage } from '@nimiplatform/home-shell-ui/world-reader';
import type { WorldPublicMediaAsset } from './world-detail-types.js';

export function DesktopSceneImage({ worldId, sceneId, assetId, sceneName, locale }: {
  worldId: string; sceneId: string; assetId: string; sceneName: string; locale: 'zh' | 'en';
}) {
  const sdk = useDesktopRendererSdk();
  const [asset, setAsset] = useState<WorldPublicMediaAsset | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const detail = await sdk.realm().worldPublic.worldPublicControllerGetWorldScene(
          { path: { worldId, sceneId } }, { signal },
        );
        if (!signal.aborted) {
          const match = detail.worldId === worldId && detail.sceneId === sceneId
            ? detail.media.find((item) => item.id === assetId) : null;
          setAsset(match ?? null);
        }
      } catch {
        if (!signal.aborted) setAsset(null);
      }
    }
    void load();
    return () => controller.abort();
  }, [sdk, worldId, sceneId, assetId]);

  return <SceneLightboxImage locale={locale} asset={asset} sceneName={sceneName} />;
}
