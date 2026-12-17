import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: '.vscode-test-build/**/*.test.cjs',
  launchArgs: ['--disable-extensions', '--profile-temp'],
  mocha: {
    timeout: 20000,
  },
});
