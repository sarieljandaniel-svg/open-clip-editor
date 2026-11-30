// Shared checks for tests that need programs installed by `npm run setup`.
// Each export is false when the tool is usable, or a reason string, so it can
// be passed straight to node:test's `skip` option:
//   test('renders a frame', {skip: NO_FFMPEG}, async () => { ... });
// A fresh clone without FFmpeg or .venv then shows skipped tests with the fix,
// instead of failures that look like bugs.
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {PYTHON} from '../server/config.mjs';

const SETUP = 'run `npm run setup` (see README, "Install the requirements")';

function ffmpegProblem() {
  const opts = {encoding: 'utf8', windowsHide: true};
  const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters'], opts);
  if (filters.error) return `FFmpeg is not on PATH; ${SETUP}`;
  // The same check setup uses: captions need the libass `ass` filter, and very
  // old builds (for example one bundled by a Python package) fail the tests.
  if (!/ ass /.test(`${filters.stdout}${filters.stderr}`)) {
    const version = (spawnSync('ffmpeg', ['-version'], opts).stdout || '').split('\n')[0].trim();
    return `FFmpeg on PATH lacks the libass "ass" filter or is too old (${version || 'unknown version'}); ${SETUP}`;
  }
  if (spawnSync('ffprobe', ['-version'], opts).error) return `ffprobe is not on PATH; ${SETUP}`;
  return false;
}

function pythonProblem() {
  return fs.existsSync(PYTHON) ? false : `Python environment not found at ${PYTHON}; ${SETUP}`;
}

export const NO_FFMPEG = ffmpegProblem();
export const NO_PYTHON = pythonProblem();
