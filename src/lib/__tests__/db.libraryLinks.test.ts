import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';

vi.mock('electron', () => ({ app: { getPath: vi.fn(() => os.tmpdir()) } }));

// better-sqlite3 is rebuilt for Electron (postinstall), so it only loads under
// Electron's Node. Run these with:
//   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     node_modules/vitest/vitest.mjs run src/lib/__tests__/db.libraryLinks.test.ts
// Under plain `npx vitest` they skip.
let sqliteLoads = true;
try { new Database(':memory:').close(); } catch { sqliteLoads = false; }

import { initDatabase, closeDatabase, saveLibraryLink, removeLibraryLink, listLibraryLinks } from '../db';

let tmp: string;

describe.skipIf(!sqliteLoads)('db: library links ("I have it")', () => {
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'db-links-'));
    initDatabase(path.join(tmp, 'candybar.db'));
  });
  afterAll(() => {
    closeDatabase();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const link = { key: 'nobody - nothing', artist: 'Nobody', title: 'Nothing', filePath: '/m/track07.wav', rbId: '7', libArtist: 'Unknown Artist', libTitle: 'Track 07' };

  it('saves, replaces and removes a link by its key', () => {
    expect(saveLibraryLink(link)).toMatchObject({ ...link, linkedAt: expect.any(String) });
    // Linking the same playlist track again replaces the old link.
    saveLibraryLink({ ...link, filePath: '/m/other.aiff', rbId: null, libTitle: 'Other' });
    expect(listLibraryLinks()).toEqual([expect.objectContaining({ key: link.key, filePath: '/m/other.aiff', rbId: null, libTitle: 'Other' })]);

    expect(removeLibraryLink(link.key)).toBe(true);
    expect(removeLibraryLink(link.key)).toBe(false);
    expect(listLibraryLinks()).toEqual([]);
  });

  it('is the table read_library.py reads', () => {
    saveLibraryLink(link);
    const db = new Database(path.join(tmp, 'candybar.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT key, file_path, rb_id FROM library_links').all()).toEqual([{ key: link.key, file_path: link.filePath, rb_id: '7' }]);
    } finally {
      db.close();
    }
  });
});
