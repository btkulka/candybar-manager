// ============================================================
// Problem reports: what goes wrong on this Mac, sent to Ben's
// Benhäus over Tailscale so he can fix it (Kourtney's Track Lab).
//
//   - errors (the log's error lines), crashes, and operations that
//     ended in an error (opLog's onOpFailed) are noted as they happen;
//   - Report a problem (Settings → Help) adds the person's own words
//     and the support report's zip;
//   - all of it waits in the profile's problem-reports/outbox.json
//     until Benhäus takes it: every few hours, at once for a report,
//     and again later when Ben's PC is asleep or this Mac is offline.
//
// Benhäus's POST /api/reports (its phone remote, on its Tailscale
// address) files it under whoever's key it came with. Nothing is
// sent until Settings → Help has Benhäus's address and a key.
// Personal details are scrubbed (scrubForReport) before anything
// is kept.
// ============================================================

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { scrubForReport } from './supportReport';
import { createScopedLogger } from './logger';

export const PROBLEM_LOG_SCOPE = 'ProblemReports';
const log = createScopedLogger(PROBLEM_LOG_SCOPE);

export type ProblemKind = 'error' | 'crash' | 'failed-op' | 'report';

export type ProblemItem = {
  id: string;
  kind: ProblemKind;
  at: string;
  message: string;
  detail?: string;
  source?: string;
  context?: Record<string, unknown>;
};

export type ProblemReportsStatus = {
  /** Benhäus's address and a key are set. */
  configured: boolean;
  waiting: number;
  /** Of those, the person's own reports. */
  reports: number;
  sending: boolean;
  lastSentAt: string | null;
  lastError: string | null;
};

type Outbox = { items: ProblemItem[]; bundles: Record<string, string>; lastSentAt?: string; lastError?: string };

export type ProblemReportsDeps = {
  /** The profile's problem-reports folder. */
  dir: string;
  version: string;
  /** Benhäus's address (http://<tailscale ip>:<port>) and the key it knows this person by; null when not set up. */
  target: () => Promise<{ url: string; key: string } | null>;
  /** Tell the window the status changed. */
  changed?: (status: ProblemReportsStatus) => void;
  fetch?: typeof fetch;
};

/** Items kept at most; the oldest automatic ones go first, never a person's report. */
const MAX_ITEMS = 1000;
/** The same problem again within this long counts up instead of adding another. */
const SAME_WINDOW_MS = 10 * 60 * 1000;
const SEND_EVERY_MS = 3 * 60 * 60 * 1000;
const FIRST_SEND_MS = 60 * 1000;
const BATCH = 200;
const MAX_TEXT = 4000;

let deps: ProblemReportsDeps | null = null;
let box: Outbox = { items: [], bundles: {} };
let sending: Promise<void> | null = null;
let timer: NodeJS.Timeout | null = null;
let saveQueued = false;
/** Whether the last send found Benhäus's address and a key set. */
let lastTarget = false;

const outboxFile = () => path.join(deps!.dir, 'outbox.json');
const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}…` : s);
const clean = (s: string, n?: number) => clip(scrubForReport(s.split(os.homedir()).join('~')), n);

export function initProblemReports(d: ProblemReportsDeps): void {
  deps = d;
  fs.mkdirSync(d.dir, { recursive: true });
  try {
    const saved = JSON.parse(fs.readFileSync(outboxFile(), 'utf8')) as Partial<Outbox>;
    box = { items: Array.isArray(saved.items) ? saved.items : [], bundles: saved.bundles ?? {}, lastSentAt: saved.lastSentAt, lastError: saved.lastError };
  } catch {
    box = { items: [], bundles: {} };
  }
  if (timer) clearInterval(timer);
  timer = setInterval(() => void sendProblems(), SEND_EVERY_MS);
  timer.unref?.();
  setTimeout(() => void sendProblems(), FIRST_SEND_MS).unref?.();
  void d.target().then((t) => { lastTarget = Boolean(t); }, () => {});
}

export function stopProblemReports(): void {
  if (timer) clearInterval(timer);
  timer = null;
  saveNow();
}

function saveNow(): void {
  if (!deps) return;
  try {
    fs.writeFileSync(outboxFile(), JSON.stringify(box));
  } catch (err) {
    log.warn('Could not save the problem outbox:', err);
  }
}

/** Saved a moment later, so a burst of errors is one write. */
function save(): void {
  deps?.changed?.(problemReportsStatus());
  if (saveQueued) return;
  saveQueued = true;
  setTimeout(() => { saveQueued = false; saveNow(); }, 1000).unref?.();
}

/** Note something that went wrong, to go out with the next send. */
export function noteProblem(kind: Exclude<ProblemKind, 'report'>, message: string, o: { detail?: string; source?: string; context?: Record<string, unknown> } = {}): void {
  if (!deps) return;
  const text = clean(message, 1000);
  const now = Date.now();
  const same = box.items.find((i) => i.kind === kind && i.message === text && now - Date.parse(i.at) < SAME_WINDOW_MS);
  if (same) {
    same.context = { ...same.context, count: Number(same.context?.count ?? 1) + 1, lastAt: new Date(now).toISOString() };
  } else {
    box.items.push({
      id: crypto.randomUUID(), kind, at: new Date(now).toISOString(), message: text,
      ...(o.detail ? { detail: clean(o.detail) } : {}),
      ...(o.source ? { source: o.source } : {}),
      ...(o.context ? { context: cleanContext(o.context) } : {}),
    });
    trim();
  }
  save();
}

/** A context scrubbed like the text, or cut to a preview when it's long. */
function cleanContext(context: Record<string, unknown>): Record<string, unknown> {
  const text = scrubForReport(JSON.stringify(context).split(JSON.stringify(os.homedir()).slice(1, -1)).join('~'));
  if (text.length <= 2000) return JSON.parse(text) as Record<string, unknown>;
  return { preview: clip(text, 2000) };
}

function trim(): void {
  while (box.items.length > MAX_ITEMS) {
    const i = box.items.findIndex((x) => x.kind !== 'report');
    if (i < 0) break;
    box.items.splice(i, 1);
  }
}

/** The person's own report, with the support report's zip when there is one; sent at once. */
export async function reportProblem(message: string, bundle: string | null): Promise<ProblemReportsStatus> {
  if (!deps) throw new Error('Problem reports aren\'t running');
  const item: ProblemItem = { id: crypto.randomUUID(), kind: 'report', at: new Date().toISOString(), message: clean(message.trim() || 'Something isn\'t working.') };
  box.items.push(item);
  if (bundle) {
    const kept = path.join(deps.dir, `${item.id}.zip`);
    await fs.promises.rename(bundle, kept).catch(() => fs.promises.copyFile(bundle, kept));
    box.bundles[item.id] = kept;
  }
  saveNow();
  await sendProblems();
  return problemReportsStatus();
}

export function problemReportsStatus(): ProblemReportsStatus {
  return {
    configured: Boolean(lastTarget),
    waiting: box.items.length,
    reports: box.items.filter((i) => i.kind === 'report').length,
    sending: Boolean(sending),
    lastSentAt: box.lastSentAt ?? null,
    lastError: box.lastError ?? null,
  };
}


/** Send what's waiting. One send at a time; a second call waits for the first. */
export function sendProblems(): Promise<void> {
  if (!deps) return Promise.resolve();
  sending ??= sendAll().finally(() => {
    sending = null;
    deps?.changed?.(problemReportsStatus());
  });
  deps.changed?.(problemReportsStatus());
  return sending;
}

async function sendAll(): Promise<void> {
  const d = deps!;
  const target = await d.target().catch(() => null);
  lastTarget = Boolean(target);
  if (!target || box.items.length === 0) return;
  const url = `${target.url.replace(/\/+$/, '')}/api/reports`;
  try {
    // Each report with its zip on its own, then everything else in batches.
    for (const item of box.items.filter((i) => i.kind === 'report')) {
      const zip = box.bundles[item.id];
      const data = zip ? await fs.promises.readFile(zip).catch(() => null) : null;
      await post(url, target.key, [item], data ? { name: path.basename(zip), data: data.toString('base64') } : undefined);
    }
    for (let rest = box.items.filter((i) => i.kind !== 'report'); rest.length; rest = box.items.filter((i) => i.kind !== 'report')) {
      await post(url, target.key, rest.slice(0, BATCH));
    }
    box.lastSentAt = new Date().toISOString();
    box.lastError = undefined;
  } catch (err) {
    box.lastError = err instanceof Error ? err.message : String(err);
    log.warn('Problem reports not sent:', box.lastError);
  }
  saveNow();
}

async function post(url: string, key: string, items: ProblemItem[], bundle?: { name: string; data: string }): Promise<void> {
  const d = deps!;
  const res = await (d.fetch ?? fetch)(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ app: 'track-lab', version: d.version, machine: os.hostname(), platform: `${process.platform} ${os.release()}`, items, ...(bundle ? { bundle } : {}) }),
    signal: AbortSignal.timeout(120_000),
  }).catch((err: Error) => {
    throw new Error(`Couldn't reach Benhäus (${err.name === 'TimeoutError' ? 'it took too long' : 'is Ben\'s PC on, and Tailscale connected?'})`);
  });
  const body = (await res.json().catch(() => ({}))) as { received?: string[]; error?: string };
  if (res.status === 401) throw new Error('Benhäus doesn\'t know this key. Ask Ben for a fresh one.');
  if (!res.ok) throw new Error(body.error || `Benhäus answered ${res.status}`);
  const received = new Set(body.received ?? []);
  for (const id of received) {
    const zip = box.bundles[id];
    if (zip) {
      await fs.promises.rm(zip, { force: true }).catch(() => {});
      delete box.bundles[id];
    }
  }
  box.items = box.items.filter((i) => !received.has(i.id));
  if (!items.some((i) => received.has(i.id))) throw new Error('Benhäus didn\'t take them');
}
