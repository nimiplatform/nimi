import type {
  NimiModelPillIntrinsicProps,
  NimiShellIntrinsicProps,
} from '@nimiplatform/app-shell';
import type { Ref } from 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps & { ref?: Ref<HTMLElement> };
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}
