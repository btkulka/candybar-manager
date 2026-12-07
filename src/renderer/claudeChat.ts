// Ask Claude's chat: @btkulka/claude-kit's corner button and drawer (React,
// mounted on its own root beside the app's plain-DOM screens), on the IPC the
// preload exposes as window.claude. Track Lab's look is styles/claude.css's
// --ck-* tokens. Settings and the first-run questions stay Track Lab's own
// (src/renderer/claude.ts): the drawer's gear opens them.

import { createElement as h, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ClaudeProvider, ClaudeWidget, ClaudeFab, askClaude, type ClaudeUi, type NewChatOptions, type ClaudeTransport } from '@btkulka/claude-kit/react';
import '@btkulka/claude-kit/styles.css';
import { showToast } from './shared';

declare global {
  interface Window {
    claude?: ClaudeTransport;
  }
}

export type ChatHooks = {
  /** The corner button's click before the drawer opens: false when Track Lab shows something first (the first-run questions). */
  beforeOpen: () => Promise<boolean>;
  openSettings: () => void;
  /** Sign in to Claude Code (Terminal), when the chat finds it signed out. */
  signIn: () => Promise<unknown>;
};

const GEAR = h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  h('circle', { cx: 12, cy: 12, r: 3 }),
  h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }));

function isOpen(): boolean {
  return !!document.querySelector('.ck-drawer');
}

/** Track Lab's corner button: the kit's, with the first-run questions ahead of the first chat. */
function Fab({ hooks }: { hooks: ChatHooks }) {
  const [open, setOpen] = useState(isOpen);
  useEffect(() => {
    const watch = new MutationObserver(() => setOpen(isOpen()));
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  const click = async () => {
    if (isOpen()) return askClaude(false);
    if (await hooks.beforeOpen()) askClaude();
  };
  return h(ClaudeFab, { open, onClick: () => void click(), label: 'Ask Claude about your music' });
}

export function mountClaudeChat(hooks: ChatHooks): boolean {
  const transport = window.claude;
  if (!transport) return false;
  const ui: Partial<ClaudeUi> = {
    title: 'Ask Claude',
    headline: 'Ask about your music.',
    placeholder: 'Ask about your music…',
    // Chats work in the profile's claude-scratch folder: name it for what it is.
    showPath: (p: string) => (/claude-scratch[\\/]?$/.test(p) ? 'Track Lab' : p),
    toast: (message: string) => showToast('info', message),
    openLink: (href: string) => void window.candybar.openExternal(href),
    signIn: hooks.signIn,
    headerActions: () => h('button', {
      type: 'button', className: 'ck-iconbtn', 'aria-label': 'Claude settings',
      title: 'Connection, model and what Claude knows about you', onClick: hooks.openSettings,
    }, GEAR),
  };
  const box = document.createElement('div');
  box.id = 'claude-kit-root';
  document.body.appendChild(box);
  createRoot(box).render(
    h(ClaudeProvider, {
      transport, ui,
      children: [h(ClaudeWidget, { key: 'drawer', fab: false, hotkey: 'meta+shift+k' }), h(Fab, { key: 'fab', hooks })],
    }));
  return true;
}

/** Open the drawer, on a new chat when given one. */
export function openClaudeChat(o?: NewChatOptions): void {
  askClaude(o);
}

export function closeClaudeChat(): void {
  askClaude(false);
}
