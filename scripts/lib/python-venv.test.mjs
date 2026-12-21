import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveSystemPythonCommand } from './python-venv.mjs';

test('system Python command avoids the non-functional Windows python3 app alias', () => {
  assert.equal(resolveSystemPythonCommand('win32'), 'python');
  assert.equal(resolveSystemPythonCommand('darwin'), 'python3');
  assert.equal(resolveSystemPythonCommand('linux'), 'python3');
});
