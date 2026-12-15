// Updates: asks the release location in tauri.conf.json (plugins.updater.endpoints) for
// latest.json, then downloads, checks the signature and installs the new version.
import { isTauri } from './platform.js';

/**
 * Resolves to { version, notes, install(onProgress) } when a newer version exists,
 * null when up to date. Throws when the check fails (offline, private releases...).
 */
export async function findUpdate() {
  if (!isTauri) return null;
  const { check } = await import('@tauri-apps/plugin-updater');
  const u = await check({ timeout: 15000 });
  if (!u) return null;
  return {
    version: u.version,
    notes: u.body || '',
    async install(onProgress) {
      let total = 0, got = 0;
      await u.downloadAndInstall((e) => {
        if (e.event === 'Started') total = e.data.contentLength || 0;
        if (e.event === 'Progress') { got += e.data.chunkLength; onProgress?.(total ? got / total : null); }
      });
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    }
  };
}
