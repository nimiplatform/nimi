import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';

import { ExploreSearchInput } from '@nimiplatform/home-shell-ui/explore';

test('explore catalog search renders its visible prompt as an accessible name', async () => {
  const markup = renderToStaticMarkup(
    React.createElement(ExploreSearchInput, {
      value: '',
      onChange: () => {},
      label: 'Find worlds',
      clearLabel: 'Clear',
    }),
  );
  assert.match(markup, /aria-label="Find worlds"/);
  assert.match(markup, /placeholder="Find worlds"/);
});
