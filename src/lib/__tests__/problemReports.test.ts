import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { initProblemReports, stopProblemReports, noteProblem, reportProblem, sendProblems, problemReportsStatus } from '../problemReports';
import { initOpLog, resetOpLog, recordEvent, onOpFailed } from '../opLog';

type Posted = { url: string; auth: string; body: { app: string; items: Array<{ id: string; kind: string; message: string; context?: Record<string, unknown> }>; bundle?: { name: string; data: string } } };

let dir: string;
let posted: Posted[];
let answer: (p: Posted) => { status: number; body: unknown };
let target: { url: string; key: string } | null;

const fakeFetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
  const p: Posted = { url, auth: init.headers.authorization, body: JSON.parse(init.body) };
  posted.push(p);
  const a = answer(p);
  return { ok: a.status < 300, status: a.status, json: async () => a.body };
}) as unknown as typeof fetch;

const takeAll = (p: Posted) => ({ status: 200, body: { ok: true, received: p.body.items.map((i) => i.id) } });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'problems-'));
  posted = [];
  answer = takeAll;
  target = { url: 'http://100.1.2.3:4791/', key: 'k1' };
  initProblemReports({ dir, version: '9.9.9', target: async () => target, fetch: fakeFetch });
});

afterEach(() => {
  stopProblemReports();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('problem reports', () => {
  it('counts the same error up instead of adding it again, and scrubs email addresses', () => {
    noteProblem('error', 'Scan failed for kay@example.com');
    noteProblem('error', 'Scan failed for kay@example.com');
    noteProblem('error', 'Something else');
    const s = problemReportsStatus();
    expect(s.waiting).toBe(2);
    const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'outbox.json'), 'utf8'));
    stopProblemReports(); // writes the outbox now
    expect(saved().items[0].message).toBe('Scan failed for [email]');
    expect(saved().items[0].context.count).toBe(2);
  });

  it('sends to /api/reports with the key, and keeps only what Benhäus did not take', async () => {
    noteProblem('error', 'one');
    noteProblem('failed-op', 'two');
    answer = (p) => ({ status: 200, body: { ok: true, received: p.body.items.filter((i) => i.message !== 'two').map((i) => i.id) } });
    await sendProblems();
    expect(posted[0].url).toBe('http://100.1.2.3:4791/api/reports');
    expect(posted[0].auth).toBe('Bearer k1');
    expect(posted[0].body.app).toBe('track-lab');
    expect(problemReportsStatus()).toMatchObject({ waiting: 1, lastError: expect.any(String) });
  });

  it('keeps everything and says why when Benhäus refuses the key or is out of reach', async () => {
    noteProblem('error', 'one');
    answer = () => ({ status: 401, body: { ok: false, error: 'Unknown key' } });
    await sendProblems();
    expect(problemReportsStatus()).toMatchObject({ waiting: 1, lastError: expect.stringContaining('key') });
    answer = takeAll;
    await sendProblems();
    expect(problemReportsStatus()).toMatchObject({ waiting: 0, lastError: null });
  });

  it('sends nothing until an address and key are set', async () => {
    target = null;
    noteProblem('error', 'one');
    await sendProblems();
    expect(posted).toHaveLength(0);
    expect(problemReportsStatus().configured).toBe(false);
  });

  it('sends a report at once, with its zip, and removes the zip once taken', async () => {
    const zip = path.join(os.tmpdir(), `report-${Date.now()}.zip`);
    fs.writeFileSync(zip, 'PK-fake');
    await reportProblem('The Sort page froze', zip);
    expect(posted).toHaveLength(1);
    expect(posted[0].body.items[0]).toMatchObject({ kind: 'report', message: 'The Sort page froze' });
    expect(Buffer.from(posted[0].body.bundle!.data, 'base64').toString()).toBe('PK-fake');
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.zip'))).toEqual([]);
  });

  it('hears of operations that end in an error', () => {
    initOpLog(dir);
    const stop = onOpFailed((op) => noteProblem('failed-op', `${op.name} failed: ${op.error}`));
    recordEvent('library:scan', { error: new Error('disk gone') });
    stop();
    resetOpLog();
    expect(problemReportsStatus().waiting).toBe(1);
  });
});
