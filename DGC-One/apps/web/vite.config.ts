import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Serves the Draco mesh decoder (shipped with three.js) at /vendor/draco/ so compressed
 * photogrammetry models can be opened. Same origin only, no CDN.
 */
function dracoDecoder(): Plugin {
  const require = createRequire(import.meta.url);
  const dir = join(dirname(require.resolve('three')), '..', 'examples/jsm/libs/draco/gltf');
  const files = { 'draco_wasm_wrapper.js': 'text/javascript', 'draco_decoder.wasm': 'application/wasm' } as const;
  return {
    name: 'dgc-draco-decoder',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/^\/vendor\/draco\/([a-z_]+\.(?:js|wasm))$/);
        const name = m?.[1] as keyof typeof files | undefined;
        if (!name || !(name in files)) return next();
        res.setHeader('Content-Type', files[name]);
        res.end(readFileSync(join(dir, name)));
      });
    },
    generateBundle() {
      for (const name of Object.keys(files)) this.emitFile({ type: 'asset', fileName: `vendor/draco/${name}`, source: readFileSync(join(dir, name)) });
    },
  };
}

export default defineConfig({
  plugins: [react(), dracoDecoder()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: false, ws: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
});
