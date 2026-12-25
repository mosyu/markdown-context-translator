import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  outfile: 'dist/extension.js',
  sourcemap: true,
};

const previewConfig = {
  entryPoints: ['src/preview/main.ts'],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  outfile: 'dist/preview.js',
  sourcemap: true,
};

const testTargets = [
  { in: 'src/preview/selection.ts', out: 'out/preview/selection.mjs' },
  { in: 'src/shared/contracts.ts', out: 'out/shared/contracts.mjs' },
  { in: 'src/translation/prompt.ts', out: 'out/translation/prompt.mjs' },
];

if (watch) {
  const [extCtx, prevCtx] = await Promise.all([
    esbuild.context(extensionConfig),
    esbuild.context(previewConfig),
  ]);
  await Promise.all([extCtx.watch(), prevCtx.watch()]);
  console.log('Watching extension and preview bundles...');
} else {
  await Promise.all([
    esbuild.build(extensionConfig),
    esbuild.build(previewConfig),
    ...testTargets.map((target) =>
      esbuild.build({
        entryPoints: [target.in],
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node20',
        outfile: target.out,
      })
    ),
  ]);
  console.log('Built extension and preview bundles.');
}
