// What every app test is given (tests/run.mjs sets these; each test also runs by itself):
// the debug build to start, a folder of its own for the test's settings and vault, and a free
// port for WebKitWebDriver. Tests never use your own settings or vault: each one makes a
// vault in its folder and stops if the app isn't using it.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
export const bin = process.env.FORGEPAD_BIN || join(repo, 'src-tauri/target/debug/forgepad');
export const dir = process.env.FORGEPAD_TEST_DIR || mkdtempSync(join(tmpdir(), 'forgepad-test-'));
export const port = +(process.env.FORGEPAD_TEST_PORT || 14300 + Math.floor(Math.random() * 600) * 2);
/** Chromium or Chrome, for the dialogs test (which runs the app's page in a browser). */
export const chrome = process.env.CHROME || ['chromium', 'chromium-browser', 'google-chrome'].find((c) => spawnSync('which', [c]).status === 0) || 'chromium';
