import type { ProblemReportsStatus } from '../lib/problemReports';
import { showToast, getErrorMessage, plural } from './shared';

// Settings → Help: Report a problem, and sending problems to Ben's Benhäus
// (main's src/lib/problemReports.ts): its address and key, what's waiting,
// and Send now.

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

function renderStatus(s: ProblemReportsStatus): void {
  const line = $('settings-problems-status');
  const report = $<HTMLButtonElement>('settings-report-problem');
  const send = $<HTMLButtonElement>('settings-problems-send');
  if (report) report.disabled = !s.configured;
  if (send) {
    send.disabled = !s.configured || s.sending || s.waiting === 0;
    send.textContent = s.sending ? 'Sending…' : 'Send now';
  }
  if (!line) return;
  const when = s.lastSentAt ? new Date(s.lastSentAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
  line.textContent = !s.configured
    ? 'Off: add Ben\'s address and your key below.'
    : [
      s.waiting ? `${plural(s.waiting, 'problem')} waiting to go.` : 'Nothing waiting.',
      s.lastError ? `Last try: ${s.lastError}` : when ? `Last sent ${when}.` : '',
    ].filter(Boolean).join(' ');
}

async function refresh(): Promise<void> {
  try {
    renderStatus(await window.candybar.problemReportsStatus());
  } catch (err) {
    console.error('[ProblemReports] status failed:', err);
  }
}

function savedPages(): Record<string, string | null> {
  const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
  return { upgrade: read('candybar:upgrade-state:v1'), findAndBuy: read('candybar:sources-state:v1') };
}

function openDialog(): void {
  const modal = $('report-problem-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  $<HTMLTextAreaElement>('report-problem-text')?.focus();
}

function closeDialog(): void {
  const modal = $('report-problem-modal');
  if (modal) modal.style.display = 'none';
}

async function send(): Promise<void> {
  const text = $<HTMLTextAreaElement>('report-problem-text');
  const btn = $<HTMLButtonElement>('report-problem-send');
  if (!text || !btn) return;
  if (!text.value.trim()) {
    text.focus();
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
    const s = await window.candybar.reportProblem(text.value, savedPages());
    renderStatus(s);
    text.value = '';
    closeDialog();
    if (s.reports === 0) showToast('success', 'Sent to Ben', 'Thanks: he\'ll take a look.');
    else showToast('info', 'Saved for Ben', `It goes as soon as his computer can be reached${s.lastError ? ` (${s.lastError.replace(/\.$/, '')})` : ''}.`, 10000);
  } catch (err) {
    showToast('error', 'Couldn\'t save the report', getErrorMessage(err));
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send to Ben';
  }
}

/** A setting saved as it's typed, a moment after the typing stops. */
function saveOnInput(id: string, key: 'reportsUrl' | 'reportsKey'): void {
  const input = $<HTMLInputElement>(id);
  if (!input) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  input.addEventListener('input', () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        await window.candybar.updateConfig({ [key]: input.value.trim() });
        void refresh();
      } catch (err) {
        showToast('error', 'Couldn\'t save that', getErrorMessage(err));
      }
    }, 600);
  });
}

export function initProblemReports(): void {
  void window.candybar.getConfig().then((config) => {
    const url = $<HTMLInputElement>('setting-reports-url');
    const key = $<HTMLInputElement>('setting-reports-key');
    if (url) url.value = config.reportsUrl ?? '';
    if (key) key.value = config.reportsKey ?? '';
  }).catch(() => {});
  saveOnInput('setting-reports-url', 'reportsUrl');
  saveOnInput('setting-reports-key', 'reportsKey');

  $('settings-report-problem')?.addEventListener('click', openDialog);
  $('report-problem-close')?.addEventListener('click', closeDialog);
  $('report-problem-cancel')?.addEventListener('click', closeDialog);
  $('report-problem-send')?.addEventListener('click', () => void send());
  $<HTMLTextAreaElement>('report-problem-text')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void send();
    } else if (e.key === 'Escape') {
      closeDialog();
    }
  });
  $('settings-problems-send')?.addEventListener('click', async () => {
    try {
      const s = await window.candybar.problemReportsSendNow();
      renderStatus(s);
      if (s.lastError) showToast('error', 'Not sent', s.lastError);
      else showToast('success', 'Sent to Ben', 'Everything waiting went to his computer.');
    } catch (err) {
      showToast('error', 'Not sent', getErrorMessage(err));
    }
  });
  window.candybar.onProblemReportsChanged(renderStatus);
  void refresh();
}
