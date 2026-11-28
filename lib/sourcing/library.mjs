// Phase 1 — do I already own this?
//
// The authority is the Rekordbox collection plus candybar.db's reflection of
// it (read by read_library.py), NOT a filesystem walk. A track can be in
// Rekordbox while its volume is unmounted, and a file can sit on disk without
// ever having been imported — those are different answers, and only the first
// means "don't buy it".

import { execFile } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { PYTHON, candybarDbPath, loadConfig } from './config.mjs';
import {
  buildLibraryIndex, findLibraryMatches, makeTrackKey,
  MATCH_THRESHOLD, UNCERTAIN_THRESHOLD,
} from './matching.mjs';

const execFileAsync = promisify(execFile);
const READER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'read_library.py');

/**
 * Load the library index. Returns { index, ignored, stats }.
 *
 * `stats.errors` names any source that couldn't be read; a caller that relies
 * on Rekordbox must refuse rather than treat an unread collection as empty.
 * Options (all optional, for the app): `python`, the interpreter with
 * pyrekordbox; `candybarDbPath`, the candybar.db to read (default: the active
 * profile's); `rekordbox`, false to leave the Rekordbox collection out
 * (default: the active profile's Settings → Rekordbox; a profile with it off
 * must never be told it owns what's in someone else's collection);
 * `timeoutMs`, default 3 minutes.
 */
export async function loadLibrary({ python = PYTHON, candybarDbPath: dbPath = null, rekordbox = null, timeoutMs = 180000 } = {}) {
  const useRekordbox = rekordbox ?? loadConfig().rekordboxEnabled;
  let stdout;
  try {
    ({ stdout } = await execFileAsync(python, [READER], {
      maxBuffer: 256 * 1024 * 1024,
      timeout: timeoutMs,
      env: { ...process.env, CANDYBAR_DB: dbPath || candybarDbPath(), CANDYBAR_REKORDBOX: useRekordbox ? '1' : '0' },
    }));
  } catch (err) {
    const why = err.killed ? `timed out after ${Math.round(timeoutMs / 1000)} s` : (err.stderr || err.message || String(err)).trim().split('\n').pop();
    throw new Error(`The library reader failed: ${why}`);
  }
  let data;
  try { data = JSON.parse(stdout); } catch {
    throw new Error(`The library reader returned something unreadable: ${stdout.slice(0, 200)}`);
  }
  for (const t of data.tracks) t.key = makeTrackKey(t.artist, t.title);
  return {
    index: buildLibraryIndex(data.tracks),
    ignored: new Set(data.ignored || []),
    links: new Map((data.links || []).map(l => [l.key, l])),
    stats: data.stats,
  };
}

export { makeTrackKey, findLibraryMatches };

/** Comparable form of a collection path (read_library.py's norm_path, plus
 *  composed accents: Rekordbox and the filesystem disagree on both). */
const pathKey = p => (p || '').normalize('NFC').toLowerCase();

/**
 * A function from a wanted track's key to the library track Ben linked it to,
 * or null. A link names the file and, for a Rekordbox track, its content ID,
 * so it still resolves after Rekordbox relocates the file. A link whose track
 * is gone from the library resolves to null and the track is matched by name
 * as usual.
 */
export function linkResolver(index, links) {
  if (!links || links.size === 0) return () => null;
  const byRbId = new Map();
  const byPath = new Map();
  for (const t of index.tracks) {
    if (t.in_rekordbox && t.rb_id != null) byRbId.set(String(t.rb_id), t);
    const k = pathKey(t.file_path);
    if (k && (!byPath.has(k) || t.in_rekordbox)) byPath.set(k, t);
  }
  return (key) => {
    const link = links.get(key);
    if (!link) return null;
    return (link.rb_id != null && byRbId.get(String(link.rb_id))) || byPath.get(pathKey(link.file_path)) || null;
  };
}

function libraryMatchOf(track) {
  return {
    artist: track.artist,
    title: track.title,
    filePath: track.file_path,
    inRekordbox: !!track.in_rekordbox,
    lossless: track.lossless ?? null,
    container: track.container ?? null,
  };
}

/**
 * Bucket wanted tracks against the library.
 *
 * Returns { owned, probable, missing, skipped } — the four always sum to the
 * input length, so nothing can silently disappear.
 *
 *   owned    — confidence >= 0.90 AND the match is in Rekordbox. Not searched.
 *   probable — 0.60..0.89, or a >=0.90 hit that is only a file on disk.
 *              Searched anyway; surfaced for you to confirm.
 *   missing  — below 0.60. Searched.
 *
 * The "high confidence but not in Rekordbox" case lands in `probable` on
 * purpose: you own the file, but it isn't in your collection, and that's a
 * decision (import it) rather than a purchase.
 *
 * A track Ben linked to a library track by hand (`links`, from loadLibrary) is
 * owned outright, with `linked: true`: he said which track it is, so the name
 * matching doesn't get a say.
 */
export function bucketTracks(wanted, { index, ignored, links }, onProgress) {
  const owned = [], probable = [], missing = [], skipped = [];
  const linkedTrack = linkResolver(index, links);

  wanted.forEach((want, i) => {
    want.key = want.key || makeTrackKey(want.artist, want.title);
    // Explicitly ignored tracks leave the pipeline, but they're reported so the
    // buckets always account for every row of the input.
    if (ignored.has(want.key)) { skipped.push(want); return; }

    // Links are keyed the app's way whatever key the caller brought.
    const linked = linkedTrack(makeTrackKey(want.artist, want.title));
    const candidates = linked ? [] : findLibraryMatches(want, index);
    const best = candidates[0];
    const confidence = linked ? 1 : best?.confidence ?? 0;
    const row = {
      ...want,
      libraryConfidence: confidence,
      libraryMatch: linked ? libraryMatchOf(linked) : best?.track ? libraryMatchOf(best.track) : null,
    };

    if (linked) {
      owned.push({ ...row, libraryStatus: 'owned', linked: true });
    } else if (confidence >= UNCERTAIN_THRESHOLD && best.track.in_rekordbox) {
      owned.push({ ...row, libraryStatus: 'owned' });
    } else if (confidence >= UNCERTAIN_THRESHOLD) {
      probable.push({ ...row, libraryStatus: 'probable', reason: 'file on disk, not in Rekordbox' });
    } else if (confidence >= MATCH_THRESHOLD) {
      probable.push({ ...row, libraryStatus: 'probable', reason: 'uncertain match' });
    } else {
      missing.push({ ...row, libraryStatus: 'missing' });
    }

    if (onProgress && ((i + 1) % 10 === 0 || i === wanted.length - 1)) {
      onProgress(i + 1, wanted.length, { owned: owned.length, probable: probable.length, missing: missing.length });
    }
  });

  return { owned, probable, missing, skipped };
}
