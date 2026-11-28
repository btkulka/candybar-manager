// ============================================================
// Get music → Playlists: one page, two lists, one rail.
//
// The page holds two lists, each run by its own module: Find & buy
// (source.ts: a Spotify playlist, a SoundCloud set or a spreadsheet) and
// Upgrade quality (upgrade.ts: a Rekordbox playlist). Both start from the same
// "Add a playlist" card, and one is on screen at a time under the same rail of
// four stages: Check, Get, Download, then File into the library or Replace in
// Rekordbox. Each module registers a host here and calls refreshGetMusic()
// when its list changes; this module decides which list shows and draws the
// rail. It knows nothing else about either list.
//
// Find & buy's last stage, File into your library, is Get music's Sort new
// music page. While that list is open the page carries the same rail, so
// filing reads as the list's fourth stage and the first three are a click away.
// ============================================================

import { escapeHtml, navigateTo } from './shared';

export type Flow = 'buy' | 'upgrade';
export type Stage = 'check' | 'get' | 'download' | 'finish';
/** locked: can't be opened yet. todo: can be, but isn't where the list is. */
export type StageState = 'done' | 'current' | 'todo' | 'locked';

export interface RailStage {
  stage: Stage;
  label: string;
  state: StageState;
  /** One short line under the label: "12 ticked", "3 in your carts". */
  note: string;
}

export interface FlowHost {
  /** A list is on screen, or being checked. */
  hasList(): boolean;
  /** The list's name, as the rail's heading: "Warm-up set · 42 tracks". */
  title(): string;
  /** Its four stages, in order. */
  stages(): RailStage[];
  /** Bring a stage's part of the page into view. */
  goTo(stage: Stage): void;
  /** Open the "Add a playlist" card (Find & buy owns it). */
  openPicker?(): void;
}

const FLOW_KEY = 'candybar:get-music-flow';
const FLOW_NAME: Record<Flow, string> = { buy: 'Find & buy', upgrade: 'Upgrade quality' };
const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

const hosts: Partial<Record<Flow, FlowHost>> = {};
let active: Flow = readStored();
let drawn = '';
let drawnOnFilePage = '';
let wired = false;

function readStored(): Flow {
  try { return localStorage.getItem(FLOW_KEY) === 'upgrade' ? 'upgrade' : 'buy'; } catch { return 'buy'; }
}

const other = (flow: Flow): Flow => (flow === 'buy' ? 'upgrade' : 'buy');

/** A list that can be shown: it exists, and Upgrade quality's only while the
 *  profile uses Rekordbox (settings.ts puts no-rekordbox on the body). */
function hasList(flow: Flow): boolean {
  if (flow === 'upgrade' && document.body.classList.contains('no-rekordbox')) return false;
  return !!hosts[flow]?.hasList();
}

/** The list on screen. Upgrade quality only while it has a list: without
 *  one, the page is Find & buy's, which owns the picker. */
export function shownFlow(): Flow {
  return active === 'upgrade' && hasList('upgrade') ? 'upgrade' : 'buy';
}

export function registerFlow(flow: Flow, host: FlowHost): void {
  hosts[flow] = host;
  refreshGetMusic();
}

/** Put a list on screen (it stays there across restarts). */
export function showFlow(flow: Flow): void {
  if (active !== flow) {
    active = flow;
    try { localStorage.setItem(FLOW_KEY, flow); } catch { /* storage unavailable: non-fatal */ }
  }
  refreshGetMusic();
}

/** Open the "Add a playlist" card, optionally with focus on one of its fields. */
export function openPicker(focusId?: string): void {
  showFlow('buy');
  hosts.buy?.openPicker?.();
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
}

/** Show a list if it has one, otherwise the picker to start it from. */
export function showFlowOrPicker(flow: Flow, focusId?: string): void {
  if (hasList(flow)) showFlow(flow);
  else openPicker(focusId);
}

function stageHtml(s: RailStage, i: number): string {
  const locked = s.state === 'locked';
  return `
    <li class="gm-stage-item">
      <button type="button" class="gm-stage is-${s.state}" data-gm-stage="${s.stage}"${locked ? ' disabled' : ''}${s.state === 'current' ? ' aria-current="step"' : ''}>
        <span class="gm-stage-num" aria-hidden="true">${s.state === 'done' ? CHECK_SVG : i + 1}</span>
        <span class="gm-stage-text"><strong>${escapeHtml(s.label)}</strong><span>${escapeHtml(s.note)}</span></span>
      </button>
    </li>`;
}

function railHtml(flow: Flow): string {
  const host = hosts[flow];
  const otherHost = hosts[other(flow)];
  const otherOpen = otherHost && hasList(other(flow))
    ? `<button type="button" class="btn-ghost btn-sm gm-rail-other" data-gm-open="${other(flow)}" data-tooltip="${escapeHtml(`Your ${FLOW_NAME[other(flow)]} list is still here. Open it in place of this one.`)}">Also open: ${escapeHtml(otherHost.title())}</button>`
    : '';
  if (!host || !hasList(flow)) {
    // No list on screen: only the way back to the other one, when there is one.
    return otherOpen ? `<div class="gm-rail-head gm-rail-head--alone">${otherOpen}</div>` : '';
  }
  return `
    <div class="gm-rail-head">
      <span class="gm-rail-title"><span class="gm-rail-flow">${FLOW_NAME[flow]}</span>${escapeHtml(host.title())}</span>
      ${otherOpen}
    </div>
    <ol class="gm-rail-stages">${host.stages().map(stageHtml).join('')}</ol>`;
}

/** Find & buy's rail as Sort new music shows it: filing is where you are. */
function filePageRailHtml(): string {
  const host = hosts.buy;
  if (!host || !hasList('buy')) return '';
  const stages = host.stages().map((s): RailStage => (
    s.stage === 'finish' ? { ...s, state: 'current' } : s.state === 'current' ? { ...s, state: 'todo' } : s
  ));
  return `
    <div class="gm-rail-head">
      <span class="gm-rail-title"><span class="gm-rail-flow">${FLOW_NAME.buy}</span>${escapeHtml(host.title())}</span>
    </div>
    <ol class="gm-rail-stages">${stages.map(stageHtml).join('')}</ol>`;
}

function refreshFilePageRail(): void {
  const rail = document.getElementById('organize-rail');
  if (!rail) return;
  const html = filePageRailHtml();
  if (html === drawnOnFilePage) return;
  drawnOnFilePage = html;
  rail.innerHTML = html;
  rail.hidden = !html;
}

/** Show the right list and redraw the rail. Cheap to call after any change. */
export function refreshGetMusic(): void {
  const page = document.getElementById('page-source');
  const rail = document.getElementById('get-music-rail');
  if (!page || !rail) return;
  const flow = shownFlow();
  page.dataset.flow = flow;

  if (!wired) {
    wired = true;
    rail.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const open = target.closest<HTMLElement>('[data-gm-open]')?.dataset.gmOpen as Flow | undefined;
      if (open) { showFlow(open); return; }
      const stage = target.closest<HTMLButtonElement>('[data-gm-stage]')?.dataset.gmStage as Stage | undefined;
      if (stage) hosts[shownFlow()]?.goTo(stage);
    });
    // On Sort new music, an earlier stage goes back to the list and opens it there.
    document.getElementById('organize-rail')?.addEventListener('click', (e) => {
      const stage = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-gm-stage]')?.dataset.gmStage as Stage | undefined;
      if (!stage || stage === 'finish') return;
      void navigateTo('source');
      showFlow('buy');
      hosts.buy?.goTo(stage);
    });
  }
  refreshFilePageRail();

  const html = railHtml(flow);
  if (html === drawn) return;
  // Keep the keyboard where it was: the rail is redrawn under a focused stage.
  const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('#get-music-rail [data-gm-stage]')?.dataset.gmStage;
  drawn = html;
  rail.innerHTML = html;
  rail.hidden = !html;
  if (focused) rail.querySelector<HTMLElement>(`[data-gm-stage="${focused}"]:not([disabled])`)?.focus({ preventScroll: true });
}
