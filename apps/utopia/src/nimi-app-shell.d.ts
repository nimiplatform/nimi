import type {
  NimiModelPillIntrinsicProps,
  NimiShellIntrinsicProps,
  NimiStatusPillIntrinsicProps,
} from '@nimiplatform/app-shell';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'nimi-shell': NimiShellIntrinsicProps;
      'nimi-status-pill': NimiStatusPillIntrinsicProps;
      'nimi-model-pill': NimiModelPillIntrinsicProps;
    }
  }
}
