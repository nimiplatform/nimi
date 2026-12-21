import { lazy, Suspense, useEffect, useState } from 'react';
import { allowsParticleMotion } from './components/particle-background-policy.js';

type BackgroundProps = { isLogoHovered: boolean; profile: 'desktop' | 'web' };

const ParticleBackground = lazy(async () => ({
  default: (await import('./components/desktop-particle-background-light.js')).DesktopParticleBackgroundLight,
}));

export function AuthParticleBackground(props: BackgroundProps) {
  const [enabled, setEnabled] = useState(() => typeof window !== 'undefined' && allowsParticleMotion(window));
  useEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    const update = () => setEnabled(allowsParticleMotion(window));
    motion?.addEventListener('change', update);
    connection?.addEventListener('change', update);
    update();
    return () => {
      motion?.removeEventListener('change', update);
      connection?.removeEventListener('change', update);
    };
  }, []);
  if (!enabled) return null;
  return (
    <Suspense fallback={null}>
      <ParticleBackground
        isLogoHovered={props.isLogoHovered}
        profile={props.profile}
      />
    </Suspense>
  );
}
