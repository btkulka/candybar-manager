// ============================================================
// New downloads waiting to be filed.
//
// The main process counts the tracks in the new-downloads folder without
// moving anything (intake:count). That one number shows wherever filing is
// the next thing to do: the count on Get music's "Sort new music" tab, the
// strip at the top of the Library, the line on Sort new music's own start
// card, and (through onIntakeChange) the File stage of the Playlists rail.
//
// It is read again when one of those pages comes on screen, and whenever
// something that fills or empties the folder says so (refreshIntake()).
// ============================================================

import type { IntakeCount } from '../types';
import { plural } from './shared';

let last: IntakeCount | null = null;
let reading: Promise<void> | null = null;
let again = false;
const listeners = new Set<() => void>();

/** Tracks waiting to be filed; 0 when the folder can't be read (drive unplugged). */
export function intakeWaiting(): number {
  return last?.success ? last.count : 0;
}

/** Called after every read, whether or not the number changed. */
export function onIntakeChange(listener: () => void): void {
  listeners.add(listener);
}

const fileNameOf = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

/** "3 of them were set aside as not full quality." */
function lossyNote(info: IntakeCount): string {
  if (info.lossy <= 0) return '';
  return info.lossy === info.count
    ? ` ${info.count === 1 ? 'It was' : 'They were'} set aside as not full quality.`
    : ` ${info.lossy.toLocaleString()} of them ${info.lossy === 1 ? 'was' : 'were'} set aside as not full quality.`;
}

function render(): void {
  const n = intakeWaiting();
  const info = last?.success ? last : null;

  // The count on every copy of the Sort new music tab.
  document.querySelectorAll<HTMLElement>('.subnav-link[data-page="organize"]').forEach((tab) => {
    let badge = tab.querySelector<HTMLElement>('.subnav-count');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'subnav-count';
      tab.appendChild(badge);
    }
    badge.hidden = n === 0;
    badge.textContent = n.toLocaleString();
    badge.setAttribute('aria-label', `${plural(n, 'track')} waiting`);
  });

  // The Library's strip.
  const strip = document.getElementById('lib-intake');
  if (strip) {
    strip.hidden = n === 0;
    if (info && n > 0) {
      const title = document.getElementById('lib-intake-title');
      const text = document.getElementById('lib-intake-text');
      if (title) title.textContent = `${plural(n, 'new download')} ${n === 1 ? 'is' : 'are'} waiting to be filed`;
      if (text) text.textContent = `In ${fileNameOf(info.folder)}. Sort new music checks ${n === 1 ? 'it' : 'them'} and moves ${n === 1 ? 'it' : 'each one'} into its artist's folder.${lossyNote(info)}`;
    }
  }

  // Sort new music's start card, while it's looking at the same folder.
  const line = document.getElementById('organize-waiting');
  if (line) {
    const onScreen = (document.getElementById('organize-source') as HTMLInputElement | null)?.value ?? '';
    const same = !!info && (!onScreen || onScreen === info.folder);
    line.hidden = !same || n === 0;
    if (info && same && n > 0) line.textContent = `${plural(n, 'track')} waiting here.${lossyNote(info)}`;
  }

  listeners.forEach((listener) => listener());
}

/** Count the folder again and redraw. Calls made while one is running fold into one more read. */
export function refreshIntake(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    try {
      last = await window.candybar.intakeCount();
    } catch {
      last = null;
    }
    render();
  })().finally(() => {
    reading = null;
    if (again) {
      again = false;
      void refreshIntake();
    }
  });
  return reading;
}

export function initIntake(): void {
  // The pages that show the count read it fresh when they come on screen.
  for (const id of ['page-library', 'page-source', 'page-organize']) {
    const page = document.getElementById(id);
    if (!page) continue;
    let shown = page.classList.contains('active');
    new MutationObserver(() => {
      const now = page.classList.contains('active');
      if (now && !shown) void refreshIntake();
      shown = now;
    }).observe(page, { attributes: true, attributeFilter: ['class'] });
  }
  // Sort new music can look at another folder: its line follows the field.
  document.getElementById('organize-source')?.addEventListener('input', render);
  void refreshIntake();
}
