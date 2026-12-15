import { useRef, type RefObject } from 'react';
import type { UtopiaHabitatPreviewSpec } from '../../content/landing-content.utopia.js';
import { UtopiaMiniChibiSvg, useUtopiaWalkers } from '../demo-utopia-walkers.js';

export function StoryUtopiaActors({ habitat, isTuned, stageRef }: {
  habitat: UtopiaHabitatPreviewSpec;
  isTuned: boolean;
  stageRef: RefObject<HTMLDivElement | null>;
}) {
  const actorRefs = useRef<Map<string, HTMLElement>>(new Map());
  useUtopiaWalkers(habitat.id, habitat.residents, isTuned, false, false, {
    stageRef, actorRefs, zBase: 2, zScale: 0.05,
  });

  return habitat.residents.map((resident, idx) => {
    const placement = isTuned ? resident.tuned : resident.normal;
    return (
      <div
        key={resident.id}
        ref={(node) => {
          if (node) actorRefs.current.set(resident.id, node);
          else actorRefs.current.delete(resident.id);
        }}
        className="story-utopia-map-actor"
        style={{
          left: `${placement.x.toFixed(2)}%`,
          top: `${placement.y.toFixed(2)}%`,
          zIndex: 2 + Math.round(placement.y * 0.05),
        }}
      >
        <UtopiaMiniChibiSvg
          cloakColor={resident.defaultCloak}
          headwear={resident.defaultHeadwear}
          size={40}
          walking={false}
          facing={idx % 2 === 0 ? 'right' : 'left'}
        />
        <span className="story-utopia-map-tag">
          <strong>{resident.name}</strong>
          <small>{placement.placeName}</small>
        </span>
      </div>
    );
  });
}
