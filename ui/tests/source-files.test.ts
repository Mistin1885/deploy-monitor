import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceFiles, safeSourcePath, COMPOSE_TEMPLATE, DOCKERFILE_TEMPLATE } from '../src/resources/stack/source-files.ts';
const input = { composePaths: ['compose.yaml'], configPaths: ['Dockerfile'], contents: [], errors: [], missing: [], drafts: [] };
test('missing Compose and Dockerfile use the same draft model with distinct templates', () => {
  const files = sourceFiles({ ...input, missing: ['compose.yaml', 'Dockerfile'] });
  assert.deepEqual(files.map(f => f.state), ['missing', 'missing']);
  assert.equal(files[0].contents, COMPOSE_TEMPLATE);
  assert.equal(files[1].contents, DOCKERFILE_TEMPLATE);
});
test('read failures are not missing files, and repository errors are not editable paths', () => {
  const files = sourceFiles({ ...input, errors: [{ path: 'Dockerfile', contents: 'Permission denied (os error 13)' }, { path: 'Failed at: Clone Repo', contents: 'Authentication failed' }] });
  assert.equal(files[0].state, 'unchecked');
  assert.equal(files[1].state, 'unavailable');
  assert.equal(files[1].contents, '');
  assert.equal(files.length, 2);
});
test('normalize duplicate paths and prefer successfully loaded content over stale errors', () => {
  const files = sourceFiles({ ...input, configPaths: ['./Dockerfile', 'Dockerfile'], contents: [{ path: './Dockerfile', contents: 'FROM scratch' }], missing: ['Dockerfile'] });
  assert.equal(files.length, 2);
  assert.equal(files[1].state, 'loaded');
  assert.equal(files[1].contents, 'FROM scratch');
});
test('local drafts never claim absence; old NotFound diagnostics do provide a missing state', () => {
  const files = sourceFiles({ ...input, errors: [{ path: 'Dockerfile', contents: 'No such file or directory (os error 2)' }], drafts: [{ path: 'docker/app', kind: 'dockerfile' }] });
  assert.equal(files[1].state, 'missing');
  assert.equal(files[2].state, 'draft');
  assert.equal(files[2].contents, DOCKERFILE_TEMPLATE);
});
test('paths cannot escape source root or target git metadata', () => {
  for (const path of ['../Dockerfile', '/Dockerfile', '.git/config', 'a/../compose.yaml', 'a\\b', 'a\0b', '']) assert.equal(safeSourcePath(path), false);
  for (const path of ['./Dockerfile', 'docker/Dockerfile', 'compose.prod.yaml']) assert.equal(safeSourcePath(path), true);
});
