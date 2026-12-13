/**
 * Setup step: make sure Remotion's Chrome Headless Shell is installed.
 * Needs the network once; later renders use the local copy.
 */
import { ensureBrowser } from '@remotion/renderer';
import { isOffline } from '../packages/data-manager/offline.ts';

const status = await ensureBrowser({
  logLevel: 'info',
  onBrowserDownload: () => {
    if (isOffline()) throw new Error('Chrome Headless Shell is not installed and offline mode is on. Run setup.bat while online once.');
    console.log('Downloading Chrome Headless Shell (one time, ~100 MB)...');
    let last = -1;
    return {
      version: null,
      onProgress: ({ percent }) => {
        const p = Math.floor(percent * 100);
        if (p >= last + 10) {
          last = p;
          console.log(`  ${p}%`);
        }
      },
    };
  },
});
console.log(JSON.stringify(status));
