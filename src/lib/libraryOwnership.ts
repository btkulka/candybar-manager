// ============================================================
// "Do I already own this?" for the app's sourcing flows.
//
// The answer comes from the Rekordbox collection plus candybar.db's
// reflection of it — lib/sourcing/library.mjs (loadLibrary +
// bucketTracks), the same engine the MCP tool and the CLI use — not
// from walking the library folder. A track can be in Rekordbox while
// its drive is unplugged, and a file can sit on disk without ever
// having been imported; only the first means "don't buy it".
//
// main.ts loads the .mjs engine; this file holds the pure adapters
// between it and the CheckResult shape the IPC handlers return.
// ============================================================

import path from 'path';
import { normalizeBasic } from './stringUtils';
import type { CheckResult, TrackRecord, MatchedTrack, UncertainMatch, MissingTrack } from './musicLibraryCheck';
import type { LibraryPickTrack } from '../types';

/** What read_library.py reports about the sources it read. */
export type OwnershipStats = {
  rekordbox: number;
  candybar: number;
  disk_only: number;
  errors: string[];
};

/** One row of bucketTracks() output (it spreads the input row back out). */
export type OwnershipRow = {
  sourceIndex: number;
  artist: string;
  title: string;
  libraryConfidence: number;
  libraryMatch: {
    artist: string;
    title: string;
    filePath: string;
    inRekordbox: boolean;
    lossless: boolean | null;
    container: string | null;
  } | null;
  libraryStatus: 'owned' | 'probable' | 'missing';
  reason?: string;
  /** Owned because Ben linked it by hand (library_links), not by name. */
  linked?: boolean;
};

export type OwnershipBuckets = {
  owned: OwnershipRow[];
  probable: OwnershipRow[];
  missing: OwnershipRow[];
  skipped: unknown[];
};

/** An uncertain match carrying bucketTracks' reason ("file on disk, not in
 *  Rekordbox" vs "uncertain match"). */
export type OwnershipUncertainMatch = UncertainMatch & { reason?: string };

/** Rows handed to bucketTracks. No `key`: it computes its own (makeTrackKey),
 *  which its exact-match index is built on. Ignored tracks are filtered by the
 *  callers with the app's own keys, so the engine's ignore set is left empty. */
export function toOwnershipInput(tracks: TrackRecord[]): Array<{ sourceIndex: number; artist: string; title: string; album?: string; duration?: number }> {
  return tracks.map((t, sourceIndex) => ({
    sourceIndex,
    artist: t.artist,
    title: t.title,
    album: t.album,
    duration: t.duration,
  }));
}

/** Non-null when the collection couldn't be read: every track would then look
 *  missing (or disk-only), so the caller must refuse rather than offer purchases. */
export function rekordboxReadError(stats: OwnershipStats | undefined): string | null {
  if (!stats) return 'the library reader returned no stats';
  const rbError = (stats.errors || []).find(e => /^rekordbox:/i.test(e));
  if (rbError) return rbError.replace(/^rekordbox:\s*/i, '');
  if (!stats.rekordbox) return 'the Rekordbox collection is empty';
  return null;
}

function libraryTrackOf(row: OwnershipRow): TrackRecord {
  const m = row.libraryMatch!;
  return {
    key: normalizeBasic(`${m.artist} - ${m.title}`),
    artist: m.artist,
    title: m.title,
    filePath: m.filePath,
  };
}

/** Map bucketTracks() output back onto the CheckResult the IPC handlers have
 *  always returned. `libraryTracks` stays empty: the renderer never needs the
 *  whole collection, only the per-track answers. */
export function bucketsToCheckResult(tracks: TrackRecord[], buckets: OwnershipBuckets, libraryTotal: number): CheckResult {
  const src = (row: OwnershipRow): TrackRecord => tracks[row.sourceIndex];

  const matchedTracks: MatchedTrack[] = buckets.owned.map(row => {
    const lib = libraryTrackOf(row);
    return {
      ...src(row), filePath: lib.filePath, confidence: row.libraryConfidence, matchedLibraryTrack: lib,
      ...(row.linked ? { linked: true } : {}),
    };
  });

  const uncertainMatches: OwnershipUncertainMatch[] = buckets.probable
    .filter(row => row.libraryMatch)
    .map(row => ({ csvTrack: src(row), libraryTrack: libraryTrackOf(row), confidence: row.libraryConfidence, reason: row.reason }));

  const missingTracks: MissingTrack[] = [
    // A probable row without a match can't happen in bucketTracks, but if it
    // did it would be a track nobody owns, so it's missing rather than dropped.
    ...buckets.probable.filter(row => !row.libraryMatch),
    ...buckets.missing,
  ].map(row => ({
    ...src(row),
    bestMatch: row.libraryMatch ? { track: libraryTrackOf(row), confidence: row.libraryConfidence } : undefined,
  }));

  return {
    csvTotal: tracks.length,
    libraryTotal,
    matchedCount: matchedTracks.length,
    missingCount: missingTracks.length,
    uncertainCount: uncertainMatches.length,
    csvTracks: tracks,
    libraryTracks: [],
    matchedTracks,
    missingTracks,
    uncertainMatches,
    missing: missingTracks.map(t => `${t.artist} - ${t.title}`),
    total: tracks.length,
  };
}

function pickField(record: Record<string, string>, names: string[]): string {
  for (const [key, value] of Object.entries(record)) {
    if (names.includes(key.toLowerCase().trim())) return (value ?? '').trim();
  }
  return '';
}

/** CSV rows (from previewCsv) → TrackRecords, keyed the way the rest of the app
 *  keys them so the ignore list still applies. Same columns checkLibrary read. */
export function csvRecordsToTrackRecords(records: Array<Record<string, string>>): TrackRecord[] {
  const out: TrackRecord[] = [];
  for (const record of records) {
    const artist = pickField(record, ['artist', 'artists', 'performer']);
    const title = pickField(record, ['title', 'track', 'name', 'song']);
    if (!artist && !title) continue;
    out.push({
      key: artist && title ? normalizeBasic(`${artist} - ${title}`) : normalizeBasic(title || artist),
      artist: artist || 'Unknown Artist',
      title: title || 'Unknown Title',
      album: pickField(record, ['album']) || undefined,
      year: pickField(record, ['year', 'date']) || undefined,
      genre: pickField(record, ['genre']) || undefined,
    });
  }
  return out;
}

/** Comparable form of a collection path: Rekordbox and the filesystem disagree
 *  on case and on composed vs decomposed accents. */
export function collectionPathKey(p: string): string {
  return path.normalize(p).normalize('NFC').toLowerCase();
}

// ---------- The "I have it" picker ----------
//
// Find & buy flags a track to buy when the name matching can't find it in the
// library: a different spelling, a missing "feat.", a file tagged badly. The
// picker searches the same collection the check reads, and the track Ben picks
// is linked to the playlist track (library_links), so every later check counts
// it as owned.

/** A collection track as read_library.py reports it. */
export type CollectionTrack = {
  artist?: string;
  title?: string;
  album?: string;
  file_path?: string;
  in_rekordbox?: boolean;
  rb_id?: string | null;
  lossless?: boolean | null;
  container?: string | null;
};

/** File type for display, from the extension (the container when there's none). */
export function trackFormat(filePath: string, container?: string | null): string {
  const ext = path.extname(filePath || '').slice(1).toUpperCase();
  if (ext === 'AIF') return 'AIFF';
  return ext || (container || '').toUpperCase();
}

export function toPickTrack(t: CollectionTrack, confidence?: number): LibraryPickTrack {
  const filePath = t.file_path || '';
  return {
    artist: t.artist || '',
    title: t.title || '',
    album: t.album || '',
    filePath,
    inRekordbox: !!t.in_rekordbox,
    format: trackFormat(filePath, t.container),
    lossless: t.lossless ?? null,
    ...(confidence !== undefined ? { confidence } : {}),
  };
}

/** The collection with each track's search text worked out once. */
export type PickIndex = { tracks: CollectionTrack[]; texts: string[]; rekordboxCount: number };

export function buildPickIndex(tracks: CollectionTrack[]): PickIndex {
  return {
    tracks,
    texts: tracks.map(t => normalizeBasic(`${t.artist ?? ''} ${t.title ?? ''} ${t.album ?? ''} ${path.basename(t.file_path ?? '')}`)),
    rekordboxCount: tracks.filter(t => t.in_rekordbox).length,
  };
}

/**
 * Search the collection: every word of the query has to appear in the artist,
 * title, album or file name. The artist + title holding the whole query comes
 * first (an exact artist, title or "artist title" first of all), then tracks
 * in Rekordbox, then A to Z. `total` counts every match; `results` holds the
 * first `limit`.
 */
export function searchPickIndex(
  index: PickIndex,
  query: string,
  opts: { limit?: number; rekordboxOnly?: boolean } = {},
): { results: CollectionTrack[]; total: number } {
  const q = normalizeBasic(query || '');
  const words = q.split(' ').filter(Boolean);
  if (words.length === 0) return { results: [], total: 0 };

  const hits: Array<{ t: CollectionTrack; score: number }> = [];
  index.tracks.forEach((t, i) => {
    if (opts.rekordboxOnly && !t.in_rekordbox) return;
    if (!words.every(w => index.texts[i].includes(w))) return;
    const title = normalizeBasic(t.title ?? '');
    const artist = normalizeBasic(t.artist ?? '');
    const artistTitle = `${artist} ${title}`.trim();
    let score = 0;
    if (title === q || artist === q || artistTitle === q) score += 4;
    if (artistTitle.includes(q)) score += 2;
    if (words.every(w => artistTitle.includes(w))) score += 1;
    if (t.in_rekordbox) score += 0.5;
    hits.push({ t, score });
  });
  hits.sort((a, b) =>
    b.score - a.score
    || (a.t.artist ?? '').localeCompare(b.t.artist ?? '', undefined, { sensitivity: 'base' })
    || (a.t.title ?? '').localeCompare(b.t.title ?? '', undefined, { sensitivity: 'base' }));
  return { results: hits.slice(0, opts.limit ?? 100).map(h => h.t), total: hits.length };
}

/** The collection track at this path, or undefined (Rekordbox's copy first). */
export function findCollectionTrack(tracks: CollectionTrack[], filePath: string): CollectionTrack | undefined {
  const want = collectionPathKey(filePath);
  let found: CollectionTrack | undefined;
  for (const t of tracks) {
    if (!t.file_path || collectionPathKey(t.file_path) !== want) continue;
    if (t.in_rekordbox) return t;
    found ??= t;
  }
  return found;
}
