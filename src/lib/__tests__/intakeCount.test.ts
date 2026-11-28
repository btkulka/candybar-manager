import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { countIntakeTracks } from '../intakeCount';

let dir: string;

async function touch(...parts: string[]) {
  const file = path.join(dir, ...parts);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, 'x');
}

async function listAll(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(root, { withFileTypes: true })) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) out.push(...await listAll(full));
    else out.push(path.relative(dir, full));
  }
  return out.sort();
}

describe('countIntakeTracks', () => {
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'intake-count-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('counts the tracks a check would list: the top level, and what sits in sub-folders', async () => {
    await touch('one.aiff');
    await touch('two.flac');
    await touch('An EP', 'three.wav');
    await touch('An EP', 'disc 2', 'four.aif');
    expect(await countIntakeTracks(dir)).toEqual({ count: 4, lossy: 0 });
  });

  it('says how many of them were set aside as not full quality', async () => {
    await touch('keeper.aiff');
    await touch('lossy', 'rip.mp3');
    await touch('lossy', 'another.m4a');
    expect(await countIntakeTracks(dir)).toEqual({ count: 3, lossy: 2 });
  });

  it('leaves out what a check leaves out', async () => {
    await touch('real.aiff');
    await touch('notes.txt');
    await touch('cover.jpg');
    await touch('archive.zip');
    await touch('.hidden.aiff');
    await touch('.cache', 'buried.aiff');
    // A conversion or download still in flight
    await touch('track.converting-123-abc.aiff');
    await touch('track.flac.partial-99');
    // A restore's files stay where the restore put them
    await touch('restore_recovered', 'old.aiff');
    await touch('staging', 'mid-restore.aiff');
    expect(await countIntakeTracks(dir, { protectedDirs: [path.join(dir, 'staging')] })).toEqual({ count: 1, lossy: 0 });
  });

  it('only reads: nothing is moved, renamed or tidied away', async () => {
    await touch('top.aiff');
    await touch('Sub', 'inner.aiff');
    await touch('Sub', '.DS_Store');
    await fs.mkdir(path.join(dir, 'Empty'));
    const before = await listAll(dir);
    await countIntakeTracks(dir);
    expect(await listAll(dir)).toEqual(before);
    expect((await fs.stat(path.join(dir, 'Empty'))).isDirectory()).toBe(true);
  });

  it('throws for a folder that is not there (the drive is unplugged)', async () => {
    await expect(countIntakeTracks(path.join(dir, 'nope'))).rejects.toThrow();
  });
});
