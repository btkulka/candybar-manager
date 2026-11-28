import fs from 'fs/promises';
import path from 'path';
import { AUDIO_EXTENSIONS } from './constants';
import { walkAudioDir, isTransientAudioName } from './fileUtils';

/** Intake subfolders a scan must never flatten or clean (restore staging, etc.). */
export const PROTECTED_INTAKE_DIRS = new Set(['restore_recovered']);

/** Where downloads that aren't full quality are set aside (lib/sourcing/downloads.mjs). */
const LOSSY_DIR = 'lossy';

/**
 * How many tracks a check of the intake folder would list, without touching
 * anything: the audio files at its top level plus those in the subfolders a
 * scan pulls up (trackScanner's scanTracks moves files and tidies folders;
 * this only reads). `lossy` is how many of them sit in the `lossy` folder.
 */
export async function countIntakeTracks(
  sourceDir: string,
  options: { protectedDirs?: string[] } = {}
): Promise<{ count: number; lossy: number }> {
  const protectedPaths = new Set((options.protectedDirs ?? []).map(d => path.resolve(d)));
  const entries = await fs.readdir(sourceDir, { withFileTypes: true });
  let count = 0;
  let lossy = 0;

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(sourceDir, entry.name);

    if (entry.isDirectory()) {
      if (PROTECTED_INTAKE_DIRS.has(entry.name) || protectedPaths.has(path.resolve(fullPath))) continue;
      const inside = (await walkAudioDir(fullPath, { skipHidden: true })).length;
      count += inside;
      if (entry.name === LOSSY_DIR) lossy += inside;
      continue;
    }

    if (isTransientAudioName(entry.name)) continue;
    if (!AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    let isFile = entry.isFile();
    // DT_UNKNOWN dirents (some exFAT mounts) report neither file nor dir.
    if (!isFile && !entry.isSymbolicLink()) {
      isFile = await fs.stat(fullPath).then(s => s.isFile(), () => false);
    }
    if (isFile) count++;
  }

  return { count, lossy };
}
