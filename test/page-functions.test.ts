import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const PAGE = path.join(import.meta.dirname, '../extension-src/page');

test('functions sent into a page depend on nothing outside their own body', async () => {
  for (const file of readdirSync(PAGE).filter((f) => f.endsWith('.ts'))) {
    const names = [...readFileSync(path.join(PAGE, file), 'utf8').matchAll(/^export (?:async )?function (\w+)/gm)];
    assert.ok(names.length > 0, `${file} exports no functions`);
    for (const [, name] of names) {
      const { outputFiles } = await build({
        stdin: { contents: `export { ${name} } from './${file}'`, resolveDir: PAGE },
        bundle: true,
        write: false,
        format: 'esm',
        target: 'chrome120',
      });
      // A sibling function, a constant, an import or a bundler helper would be one more top-level declaration.
      const declared = outputFiles[0].text.match(/^(?:var|let|const|class|import|function|async function)\b.*/gm) || [];
      assert.equal(declared.length, 1, `${file}: ${name} needs ${declared.join(' | ')}`);
    }
  }
});
