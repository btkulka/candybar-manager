import { describe, it, expect } from 'vitest';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  toOwnershipInput, bucketsToCheckResult, rekordboxReadError, csvRecordsToTrackRecords,
  collectionPathKey, buildPickIndex, searchPickIndex, toPickTrack, findCollectionTrack, trackFormat,
  type OwnershipBuckets, type OwnershipUncertainMatch, type CollectionTrack,
} from '../libraryOwnership';
import type { TrackRecord } from '../musicLibraryCheck';

// The real engine, so the adapter is tested against what bucketTracks emits.
const engineUrl = pathToFileURL(path.resolve(__dirname, '..', '..', '..', 'lib', 'sourcing', 'matching.mjs')).href;
const libraryUrl = pathToFileURL(path.resolve(__dirname, '..', '..', '..', 'lib', 'sourcing', 'library.mjs')).href;

const rec = (artist: string, title: string): TrackRecord => ({ key: `${artist} - ${title}`.toLowerCase(), artist, title });

async function bucket(wanted: TrackRecord[], collection: Array<Record<string, unknown>>, links?: Map<string, unknown>): Promise<OwnershipBuckets> {
  const { buildLibraryIndex } = await import(engineUrl);
  const { bucketTracks } = await import(libraryUrl);
  const index = buildLibraryIndex(collection);
  return bucketTracks(toOwnershipInput(wanted), { index, ignored: new Set(), links });
}

describe('bucketsToCheckResult', () => {
  it('owns only what Rekordbox holds; a disk-only file is probable, not owned', async () => {
    const wanted = [
      rec('Fred again..', 'Delilah (pull me out of this)'),
      rec('Four Tet', 'Baby'),
      rec('Nobody Knows', 'This Song'),
    ];
    const buckets = await bucket(wanted, [
      { artist: 'Fred again..', title: 'Delilah (pull me out of this)', file_path: '/Volumes/Candy Bar/Music/F/delilah.aiff', in_rekordbox: true },
      { artist: 'Four Tet', title: 'Baby', file_path: '/Volumes/Candy Bar/tracks_to_organize/baby.wav', in_rekordbox: false },
    ]);
    const result = bucketsToCheckResult(wanted, buckets, 2);

    expect(result.matchedTracks.map(t => t.title)).toEqual(['Delilah (pull me out of this)']);
    expect(result.matchedTracks[0].matchedLibraryTrack?.filePath).toBe('/Volumes/Candy Bar/Music/F/delilah.aiff');
    // The original record (and its app-style key, which the ignore list uses) survives.
    expect(result.matchedTracks[0].key).toBe(wanted[0].key);

    expect(result.uncertainMatches).toHaveLength(1);
    const probable = result.uncertainMatches[0] as OwnershipUncertainMatch;
    expect(probable.csvTrack.title).toBe('Baby');
    expect(probable.reason).toBe('file on disk, not in Rekordbox');
    expect(probable.libraryTrack.filePath).toBe('/Volumes/Candy Bar/tracks_to_organize/baby.wav');

    expect(result.missingTracks.map(t => t.title)).toEqual(['This Song']);
    expect(result.csvTotal).toBe(3);
    expect(result.matchedCount + result.uncertainCount + result.missingCount).toBe(3);
    expect(result.libraryTracks).toEqual([]);
  });

  it('marks a hand-linked track owned and linked, keeping the playlist\'s own names', async () => {
    const { makeTrackKey } = await import(engineUrl);
    const wanted = [rec('Nobody', 'Nothing'), rec('Four Tet', 'Baby')];
    const links = new Map([[makeTrackKey('Nobody', 'Nothing'), { file_path: '/m/track07.wav', rb_id: '7' }]]);
    const buckets = await bucket(wanted, [
      { artist: 'Unknown Artist', title: 'Track 07', file_path: '/m/track07.wav', in_rekordbox: true, rb_id: '7' },
    ], links);
    const result = bucketsToCheckResult(wanted, buckets, 1);
    expect(result.matchedTracks).toHaveLength(1);
    expect(result.matchedTracks[0]).toMatchObject({
      artist: 'Nobody', title: 'Nothing', key: wanted[0].key, linked: true, confidence: 1,
      matchedLibraryTrack: { artist: 'Unknown Artist', title: 'Track 07', filePath: '/m/track07.wav' },
    });
    expect(result.missingTracks.map(t => t.title)).toEqual(['Baby']);
  });

  it('accounts for every input row', async () => {
    const wanted = Array.from({ length: 12 }, (_, i) => rec(`Artist ${i}`, `Title ${i}`));
    const buckets = await bucket(wanted, [{ artist: 'Artist 3', title: 'Title 3', file_path: '/a.aiff', in_rekordbox: true }]);
    const result = bucketsToCheckResult(wanted, buckets, 1);
    expect(result.matchedCount + result.uncertainCount + result.missingCount).toBe(wanted.length);
  });
});

describe('rekordboxReadError', () => {
  it('flags a failed or empty Rekordbox read', () => {
    expect(rekordboxReadError({ rekordbox: 0, candybar: 10, disk_only: 10, errors: ['rekordbox: No module named pyrekordbox'] }))
      .toBe('No module named pyrekordbox');
    expect(rekordboxReadError({ rekordbox: 0, candybar: 10, disk_only: 10, errors: [] })).toMatch(/empty/);
    expect(rekordboxReadError(undefined)).not.toBeNull();
  });

  it('passes a healthy read even when candybar.db had trouble', () => {
    expect(rekordboxReadError({ rekordbox: 5000, candybar: 0, disk_only: 0, errors: ['candybar: locked'] })).toBeNull();
  });
});

describe('csvRecordsToTrackRecords', () => {
  it('reads the same columns checkLibrary did and keys like the rest of the app', () => {
    const tracks = csvRecordsToTrackRecords([
      { 'Track Name': 'x', Artist: 'Daft Punk', Title: 'One More Time', Album: 'Discovery' },
      { artists: 'Bicep', name: 'Glue' },
      { Artist: '', Title: '' },
    ]);
    expect(tracks).toHaveLength(2);
    expect(tracks[0]).toMatchObject({ artist: 'Daft Punk', title: 'One More Time', album: 'Discovery', key: 'daft punk one more time' });
    expect(tracks[1]).toMatchObject({ artist: 'Bicep', title: 'Glue' });
  });
});

describe('collectionPathKey', () => {
  it('ignores case and accent composition', () => {
    const composed = '/Volumes/Candy Bar/Music/Rosé.aiff';
    const decomposed = '/Volumes/Candy Bar/music/Rosé.AIFF';
    expect(collectionPathKey(composed)).toBe(collectionPathKey(decomposed));
  });
});

describe('the "I have it" picker search', () => {
  const tracks: CollectionTrack[] = [
    { artist: 'Chris Lake', title: 'Turn Off The Lights', album: 'Turn Off The Lights', file_path: '/m/C/chris-lake-totl.aiff', in_rekordbox: true, rb_id: '1' },
    { artist: 'Chris Lake', title: 'Free Your Body', file_path: '/m/C/free.wav', in_rekordbox: true },
    { artist: 'Lights', title: 'Siberia', file_path: '/m/L/siberia.mp3', in_rekordbox: false },
    { artist: 'Unknown Artist', title: 'Track 07', file_path: '/m/U/Turn Off The Lights (Extended).aif', in_rekordbox: true },
    { artist: 'Beyoncé', title: 'Cuff It (Wetter Remix)', file_path: '/m/B/cuff.flac', in_rekordbox: true },
  ];
  const index = buildPickIndex(tracks);

  it('needs every word, in the artist, title, album or file name', () => {
    expect(searchPickIndex(index, 'chris lights').results.map(t => t.title)).toEqual(['Turn Off The Lights']);
    // The badly tagged copy is found by its file name.
    expect(searchPickIndex(index, 'turn off extended').results.map(t => t.title)).toEqual(['Track 07']);
    expect(searchPickIndex(index, '   ').total).toBe(0);
    expect(searchPickIndex(index, 'zzz').total).toBe(0);
  });

  it('ranks the artist and title holding the query above album and file-name hits, then Rekordbox tracks', () => {
    const r = searchPickIndex(index, 'turn off the lights').results;
    expect(r[0].title).toBe('Turn Off The Lights');
    expect(r.map(t => t.title)).toContain('Track 07');
    const lights = searchPickIndex(index, 'lights').results.map(t => t.artist);
    expect(lights[0]).toBe('Lights');
  });

  it('ignores accents and punctuation, filters to Rekordbox, and caps the results', () => {
    expect(searchPickIndex(index, 'beyonce cuff').results).toHaveLength(1);
    expect(searchPickIndex(index, 'lights', { rekordboxOnly: true }).results.every(t => t.in_rekordbox)).toBe(true);
    const capped = searchPickIndex(index, 'chris', { limit: 1 });
    expect(capped.results).toHaveLength(1);
    expect(capped.total).toBe(2);
    expect(index.rekordboxCount).toBe(4);
  });

  it('shapes tracks for the picker and finds one by path', () => {
    expect(toPickTrack(tracks[3])).toMatchObject({ title: 'Track 07', format: 'AIFF', inRekordbox: true, lossless: null });
    expect(toPickTrack(tracks[0], 0.42).confidence).toBe(0.42);
    expect(trackFormat('', 'wav')).toBe('WAV');
    expect(findCollectionTrack(tracks, '/M/c/FREE.wav')?.title).toBe('Free Your Body');
    expect(findCollectionTrack(tracks, '/m/nowhere.wav')).toBeUndefined();
    // Rekordbox's row wins over the disk scan's copy of the same file.
    expect(findCollectionTrack([{ file_path: '/x.wav', title: 'scan' }, { file_path: '/x.wav', title: 'rb', in_rekordbox: true }], '/x.wav')?.title).toBe('rb');
  });
});
