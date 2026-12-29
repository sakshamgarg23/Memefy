import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { createCommunity } from './site/server/community.mjs';

const siteRoot = fileURLToPath(new URL('./site/', import.meta.url));
const apiUrl = process.env.MEMEIFY_DEV_API_URL;
const proxy = apiUrl ? { '/api': apiUrl, '/media': apiUrl, '/health': apiUrl } : undefined;

function communityApi(): Plugin {
  return {
    name: 'memeify-community',
    configureServer(server) {
      const community = createCommunity(siteRoot);
      server.middlewares.use(community.middleware);
      server.httpServer?.once('close', community.close);
    },
    configurePreviewServer(server) {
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
