import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));

import { setFreeDownload } from '../soundcloudSets';
import type { SetRow } from '../soundcloudSession';

const row = (free: SetRow['free'], over: Partial<SetRow> = {}): SetRow => ({
  scId: 1, artist: 'A', title: 'T', duration: 300, url: 'https://soundcloud.com/a/t',
  scTitle: 'A - T [FREE DL]', uploader: 'a', free, ...over,
});

describe('setFreeDownload', () => {
  it('describes the download button and gates', () => {
    expect(setFreeDownload(row({ kind: 'native', gate: null, reason: 'SoundCloud download button' }))).toEqual({
      kind: 'native', url: 'https://soundcloud.com/a/t', listedAs: 'A - T [FREE DL]', uploader: 'a',
      gateHost: null, reason: 'SoundCloud download button',
    });
    expect(setFreeDownload(row({ kind: 'gate', gate: { host: 'hypeddit.com', url: 'https://hypeddit.com/x' }, reason: '' }))?.reason)
      .toBe('Free download via hypeddit.com');
    expect(setFreeDownload(row({ kind: 'gate', gate: { host: null, url: 'https://odd.example/x' }, reason: 'unknown host odd.example' }))?.reason)
      .toBe('Free download link (unknown host odd.example)');
  });

  it('is null for a track with nothing free, or no page to fetch from', () => {
    expect(setFreeDownload(row({ kind: 'none', gate: null, reason: 'no download offered' }))).toBeNull();
    expect(setFreeDownload(row(undefined))).toBeNull();
    expect(setFreeDownload(row({ kind: 'native', gate: null, reason: '' }, { url: null }))).toBeNull();
  });
});

describe('SoundCloud likes as a source', () => {
  it('recognises the likes address and nothing else', async () => {
    const { isSoundCloudLikesLink } = await import('../soundcloudSets');
    expect(isSoundCloudLikesLink('https://soundcloud.com/you/likes')).toBe(true);
    expect(isSoundCloudLikesLink('soundcloud.com/you/likes/')).toBe(true);
    expect(isSoundCloudLikesLink('https://soundcloud.com/nhi-dj/likes')).toBe(false);
    expect(isSoundCloudLikesLink('https://soundcloud.com/you/sets/likes')).toBe(false);
  });

  it('leaves out own uploads and tracks already fetched, even deleted ones', async () => {
    const { likesToCheck } = await import('../soundcloudSets');
    const row = (scId: number, uploaderId: number) => ({ scId, uploaderId, artist: 'A', title: `T${scId}`, duration: 100, url: `https://soundcloud.com/x/${scId}` });
    const fetched = new Set([2]);
    const r = likesToCheck([row(1, 9), row(2, 9), row(3, 7)], t => t.uploaderId === 7, id => fetched.has(id));
    expect(r.keep.map(t => t.scId)).toEqual([1]);
    expect(r.alreadyFetched).toBe(1);
    expect(r.ownUploads).toBe(1);
  });
});
