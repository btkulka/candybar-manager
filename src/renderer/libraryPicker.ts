// ============================================================
// "I have it": pick the library track a playlist track already is.
//
// Find & buy offers a track for sale when the name matching can't find it in
// the library: a different spelling, a missing "feat.", a badly tagged file.
// This dialog searches the collection the check reads (Rekordbox plus the
// app's own scan) and links the playlist track to the track picked. The link
// lives in candybar.db, so every later check counts the track as owned.
//
// Keyboard: type to search, ↑/↓ to choose, Enter to link, Escape to close.
// ============================================================

import type { LibraryLink, LibraryPickTrack } from '../types';
import { escapeHtml, getErrorMessage, plural, trapDialogFocus, captureFocusReturn } from './shared';
import { SPINNER_SVG } from './claudeReview';

export type LibraryPickerTarget = {
  artist: string;
  title: string;
  /** The library file the check thought it might be: chosen to start with. */
  suggestedPath?: string;
};

export type LibraryPickerResult = { track: LibraryPickTrack; link: LibraryLink };

const SEARCH_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
const CLOSE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const RESULT_LIMIT = 100;
const TYPE_DELAY_MS = 120;

let pickerSeq = 0;

const fileNameOf = (p: string) => p.split(/[\\/]/).pop() || p;
const samePath = (a: string, b: string) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();

/** Open the picker. Resolves with the link once one is made, or null. */
export function openLibraryPicker(target: LibraryPickerTarget): Promise<LibraryPickerResult | null> {
  const id = `lib-pick-${++pickerSeq}`;
  const returnFocus = captureFocusReturn();
  const name = target.title && target.artist
    ? `<b>${escapeHtml(target.title)}</b> by <b>${escapeHtml(target.artist)}</b>`
    : `<b>${escapeHtml(target.title || target.artist)}</b>`;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal lib-pick" role="dialog" aria-modal="true" aria-labelledby="${id}-title" aria-describedby="${id}-desc">
      <div class="modal-header">
        <div>
          <h3 id="${id}-title">Find it in your library</h3>
          <p class="modal-subtitle" id="${id}-desc">Which of your tracks is ${name}? Track Lab will remember, so it counts as yours in this playlist and every other one.</p>
        </div>
        <button type="button" class="btn-icon modal-close" data-pick="close" aria-label="Close" data-tooltip="Close without linking anything">${CLOSE_SVG}</button>
      </div>
      <div class="lib-pick-tools">
        <label class="lib-pick-search">
          ${SEARCH_SVG}
          <input type="search" id="${id}-q" placeholder="Search by artist, title, album or file name" autocomplete="off" spellcheck="false"
                 role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="${id}-list" aria-label="Search your library" />
        </label>
        <label class="checkbox-label lib-pick-rb" hidden>
          <input type="checkbox" id="${id}-rb" />
          <span>Only tracks in Rekordbox</span>
        </label>
      </div>
      <div class="modal-body lib-pick-body">
        <p class="lib-pick-head" id="${id}-head" aria-live="polite"></p>
        <div class="lib-pick-list" id="${id}-list" role="listbox" aria-labelledby="${id}-head"></div>
        <div class="lib-pick-state" hidden></div>
      </div>
      <div class="modal-actions">
        <p class="lib-pick-error" role="alert" hidden></p>
        <button type="button" class="btn-ghost" data-pick="cancel">Cancel</button>
        <button type="button" class="btn-primary" data-pick="link" disabled>Link to this track</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const dialog = overlay.querySelector<HTMLElement>('.lib-pick')!;
  const input = overlay.querySelector<HTMLInputElement>(`#${id}-q`)!;
  const rbLabel = overlay.querySelector<HTMLElement>('.lib-pick-rb')!;
  const rbBox = overlay.querySelector<HTMLInputElement>(`#${id}-rb`)!;
  const head = overlay.querySelector<HTMLElement>(`#${id}-head`)!;
  const list = overlay.querySelector<HTMLElement>(`#${id}-list`)!;
  const state = overlay.querySelector<HTMLElement>('.lib-pick-state')!;
  const errorEl = overlay.querySelector<HTMLElement>('.lib-pick-error')!;
  const linkBtn = overlay.querySelector<HTMLButtonElement>('[data-pick="link"]')!;

  /** The closest tracks to the playlist track (asked for once, on open). */
  let suggestions: LibraryPickTrack[] = [];
  let librarySize = 0;
  /** What the list shows right now. */
  let shown: LibraryPickTrack[] = [];
  let selected: LibraryPickTrack | null = null;
  let requestSeq = 0;
  let typeTimer: ReturnType<typeof setTimeout> | null = null;
  let linking = false;

  const showState = (html: string) => {
    list.innerHTML = '';
    shown = [];
    state.innerHTML = html;
    state.hidden = false;
  };

  const setSelected = (track: LibraryPickTrack | null, opts: { scroll?: boolean } = {}) => {
    selected = track;
    linkBtn.disabled = !track || linking;
    input.removeAttribute('aria-activedescendant');
    list.querySelectorAll<HTMLElement>('[role="option"]').forEach((el) => {
      const on = !!track && shown[Number(el.dataset.i)] === track;
      el.setAttribute('aria-selected', String(on));
      if (on) {
        input.setAttribute('aria-activedescendant', el.id);
        if (opts.scroll) el.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const rowHtml = (t: LibraryPickTrack, i: number) => {
    const sub = [t.artist, t.album].filter(Boolean).map(escapeHtml).join(' · ');
    const pct = t.confidence !== undefined ? `<span class="lib-pick-pct">${Math.round(t.confidence * 100)}% alike</span>` : '';
    const where = t.inRekordbox ? '' : '<span class="status-pill status-pill--warn" data-tooltip="The file is on your drive, but it was never imported into Rekordbox.">Not in Rekordbox</span>';
    return `
      <div class="lib-pick-row" role="option" id="${id}-opt-${i}" data-i="${i}" aria-selected="false">
        <span class="lib-pick-radio" aria-hidden="true"></span>
        <span class="buy-trk">
          <span class="buy-t">${escapeHtml(t.title || fileNameOf(t.filePath))}</span>
          ${sub ? `<span class="buy-a">${sub}</span>` : ''}
          <span class="lib-pick-file" data-tooltip="${escapeHtml(t.filePath)}">${escapeHtml(fileNameOf(t.filePath))}</span>
        </span>
        <span class="lib-pick-meta">
          ${t.format ? `<span class="lib-pick-format">${escapeHtml(t.format)}</span>` : ''}
          ${pct}${where}
        </span>
      </div>`;
  };

  const renderList = (tracks: LibraryPickTrack[]) => {
    state.hidden = true;
    state.innerHTML = '';
    shown = tracks;
    list.innerHTML = tracks.map(rowHtml).join('');
    const keep = selected && tracks.find(t => samePath(t.filePath, selected!.filePath));
    setSelected(keep || null);
  };

  /** No query: the closest tracks, or a nudge to search. */
  const renderSuggestions = () => {
    const visible = rbBox.checked ? suggestions.filter(t => t.inRekordbox) : suggestions;
    if (visible.length === 0) {
      head.textContent = '';
      showState(`<div class="empty-state lib-pick-empty"><span class="empty-state-icon">${SEARCH_SVG}</span><h4>Search your library</h4><p>Nothing in your ${plural(librarySize, 'track')} is close to this one by name. Try the artist, a word from the title, or the file name.</p></div>`);
      return;
    }
    head.textContent = `Closest to this track in your library. Not here? Search for it.`;
    renderList(visible);
  };

  const search = async (opts: { first?: boolean } = {}) => {
    const query = input.value.trim();
    if (!query && !opts.first) { renderSuggestions(); return; }
    const seq = ++requestSeq;
    if (opts.first) {
      head.textContent = '';
      showState(`<div class="lib-pick-loading">${SPINNER_SVG}<span>Reading your library…</span></div>`);
    }
    let res;
    try {
      res = await window.candybar.libraryLinksSearch({
        query,
        rekordboxOnly: rbBox.checked,
        limit: RESULT_LIMIT,
        ...(opts.first ? { near: { artist: target.artist, title: target.title } } : {}),
      });
    } catch (err) {
      res = { success: false, error: getErrorMessage(err), results: [], total: 0, librarySize: 0, rekordboxCount: 0 };
    }
    if (seq !== requestSeq || !overlay.isConnected) return; // a newer search, or closed
    if (!res.success) {
      head.textContent = '';
      showState(`<div class="callout callout--danger lib-pick-failed"><div class="callout-body"><strong>Track Lab couldn't read your library</strong><p>${escapeHtml(res.error || 'No reason given.')}</p></div></div>`);
      return;
    }
    if (opts.first) {
      librarySize = res.librarySize;
      suggestions = res.suggestions ?? [];
      // The filter only means something when some tracks are in Rekordbox and some aren't.
      rbLabel.hidden = !(res.rekordboxCount > 0 && res.rekordboxCount < res.librarySize);
      input.placeholder = `Search your ${plural(res.librarySize, 'track')} by artist, title, album or file name`;
      if (!query) {
        renderSuggestions();
        const guess = target.suggestedPath ? shown.find(t => samePath(t.filePath, target.suggestedPath!)) : undefined;
        if (guess) setSelected(guess, { scroll: true });
        return;
      }
    }
    if (res.total === 0) {
      head.textContent = '';
      showState(`<div class="empty-state lib-pick-empty"><span class="empty-state-icon">${SEARCH_SVG}</span><h4>Nothing matches "${escapeHtml(query)}"</h4><p>${rbBox.checked ? 'Untick "Only tracks in Rekordbox", or try' : 'Try'} fewer words, or part of the file name.</p></div>`);
      return;
    }
    head.textContent = res.total > res.results.length
      ? `The first ${res.results.length.toLocaleString()} of ${res.total.toLocaleString()} matches. Add a word to narrow it down.`
      : `${plural(res.total, 'track')} ${res.total === 1 ? 'matches' : 'match'}.`;
    renderList(res.results);
  };

  return new Promise<LibraryPickerResult | null>((resolve) => {
    let done = false;
    const finish = (result: LibraryPickerResult | null) => {
      if (done) return;
      done = true;
      if (typeTimer) clearTimeout(typeTimer);
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      returnFocus();
      resolve(result);
    };

    const link = async (track: LibraryPickTrack | null = selected) => {
      if (!track || linking) return;
      linking = true;
      linkBtn.disabled = true;
      linkBtn.classList.add('is-loading');
      errorEl.hidden = true;
      try {
        const res = await window.candybar.libraryLinksLink({ artist: target.artist, title: target.title, filePath: track.filePath });
        if (!res.success || !res.link) throw new Error(res.error || 'No reason given.');
        finish({ track: res.track ?? track, link: res.link });
      } catch (err) {
        errorEl.textContent = `Couldn't link it: ${getErrorMessage(err)}`;
        errorEl.hidden = false;
      } finally {
        linking = false;
        linkBtn.classList.remove('is-loading');
        linkBtn.disabled = !selected;
      }
    };

    const move = (step: number) => {
      if (shown.length === 0) return;
      const at = selected ? shown.indexOf(selected) : -1;
      const next = at < 0 ? (step > 0 ? 0 : shown.length - 1) : Math.min(shown.length - 1, Math.max(0, at + step));
      setSelected(shown[next], { scroll: true });
    };

    // Capture phase, and only while on top (the last dialog overlay opened),
    // so Escape closes this and not whatever is underneath or stacked on it.
    function onKey(e: KeyboardEvent) {
      const overlays = document.querySelectorAll('.modal-overlay');
      if (overlays[overlays.length - 1] !== overlay) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(null);
      } else if (e.key === 'Tab') {
        trapDialogFocus(dialog, e);
      } else if (document.activeElement === input && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        move(e.key === 'ArrowDown' ? 1 : -1);
      } else if (document.activeElement === input && e.key === 'Enter') {
        e.preventDefault();
        void link();
      }
    }
    document.addEventListener('keydown', onKey, true);

    input.addEventListener('input', () => {
      if (typeTimer) clearTimeout(typeTimer);
      typeTimer = setTimeout(() => void search(), TYPE_DELAY_MS);
    });
    rbBox.addEventListener('change', () => void search());
    list.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
      if (row) setSelected(shown[Number(row.dataset.i)] ?? null);
    });
    list.addEventListener('dblclick', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
      const track = row ? shown[Number(row.dataset.i)] : undefined;
      if (track) { setSelected(track); void link(track); }
    });
    linkBtn.addEventListener('click', () => void link());
    overlay.querySelector('[data-pick="cancel"]')!.addEventListener('click', () => finish(null));
    overlay.querySelector('[data-pick="close"]')!.addEventListener('click', () => finish(null));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });

    input.focus();
    void search({ first: true });
  });
}
