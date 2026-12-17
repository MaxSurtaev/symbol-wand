import { build } from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  target: 'es2022',
  format: 'cjs',
  platform: 'browser',
  external: ['vscode'],
  logLevel: 'info',
};

const targets = [
  { entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', ...common },
  { entryPoints: ['src/web.ts'], outfile: 'dist/web.js', ...common },
];

if (watch) {
  for (const target of targets) {
    const context = await import('esbuild').then((m) => m.context(target));
    await context.watch();
  }
} else {
  for (const target of targets) {
    await build(target);
  }
}
