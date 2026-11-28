import { _electron as electron, ElectronApplication, Page } from 'playwright';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  consoleErrors: string[];
  pageErrors: string[];
  close: () => Promise<void>;
}

export async function launchApp(): Promise<LaunchedApp> {
  // Strip ELECTRON_RUN_AS_NODE from the environment — if set (even to '1'),
  // it forces Electron into node-only mode and prevents main-process init.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k === 'ELECTRON_RUN_AS_NODE') continue;
    if (typeof v === 'string') env[k] = v;
  }
  env.NODE_ENV = 'test';
  env.ELECTRON_DISABLE_SANDBOX = '1';

  const app = await electron.launch({
    args: ['.'],
    cwd: ROOT,
    env,
    timeout: 30000,
  });

  const page = await app.firstWindow({ timeout: 15000 });

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(`${err.name}: ${err.message}`));

  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(500);

  // A machine with no config yet gets the first-run tour, which makes the rest
  // of the app inert until it's dismissed.
  const skipTour = page.locator('.tour-skip');
  if (await skipTour.isVisible()) await skipTour.click();

  return {
    app,
    page,
    consoleErrors,
    pageErrors,
    close: async () => {
      try { await app.close(); } catch { /* ignore */ }
    },
  };
}

// The side nav has four links. Get music's pages are tabs at the top of each
// of them, and Restore and Splice open from cards on Tools: `via` is the side
// nav link to click first, `nav` the tab or card button that is then on screen.
const GET_MUSIC = '.nav-link[data-page-group="get-music"]';
const TOOLS = '.nav-link[data-page="tools"]';
const tab = (key: string) => `.page.active .subnav-link[data-page="${key}"]`;

export const NAV_PAGES: readonly { key: string; pageId: string; nav: string; via?: string }[] = [
  { key: 'library',         pageId: 'page-library',         nav: '.nav-link[data-page="library"]' },
  { key: 'source',          pageId: 'page-source',          nav: tab('source'), via: GET_MUSIC },
  { key: 'upgrade',         pageId: 'page-upgrade',         nav: tab('upgrade'), via: GET_MUSIC },
  { key: 'soundcloud',      pageId: 'page-soundcloud',      nav: tab('soundcloud'), via: GET_MUSIC },
  { key: 'organize',        pageId: 'page-organize',        nav: tab('organize'), via: GET_MUSIC },
  { key: 'check',           pageId: 'page-check',           nav: '[data-page="check"]' },
  { key: 'usb-health',      pageId: 'page-usb-health',      nav: '.nav-link[data-page="usb-health"]' },
  { key: 'tools',           pageId: 'page-tools',           nav: TOOLS },
  { key: 'restore',         pageId: 'page-restore',         nav: '#page-tools [data-page="restore"]', via: TOOLS },
  { key: 'splice-recovery', pageId: 'page-splice-recovery', nav: '#page-tools [data-page="splice-recovery"]', via: TOOLS },
];

/** Open a page the way a person would: its side nav link, then its tab or card. */
export async function openNavPage(page: Page, entry: { nav: string; via?: string }, timeout = 5000): Promise<void> {
  if (entry.via) await page.locator(entry.via).first().click({ timeout });
  await page.locator(entry.nav).first().click({ timeout });
}
