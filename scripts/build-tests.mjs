import { build } from 'esbuild';
import { readdirSync, rmSync, mkdirSync } from 'node:fs';

rmSync('.test-build', { recursive: true, force: true });
mkdirSync('.test-build', { recursive: true });
const files = readdirSync('test/unit').filter((name) => name.endsWith('.test.ts'));
for (const file of files) {
  await build({
    entryPoints: [`test/unit/${file}`],
    outfile: `.test-build/${file.replace(/\.ts$/, '.mjs')}`,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: 'inline',
  });
}
console.log(`built ${files.length} test files`);
