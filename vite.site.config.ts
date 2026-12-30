import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const siteRoot = fileURLToPath(new URL('./site/', import.meta.url));
const legacyCommunity = new URL('./site/server/community.mjs', import.meta.url).href;
const apiUrl = process.env.MEMEIFY_DEV_API_URL;
const target = apiUrl ? { target: apiUrl, changeOrigin: false } : undefined;
const proxy = target ? { '/api': target, '/media': target, '/health': target } : undefined;

function communityApi(): Plugin {
  return {
    name: 'memeify-community',
    async configureServer(server) {
      const { createCommunity } = await import(legacyCommunity);
      const community = createCommunity(siteRoot);
      server.middlewares.use(community.middleware);
      server.httpServer?.once('close', community.close);
    },
    async configurePreviewServer(server) {
      const { createCommunity } = await import(legacyCommunity);
      const community = createCommunity(siteRoot);
      server.middlewares.use(community.middleware);
      server.httpServer.once('close', community.close);
    },
  };
}

export default defineConfig({
  plugins: [react(), ...(!proxy ? [communityApi()] : [])],
  root: siteRoot,
  envDir: fileURLToPath(new URL('./', import.meta.url)),
  server: {
    proxy,
    fs: {
      allow: [siteRoot, fileURLToPath(new URL('./node_modules/', import.meta.url))],
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.memeify-data/**', '**/admin-password.txt'],
    },
  },
  preview: { proxy },
  build: { outDir: '../dist-site', emptyOutDir: true },
});
