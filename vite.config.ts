import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    assetsInlineLimit: path => path.endsWith('audio-worklet.js') ? false : undefined,
    rollupOptions: {
      // The icon entry point re-exports every SVG. The individual modules only declare artwork.
      treeshake: { moduleSideEffects: id => !id.includes('/node_modules/@react95/icons/esm/') },
    },
  },
});
