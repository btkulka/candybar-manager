// The stage rail's markup: Check, Get, Download and the finish as a row of
// numbered buttons (styles.css .gm-rail-stages). Drawn by the Playlists page
// and Sort new music (getMusic.ts) and by the phone page (mobile.ts) from the
// stages lib/getMusicStages.ts works out.

import type { RailStage } from '../lib/getMusicStages';
import { escapeHtml } from './shared';

const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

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

/** The four stages as a list of buttons; each carries data-gm-stage. */
export function stagesHtml(stages: RailStage[]): string {
  return `<ol class="gm-rail-stages">${stages.map(stageHtml).join('')}</ol>`;
}
