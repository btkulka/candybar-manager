// ============================================================
// The carts: what Track Lab put in the Qobuz and Beatport carts for one list,
// checked against the stores' real carts, with the ways to check out (open
// the cart, or "Fill in checkout for me") and to download what was bought.
//
// Find & buy shows one in its carts drawer and Upgrade quality one in its
// "Buy them" step: each makes its own with createCartStage(), so a list's
// carts, its checkout watch and its downloads stay its own.
// ============================================================

import { cartUrl } from '../lib/storeUrls';
import { isStoreCheckoutStep, isPurchaseConfirmation } from '../lib/mainGuards';
import type { StoreMatch } from '../types';
import { escapeHtml, formatPriceTotal, getErrorMessage, plural, showToast } from './shared';
import { confirmAction } from './confirmDialog';
import { type Store, STORE_LABEL, mergeAdded, parsePriceDollars, reconcileWithCart, type CartReconcile } from './storeCart';
import { refreshIntake } from './intake';

type DownloadResult = Awaited<ReturnType<typeof window.candybar.storeDownloadPurchases>>;

/** What a list saves of its carts between launches. */
export type CartSnapshot = {
  added: Record<Store, StoreMatch[]>;
  /** A store whose post-checkout download already ran for this checkout. */
  downloadFired: Record<Store, boolean>;
  /** When this list last opened a store's cart (see armCheckoutWatch). */
  checkoutArmedAt: Record<Store, number | null>;
};

export interface CartStageHost {
  /** Where the stage is drawn. */
  root: HTMLElement;
  /** How the download step ends its sentence: "ready to sort". */
  readyFor: string;
  /** 'lists': what was added changed, so save it and redraw around it.
   *  'carts': the stores' carts were read again, so only redraw. */
  onChange(what: 'lists' | 'carts'): void;
  /** The store panel is about to open over the page (a drawer's dimmer would
   *  sit above it, and the first click would only close the drawer). */
  beforePanel?(): void;
  /** A download finished. Return 'keep' to leave the downloaded tracks in the
   *  list (they're dropped from it otherwise: bought and fetched). */
  onDownloaded?(res: DownloadResult, requested: StoreMatch[]): 'keep' | void;
}

export interface CartStage {
  /** Everything this list has put in a cart (one store's, or both). */
  added(store?: Store): StoreMatch[];
  /** Merge in what an "Add to carts" just added. */
  noteAdded(batch: Record<Store, StoreMatch[]>): void;
  /** One store's added tracks, split by its real cart once that's been read. */
  view(store: Store): CartReconcile;
  /** Read the stores' real carts and redraw; skipped when read within `maxAgeMs`. */
  refresh(maxAgeMs?: number): Promise<void>;
  render(): void;
  /** Forget the lists (a new playlist, or the list put away). The stores' carts aren't touched. */
  clear(): void;
  snapshot(): CartSnapshot;
  restore(s: Partial<CartSnapshot> | null | undefined): void;
}

const STORES: readonly Store[] = ['qobuz', 'beatport'];
/** How long after opening the cart a purchase still counts as this list's. */
const CHECKOUT_WATCH_MS = 3 * 60 * 60 * 1000;
const NOTE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

/** Summed price, in the currency the store's own prices are written in. */
export function cartTotal(tracks: StoreMatch[]): string {
  return formatPriceTotal(tracks.reduce((s, t) => s + parsePriceDollars(t.price), 0), tracks.map(t => t.price));
}

function renderCartLines(container: HTMLElement, tracks: StoreMatch[]) {
  container.innerHTML = '';
  for (const t of tracks) {
    const line = document.createElement('div');
    line.className = 'buy-cart-line';
    const art = t.image
      ? `<img class="buy-cart-line-art" src="${escapeHtml(t.image)}" alt="" loading="lazy" />`
      : `<div class="buy-cart-line-art buy-art--placeholder">${NOTE_SVG}</div>`;
    line.innerHTML = `
      ${art}
      <div class="buy-cart-line-text">
        <span class="buy-cart-line-title">${escapeHtml(t.title)}</span>
        <span class="buy-cart-line-artist">${escapeHtml(t.artist)}</span>
      </div>
      <span class="buy-cart-line-price">${t.price ? escapeHtml(t.price) : '—'}</span>
    `;
    const img = line.querySelector<HTMLImageElement>('img.buy-cart-line-art');
    img?.addEventListener('error', () => {
      const placeholder = document.createElement('div');
      placeholder.className = 'buy-cart-line-art buy-art--placeholder';
      placeholder.innerHTML = NOTE_SVG;
      img.replaceWith(placeholder);
    }, { once: true });
    container.appendChild(line);
  }
}

function storeBlockHtml(store: Store): string {
  const label = STORE_LABEL[store];
  return `
    <div class="buy-cart-store" data-cart-store="${store}" style="display: none;">
      <div class="buy-cart-store-head">
        <h4><span class="buy-store-dot buy-store-dot--${store}" aria-hidden="true"></span>${label}</h4>
        <span class="buy-cart-store-meta" data-cart-meta></span>
      </div>
      <div class="buy-cart-lines" data-cart-lines></div>
      <p class="buy-cart-gone" data-cart-gone hidden></p>
      <div class="buy-cart-actions">
        <button type="button" class="btn-primary" data-cart-act="checkout" data-tooltip="Track Lab opens your ${label} cart, fills in the checkout steps, then shows you the total and asks before placing the order.">Fill in checkout for me</button>
        <button type="button" class="btn-secondary" data-cart-act="open" data-tooltip="Open your ${label} cart in a panel on the right and check out yourself.">Open ${label} cart</button>
      </div>
      <p class="buy-cart-note">Track Lab asks before placing the order, and shows the total first.</p>
    </div>`;
}

/** Every store-panel navigation goes in the console, so the purchase-success
 *  URL patterns can be tightened. Once, however many stages there are. */
let panelNavLogged = false;
function logPanelNavigations() {
  if (panelNavLogged) return;
  panelNavLogged = true;
  window.candybar.onStorePanelNavigated(({ url }) => { if (url) console.log('[panel-nav]', url); });
}

export function createCartStage(host: CartStageHost): CartStage {
  logPanelNavigations();
  let added: Record<Store, StoreMatch[]> = { qobuz: [], beatport: [] };
  let downloadFired: Record<Store, boolean> = { qobuz: false, beatport: false };
  /** When this list last opened a store's cart (Open cart or Fill in
   *  checkout). The purchase watcher only acts for a store with a recent
   *  entry, so a checkout started from another list, or a later browse past an
   *  order page, never downloads this list's tracks. */
  let checkoutArmedAt: Record<Store, number | null> = { qobuz: null, beatport: null };
  /** Each store's real cart as last read. Not saved: it's read again when the
   *  stage shows. Null until read, and after an add the read hasn't seen. */
  let cartChecks: Record<Store, CartReconcile | null> = { qobuz: null, beatport: null };
  let cartChecking = false;
  let cartCheckedAt = 0;
  /** The panel reached checkout proper since this list opened the cart. A
   *  purchase confirmation only counts after one, so browsing your downloads
   *  page never fires the post-checkout download. */
  const checkoutSeen: Record<Store, boolean> = { qobuz: false, beatport: false };

  host.root.innerHTML = `
    <section class="buy-cart" data-cart style="display: none;">
      ${STORES.map(storeBlockHtml).join('')}
      <div class="buy-cart-download" data-cart-download style="display: none;">
        <div>
          <strong data-cart-download-title>Checked out already?</strong>
          <p data-cart-download-text></p>
        </div>
        <button type="button" class="btn-secondary" data-cart-act="download" data-tooltip="Download the tracks you bought from these carts into your new-music folder.">Download my purchases</button>
      </div>
    </section>`;
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => host.root.querySelector<T>(sel) as T;
  const section = $('[data-cart]');
  const block = (store: Store) => $(`[data-cart-store="${store}"]`);
  const actionBtn = (store: Store, act: 'checkout' | 'open') => block(store).querySelector<HTMLButtonElement>(`[data-cart-act="${act}"]`)!;
  const downloadBlock = $('[data-cart-download]');
  const downloadTitle = $('[data-cart-download-title]');
  const downloadText = $('[data-cart-download-text]');
  const downloadBtn = $<HTMLButtonElement>('[data-cart-act="download"]');

  const all = () => [...added.qobuz, ...added.beatport];

  function view(store: Store): CartReconcile {
    const list = added[store];
    const check = cartChecks[store];
    if (!check) return { inCart: list, gone: [], checked: false, empty: false };
    const gone = new Set(check.gone.map(m => m.trackId));
    return { inCart: list.filter(m => !gone.has(m.trackId)), gone: list.filter(m => gone.has(m.trackId)), checked: check.checked, empty: check.empty };
  }

  function renderStore(store: Store) {
    const el = block(store);
    const remembered = added[store];
    el.style.display = remembered.length > 0 ? '' : 'none';
    if (remembered.length === 0) return;
    const label = STORE_LABEL[store];
    const v = view(store);
    const meta = el.querySelector<HTMLElement>('[data-cart-meta]')!;
    const lines = el.querySelector<HTMLElement>('[data-cart-lines]')!;
    const goneEl = el.querySelector<HTMLElement>('[data-cart-gone]')!;
    const checkout = actionBtn(store, 'checkout');

    meta.innerHTML = v.inCart.length > 0
      ? `${escapeHtml(plural(v.inCart.length, 'track'))} · <strong>${escapeHtml(cartTotal(v.inCart))}</strong>`
      : v.empty ? 'Cart is empty' : '';
    lines.style.display = v.inCart.length > 0 ? '' : 'none';
    renderCartLines(lines, v.inCart);

    const note = cartChecking && !cartChecks[store]
      ? `Checking what's in your ${label} cart…`
      : v.gone.length === 0
        ? ''
        : v.inCart.length === 0
          ? `Your ${label} cart no longer has the ${plural(v.gone.length, 'track')} Track Lab added: bought, or taken out.`
          : `${plural(v.gone.length, 'other track')} Track Lab added ${v.gone.length === 1 ? 'is' : 'are'} no longer in your ${label} cart: bought, or taken out.`;
    goneEl.hidden = !note;
    goneEl.textContent = note;

    // Nothing to drive through when the store's cart is empty.
    if (!checkout.dataset.busy) checkout.disabled = v.empty;
    checkout.setAttribute('data-tooltip-disabled', `Your ${label} cart is empty`);
  }

  function render() {
    for (const store of STORES) renderStore(store);

    const q = view('qobuz');
    const b = view('beatport');
    // One primary per view: the first store with something to check out leads;
    // with nothing left in either cart, the download does.
    const qLeads = added.qobuz.length > 0 && !q.empty;
    actionBtn('qobuz', 'checkout').className = qLeads ? 'btn-primary' : 'btn-secondary';
    actionBtn('beatport', 'checkout').className = !qLeads && added.beatport.length > 0 && !b.empty ? 'btn-primary' : 'btn-secondary';

    const gone = q.gone.length + b.gone.length;
    const any = all().length > 0;
    downloadBlock.style.display = any ? '' : 'none';
    downloadTitle.textContent = gone > 0 ? `${plural(gone, 'track')} left your carts` : 'Checked out already?';
    downloadText.textContent = gone > 0
      ? `If you checked out, download them into your new-music folder, ${host.readyFor}.`
      : `Download what you bought into your new-music folder, ${host.readyFor}.`;
    downloadBtn.className = q.inCart.length + b.inCart.length === 0 && gone > 0 ? 'btn-primary' : 'btn-secondary';
    section.style.display = any ? 'flex' : 'none';
  }

  async function refresh(maxAgeMs = 0): Promise<void> {
    if (cartChecking || all().length === 0) return;
    if (maxAgeMs > 0 && Date.now() - cartCheckedAt < maxAgeMs) return;
    cartChecking = true;
    render();
    try {
      const [q, b] = await Promise.all([
        reconcileWithCart('qobuz', added.qobuz),
        reconcileWithCart('beatport', added.beatport),
      ]);
      cartChecks = { qobuz: q, beatport: b };
      cartCheckedAt = Date.now();
    } finally {
      cartChecking = false;
      render();
      host.onChange('carts');
    }
  }

  /** Drop tracks that were downloaded (by input key) from the added lists:
   *  bought and fetched, they're no longer anything to check out. */
  function pruneDownloaded(keys: Set<string>) {
    if (keys.size === 0) return;
    for (const store of STORES) added[store] = added[store].filter(m => !keys.has(m.input.key));
    render();
    host.onChange('lists');
  }

  /** This list is sending the user to `store`'s cart: a purchase confirmation
   *  seen in the panel within CHECKOUT_WATCH_MS is taken as this list's order. */
  function armCheckoutWatch(store: Store) {
    checkoutArmedAt[store] = Date.now();
    checkoutSeen[store] = false;
    downloadFired[store] = false;
    host.onChange('lists');
  }

  /** Download `list`, then hand the result to the list it belongs to. */
  async function download(list: StoreMatch[], label?: string): Promise<void> {
    const where = label ? `${label} ` : '';
    showToast('info', `Downloading your ${where}purchases`, `Getting ${plural(list.length, 'track')}…`);
    try {
      const res = await window.candybar.storeDownloadPurchases(list);
      if (!res.success) {
        showToast('error', "The downloads didn't start", res.error ?? 'Try again in a moment.');
        return;
      }
      const got = res.downloaded ?? 0;
      showToast(got === list.length ? 'success' : 'warning', got === list.length ? 'Downloads finished' : 'Some downloads are still missing',
        `${got.toLocaleString()} of ${plural(list.length, 'track')} downloaded to ${res.destDir ?? 'your new-music folder'}.`);
      // They're in the downloads folder now, waiting to be filed.
      void refreshIntake();
      if (host.onDownloaded?.(res, list) === 'keep') {
        render();
        host.onChange('lists');
      } else {
        pruneDownloaded(new Set((res.files ?? []).map(f => f.key)));
      }
    } catch (e) {
      showToast('error', "The downloads didn't start", getErrorMessage(e, 'Try again in a moment.'));
    }
  }

  /** Drive the panel through cart → checkout → payment review, stopping before
   *  the final commit. Returns the scraped total (or null) once the page shows
   *  a Place Order button. The caller confirms with the user before clicking. */
  async function driveToPlaceOrder(store: Store): Promise<{ ready: boolean; total: string | null; itemCount?: number | null; error?: string }> {
    const MAX_STEPS = 6;
    const STEP_WAIT_MS = 2200;
    const label = STORE_LABEL[store];

    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await window.candybar.storePanelCheckoutAdvance(store);
      if (!res.success || !res.result) {
        return { ready: false, total: null, error: res.error ?? `The ${label} checkout didn't move on.` };
      }
      const r = res.result;
      if (r.phase === 'place-order-ready') {
        return { ready: true, total: r.total, itemCount: r.itemCount ?? null };
      }
      if (r.phase === 'advanced') {
        await new Promise(r => setTimeout(r, STEP_WAIT_MS));
        continue;
      }
      // 'unknown' — no next-step button visible. The page may still be loading:
      // wait once more and retry, then give up.
      await new Promise(r => setTimeout(r, STEP_WAIT_MS));
      const retry = await window.candybar.storePanelCheckoutAdvance(store);
      if (!retry.success || !retry.result) {
        return { ready: false, total: null, error: retry.error ?? `The ${label} checkout didn't move on.` };
      }
      if (retry.result.phase === 'place-order-ready') {
        return { ready: true, total: retry.result.total, itemCount: retry.result.itemCount ?? null };
      }
      if (retry.result.phase === 'advanced') {
        await new Promise(r => setTimeout(r, STEP_WAIT_MS));
        continue;
      }
      return { ready: false, total: null, error: `Track Lab couldn't find the next checkout step on this page. Press ${label}'s own Checkout button in the panel, then choose Fill in checkout for me again.` };
    }
    return { ready: false, total: null, error: `The ${label} checkout didn't reach the last step after ${MAX_STEPS} tries. Finish it yourself in the panel.` };
  }

  /** "Fill in checkout for me": drives the panel from cart to the Place order
   *  page, asks with the store's total, then places it. 3-D Secure stays in the panel. */
  async function runAutoCheckout(store: Store) {
    const button = actionBtn(store, 'checkout');
    const label = STORE_LABEL[store];
    const tracks = added[store];

    if (tracks.length === 0) {
      showToast('warning', 'Nothing to check out', `Track Lab hasn't put anything in your ${label} cart yet.`);
      return;
    }

    // A drawer's dimmer sits above the panel: a bank's approval step there
    // would be under it, and the first click would only close the drawer.
    host.beforePanel?.();
    button.disabled = true;
    button.dataset.busy = 'true';
    const originalText = button.textContent;
    button.textContent = `Checking your ${label} cart…`;

    try {
      // An empty cart has no checkout to fill in; say so rather than failing on
      // the store's home page, where an empty cart redirects.
      const check = await reconcileWithCart(store, tracks);
      cartChecks[store] = check;
      // Just read: nothing should read the cart again while the checkout is driven.
      cartCheckedAt = Date.now();
      render();
      host.onChange('carts');
      if (check.empty) {
        showToast('info', `Your ${label} cart is empty`,
          'Nothing to check out. If you already bought these, choose Download my purchases.');
        return;
      }

      // Open the panel on the cart before driving it.
      button.textContent = `Opening ${label}…`;
      armCheckoutWatch(store);
      await window.candybar.storePanelOpen(store, cartUrl(store));
      await new Promise(r => setTimeout(r, 1500));

      button.textContent = `Filling in the ${label} checkout…`;
      const drive = await driveToPlaceOrder(store);
      if (!drive.ready) {
        showToast('error', 'The checkout stopped part way', drive.error ?? `Finish it yourself in the ${label} panel.`);
        return;
      }

      const displayTotal = drive.total ?? 'Shown in the cart panel';
      // The order is the whole store cart, which can hold more than this list
      // added (the other list, an earlier session). Show the store's own count
      // when the checkout page gives one; otherwise say what the count actually is.
      const countDetail = typeof drive.itemCount === 'number'
        ? { label: 'Items in the cart', value: String(drive.itemCount) }
        : { label: 'Added by Track Lab', value: String(tracks.length) };
      const confirmed = await confirmAction({
        title: `Buy everything in your ${label} cart?`,
        message: `This places a real order for the whole ${label} cart and charges your ${label} payment method.`,
        details: [
          { label: 'Store', value: label },
          countDetail,
          { label: 'Total', value: displayTotal },
        ],
        safetyNote: `If your bank asks you to approve the payment, that step appears in the ${label} panel.`,
        confirmLabel: drive.total ? `Place order · ${drive.total}` : 'Place order',
        cancelLabel: 'Not now',
        tone: 'caution',
        armMs: 1500,
      });
      if (!confirmed) {
        showToast('info', 'No order placed', `Your ${label} cart is as you left it.`);
        return;
      }

      button.textContent = `Placing your ${label} order…`;
      const commit = await window.candybar.storePanelPlaceOrder(store);
      if (commit.success) {
        showToast('success', `${label} order placed`,
          'If your bank asks you to approve it, do that in the panel. Your downloads start once the order is confirmed.');
      } else {
        showToast('error', `The ${label} order didn't go through`, commit.error ?? 'Finish it yourself in the panel.');
      }
    } catch (err) {
      showToast('error', 'The checkout stopped', err instanceof Error ? err.message : String(err));
    } finally {
      delete button.dataset.busy;
      button.disabled = false;
      button.textContent = originalText;
      render();
    }
  }

  host.root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-cart-act]');
    if (!btn || btn.disabled) return;
    const store = btn.closest<HTMLElement>('[data-cart-store]')?.dataset.cartStore as Store | undefined;
    if (btn.dataset.cartAct === 'open' && store) {
      // Open a cart in the store panel, out from under any drawer first.
      host.beforePanel?.();
      armCheckoutWatch(store);
      void window.candybar.storePanelOpen(store, cartUrl(store));
    } else if (btn.dataset.cartAct === 'checkout' && store) {
      void runAutoCheckout(store);
    } else if (btn.dataset.cartAct === 'download') {
      const list = all();
      if (list.length === 0) {
        showToast('warning', 'Nothing to download', "Track Lab hasn't put anything in your carts this time.");
        return;
      }
      // Once the carts have been read, what left them is what was bought; the
      // tracks still sitting in a cart weren't, and would only fail.
      const gone = [...view('qobuz').gone, ...view('beatport').gone];
      btn.disabled = true;
      void download(gone.length > 0 ? gone : list).finally(() => { btn.disabled = false; });
    }
  });

  // Watch the panel for a purchase-confirmation page → download what this list
  // put in that store's cart. Only for a store whose cart this list opened
  // recently (armCheckoutWatch), and once per checkout.
  window.candybar.onStorePanelNavigated(async ({ url }) => {
    if (!url) return;
    for (const store of STORES) {
      const armedAt = checkoutArmedAt[store];
      const list = added[store];
      if (downloadFired[store] || list.length === 0 || armedAt === null || Date.now() - armedAt > CHECKOUT_WATCH_MS) continue;
      // A confirmation only counts after the panel went through checkout.
      if (!(checkoutSeen[store] && isPurchaseConfirmation(store, url))) {
        if (isStoreCheckoutStep(store, url)) checkoutSeen[store] = true;
        continue;
      }

      downloadFired[store] = true;
      checkoutArmedAt[store] = null;
      checkoutSeen[store] = false;
      host.onChange('lists');
      await download(list, STORE_LABEL[store]);
    }
  });

  return {
    added: (store) => (store ? added[store] : all()),
    noteAdded(batch) {
      // The carts keep everything added this session, so the lists do too: the
      // stage and the post-checkout download need every batch, not the last one.
      for (const store of STORES) {
        if (batch[store].length === 0) continue;
        added[store] = mergeAdded(added[store], batch[store]);
        downloadFired[store] = false;
        cartChecks[store] = null;
        cartCheckedAt = 0;
      }
      render();
    },
    view,
    refresh,
    render,
    clear() {
      added = { qobuz: [], beatport: [] };
      cartChecks = { qobuz: null, beatport: null };
      checkoutArmedAt = { qobuz: null, beatport: null };
      cartCheckedAt = 0;
      render();
    },
    snapshot: () => ({ added, downloadFired, checkoutArmedAt }),
    restore(s) {
      added = { qobuz: s?.added?.qobuz ?? [], beatport: s?.added?.beatport ?? [] };
      // A session saved before these were kept: treat its lists as already
      // handled rather than letting the first order-looking page download them.
      downloadFired = { qobuz: s?.downloadFired?.qobuz ?? true, beatport: s?.downloadFired?.beatport ?? true };
      checkoutArmedAt = { qobuz: s?.checkoutArmedAt?.qobuz ?? null, beatport: s?.checkoutArmedAt?.beatport ?? null };
      cartChecks = { qobuz: null, beatport: null };
      cartCheckedAt = 0;
      render();
    },
  };
}
