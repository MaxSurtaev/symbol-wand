import { build } from 'esbuild';
import { readdirSync, rmSync, mkdirSync } from 'node:fs';

rmSync('.vscode-test-build', { recursive: true, force: true });
mkdirSync('.vscode-test-build', { recursive: true });
const files = readdirSync('test/integration').filter((name) => name.endsWith('.test.ts'));
for (const file of files) {
  await build({
    entryPoints: [`test/integration/${file}`],
    outfile: `.vscode-test-build/${file.replace(/\.ts$/, '.test.cjs')}`,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
  });
}
console.log(`built ${files.length} integration test files`);
