// The image runs the Node.js of the Dockerfile's FROM line: CI must test that
// major, and only that one. Fails e.g. when Dependabot raises the base image
// without the Tests workflow following.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compareVersions } from '../../src/version.js';

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const image = /^FROM node:(\d+\.\d+\.\d+)/m.exec(read('Dockerfile'))?.[1];

test('the Tests workflow runs on the Node.js major of the Dockerfile', () => {
  assert.ok(image, 'the Dockerfile starts FROM node:<major>.<minor>.<patch>');
  const major = image.split('.')[0];
  const workflow = read('.github/workflows/test.yml');

  const matrix = /^\s*node:\s*\[([^\]]*)\]/m.exec(workflow)?.[1];
  assert.equal(matrix?.trim(), major, `test.yml matrix must be node: [${major}]`);

  const versions = [...workflow.matchAll(/^\s*node-version:\s*(.+?)\s*$/gm)].map((m) => m[1]);
  assert.ok(versions.length >= 2, 'both jobs choose a Node.js version');
  for (const v of versions) {
    assert.ok(v === major || v === '${{ matrix.node }}', `test.yml uses node-version ${v}, the Dockerfile Node.js ${major}`);
  }
});

test('the Node.js of the Dockerfile satisfies "engines" in package.json', () => {
  const range = JSON.parse(read('package.json')).engines.node;
  const minimum = /^>=\s*(\d+(\.\d+){0,2})$/.exec(range)?.[1];
  assert.ok(minimum, `this test only understands ">=x.y.z", not "${range}"`);
  assert.ok(compareVersions(image, minimum) >= 0, `Node.js ${image} is older than ${range}`);
});
