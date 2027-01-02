// The Skills and Agents reference index pages name the product in their title
// and H1. This is the generator half: scripts/_build-docs-generate.py has to
// emit those lines. The docs site keeps its own check of the generated pages.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const generator = readFileSync(new URL('../../scripts/_build-docs-generate.py', import.meta.url), 'utf8');

for (const kind of ['Skills', 'Agents']) {
  test(`the reference generator names the product on the ${kind} index`, () => {
    for (const line of [`"title: OrchestKit ${kind} Reference",`, `"# OrchestKit ${kind} Reference",`]) {
      assert.ok(generator.includes(line), `missing in _build-docs-generate.py: ${line}`);
    }
  });
}
