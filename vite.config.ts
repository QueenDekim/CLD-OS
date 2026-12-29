import { defineConfig } from 'vite';
import { build } from 'esbuild';
import { basename } from 'node:path';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const icons = createRequire(import.meta.url)('@react95/icons');
const iconNames = Object.keys(icons).filter(name => /^[A-Z]\w*$/.test(name) && icons[name].$$typeof);

export default defineConfig({
  plugins: [{
    name: 'studio-runtime',
    resolveId(id) { if (id === 'virtual:studio-icons') return '\0' + id; },
    load(id) { if (id === '\0virtual:studio-icons') return 'export default ' + JSON.stringify(iconNames); },
    async generateBundle() {
      for (const name of iconNames) {
        this.emitFile({ type: 'asset', fileName: 'studio/icons/' + name + '.svg',
          source: renderToStaticMarkup(createElement(icons[name])) });
      }
      const runtime = await build({
        entryPoints: ['studio/runtime.js'], outfile: 'runtime.js', bundle: true, write: false,
        minify: true, jsx: 'automatic', platform: 'browser', loader: { '.otf': 'dataurl' },
        alias: { '@cld-os/web-apps-sdk': './store/web-apps-sdk/src/index.ts',
          react: './node_modules/react', 'react-dom': './node_modules/react-dom',
          '@react95/core': '@react95/core', '@react95/icons': '@react95/icons' },
      });
      for (const file of runtime.outputFiles)
        this.emitFile({ type: 'asset', fileName: 'studio/' + basename(file.path), source: file.contents });
      this.emitFile({ type: 'asset', fileName: 'studio/index.html', source:
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="runtime.css"><div id="root"></div><script src="runtime.js"></script>' });
      this.emitFile({ type: 'asset', fileName: 'studio/package.html', source:
        '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="package.js"></script>' });
      this.emitFile({ type: 'asset', fileName: 'studio/package.js', source: readFileSync('studio/package.js') });
    },
  }],
  resolve: { dedupe: ['react'] },
  build: {
    assetsInlineLimit: path => path.endsWith('audio-worklet.js') ? false : undefined,
    rollupOptions: {
      // Prepare the renderer and its media together so the selected saver can start offline.
      output: {
        onlyExplicitManualChunks: true,
        manualChunks: id => {
          if (id.includes('/node_modules/@dekimdev/screensavers/esm/') && !id.endsWith('/presets.mjs')) {
            return 'screensavers';
          }
        },
      },
      // The icon entry point re-exports every SVG. The individual modules only declare artwork.
      treeshake: { moduleSideEffects: id => !id.includes('/node_modules/@react95/icons/esm/') },
    },
  },
});
