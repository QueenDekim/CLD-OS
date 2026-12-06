import { defineConfig } from 'vite';

export default defineConfig({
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
