import type {
  NimiModelPillIntrinsicProps,
  NimiShellIntrinsicProps,
  NimiStatusPillIntrinsicProps,
} from '@nimiplatform/app-shell';
import type { Ref } from 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps & { ref?: Ref<HTMLElement> };
      'nimi-status-pill': NimiStatusPillIntrinsicProps;
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}
