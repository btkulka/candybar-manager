// Hand-made links ("I have it" on Find & buy): read from candybar.db by
// read_library.py, applied by bucketTracks so every caller (the app, the MCP
// tools, the CLI) counts a linked track as owned.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildLibraryIndex, makeTrackKey } from '../matching.mjs';
import { bucketTracks, linkResolver, loadLibrary } from '../library.mjs';

const collection = () => [
  { artist: 'Chris Lake', title: 'Turn Off The Lights (Extended Mix)', file_path: '/Volumes/Candy Bar/Music/C/Chris Lake - Turn Off The Lights.aiff', in_rekordbox: true, rb_id: '101' },
  { artist: 'Unknown Artist', title: 'Track 07', file_path: '/Volumes/Candy Bar/Music/U/track07.wav', in_rekordbox: true, rb_id: '202' },
  { artist: 'Disk Only', title: 'Loose File', file_path: '/Users/ben/Downloads/loose.aiff', in_rekordbox: false },
];
const linkFor = (artist, title, file_path, rb_id = null) => [makeTrackKey(artist, title), { key: makeTrackKey(artist, title), file_path, rb_id }];

describe('bucketTracks with links', () => {
  it('owns a linked track the name matching would have missed', () => {
    const index = buildLibraryIndex(collection());
    const wanted = [{ artist: 'Chris Lake, Aatig', title: 'Turn Off The Lights' }, { artist: 'Nobody', title: 'Nothing' }];
    const before = bucketTracks(wanted.map(w => ({ ...w })), { index, ignored: new Set() });
    expect(before.owned).toHaveLength(0);

    const links = new Map([linkFor('Nobody', 'Nothing', '/Volumes/Candy Bar/Music/U/track07.wav', '202')]);
    const after = bucketTracks(wanted.map(w => ({ ...w })), { index, ignored: new Set(), links });
    expect(after.owned).toHaveLength(1);
    expect(after.owned[0]).toMatchObject({
      title: 'Nothing', libraryStatus: 'owned', linked: true, libraryConfidence: 1,
      libraryMatch: { title: 'Track 07', filePath: '/Volumes/Candy Bar/Music/U/track07.wav', inRekordbox: true },
    });
    expect(after.owned.length + after.probable.length + after.missing.length).toBe(wanted.length);
  });

  it('keys links the app\'s way whatever key the caller brought', () => {
    const index = buildLibraryIndex(collection());
    const links = new Map([linkFor('Nobody', 'Nothing', '/Volumes/Candy Bar/Music/U/track07.wav')]);
    const { owned } = bucketTracks([{ key: 'some other key scheme', artist: 'Nobody', title: 'Nothing' }], { index, ignored: new Set(), links });
    expect(owned).toHaveLength(1);
  });

  it('owns a link to a file Rekordbox never imported, since Ben said so', () => {
    const index = buildLibraryIndex(collection());
    const links = new Map([linkFor('Somebody', 'Something', '/Users/ben/Downloads/loose.aiff')]);
    const { owned } = bucketTracks([{ artist: 'Somebody', title: 'Something' }], { index, ignored: new Set(), links });
    expect(owned[0]).toMatchObject({ linked: true, libraryMatch: { inRekordbox: false } });
  });

  it('follows a Rekordbox relocation by content ID, and falls back to name matching when the track is gone', () => {
    const moved = collection();
    moved[1].file_path = '/Volumes/Time Machin/Music/U/track07.wav';
    const index = buildLibraryIndex(moved);
    const relocated = new Map([linkFor('Nobody', 'Nothing', '/Volumes/Candy Bar/Music/U/track07.wav', '202')]);
    expect(linkResolver(index, relocated)(makeTrackKey('Nobody', 'Nothing'))?.file_path).toBe('/Volumes/Time Machin/Music/U/track07.wav');

    const gone = new Map([linkFor('Nobody', 'Nothing', '/Volumes/Candy Bar/Music/X/deleted.wav', '999')]);
    const { owned, missing } = bucketTracks([{ artist: 'Nobody', title: 'Nothing' }], { index, ignored: new Set(), links: gone });
    expect(owned).toHaveLength(0);
    expect(missing).toHaveLength(1);
    expect(missing[0].linked).toBeUndefined();
  });

  it('matches the path regardless of case and accent composition', () => {
    const index = buildLibraryIndex([{ artist: 'A', title: 'B', file_path: '/Volumes/Candy Bar/Music/Rosé.aiff', in_rekordbox: true }]);
    const links = new Map([linkFor('X', 'Y', '/volumes/candy bar/music/Rosé.AIFF')]);
    expect(linkResolver(index, links)(makeTrackKey('X', 'Y'))?.title).toBe('B');
  });

  it('leaves ignored tracks skipped even when linked', () => {
    const index = buildLibraryIndex(collection());
    const links = new Map([linkFor('Nobody', 'Nothing', '/Volumes/Candy Bar/Music/U/track07.wav')]);
    const r = bucketTracks([{ artist: 'Nobody', title: 'Nothing' }], { index, ignored: new Set([makeTrackKey('Nobody', 'Nothing')]), links });
    expect(r.skipped).toHaveLength(1);
    expect(r.owned).toHaveLength(0);
  });
});

// The real reader against a throwaway candybar.db, Rekordbox off (no pyrekordbox needed).
let python = null;
try { execFileSync('python3', ['-c', 'import sqlite3'], { stdio: 'ignore' }); python = 'python3'; } catch { /* no python: skip */ }

describe.skipIf(!python)('read_library.py links', () => {
  let tmp;
  const makeDb = (file, withLinks) => {
    const sql = [
      'CREATE TABLE library_tracks (artist TEXT, title TEXT, album TEXT, file_path TEXT, container TEXT, codec TEXT, bit_depth INT, sample_rate INT, bit_rate INT, lossless INT, date_added TEXT)',
      'CREATE TABLE ignored_tracks (key TEXT PRIMARY KEY, artist TEXT, title TEXT)',
      "INSERT INTO library_tracks VALUES ('Unknown Artist', 'Track 07', '', '/m/track07.wav', 'wav', 'pcm', 16, 44100, 1411, 1, '')",
      ...(withLinks ? [
        "CREATE TABLE library_links (key TEXT PRIMARY KEY, artist TEXT, title TEXT, file_path TEXT, rb_id TEXT, lib_artist TEXT, lib_title TEXT, linked_at TEXT)",
        `INSERT INTO library_links VALUES ('${makeTrackKey('Nobody', 'Nothing')}', 'Nobody', 'Nothing', '/m/track07.wav', NULL, 'Unknown Artist', 'Track 07', '')`,
      ] : []),
    ];
    execFileSync(python, ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); [c.execute(s) for s in sys.argv[2:]]; c.commit()', file, ...sql]);
  };

  beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'read-library-')); });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('reads the links and bucketTracks applies them', async () => {
    const db = path.join(tmp, 'with-links.db');
    makeDb(db, true);
    const lib = await loadLibrary({ python, candybarDbPath: db, rekordbox: false });
    expect([...lib.links.keys()]).toEqual([makeTrackKey('Nobody', 'Nothing')]);
    const { owned } = bucketTracks([{ artist: 'Nobody', title: 'Nothing' }], lib);
    expect(owned[0]).toMatchObject({ linked: true, libraryMatch: { filePath: '/m/track07.wav' } });
  });

  it('reads a DB from before links existed', async () => {
    const db = path.join(tmp, 'no-links.db');
    makeDb(db, false);
    const lib = await loadLibrary({ python, candybarDbPath: db, rekordbox: false });
    expect(lib.links.size).toBe(0);
    expect(lib.index.tracks).toHaveLength(1);
  });
});
