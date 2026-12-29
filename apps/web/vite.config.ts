import { fileURLToPath } from 'node:url';
import { mergeConfig } from 'vite';
import currentSite from '../../vite.site.config.ts';

export default mergeConfig(currentSite, {
  build: { outDir: fileURLToPath(new URL('./dist/', import.meta.url)) },
});
