import { describe, it, expect } from 'vitest';
import {
  isStorePartition, isAllowedWebviewSrc, isAllowedGuestNavigation, isAllowedExternalUrl,
  isStoreCheckoutUrl, isStoreCheckoutStep, isPurchaseConfirmation, isStoreSignInUrl, plainChromeUserAgent,
  PLACE_ORDER_RE, ADVANCE_RE, scrapeItemCount, resyncRefusal,
  persistentCookieCopy, KEPT_SESSION_COOKIE_SECONDS, type JarCookie,
} from '../mainGuards';

describe('persistentCookieCopy', () => {
  const now = 1_800_000_000;
  // What Qobuz's shop sends: `set-cookie: qobuz-session=…; path=/; secure; HttpOnly`
  const qobuzSession: JarCookie = {
    name: 'qobuz-session', value: 'abc', domain: 'www.qobuz.com', hostOnly: true,
    path: '/', secure: true, httpOnly: true, session: true, sameSite: 'unspecified',
  };

  it("keeps the Qobuz shop's session cookie, host-only and with an expiry", () => {
    const copy = persistentCookieCopy(qobuzSession, now);
    expect(copy).toEqual({
      url: 'https://www.qobuz.com/', name: 'qobuz-session', value: 'abc', path: '/',
      secure: true, httpOnly: true, sameSite: 'unspecified', expirationDate: now + KEPT_SESSION_COOKIE_SECONDS,
    });
    expect(copy).not.toHaveProperty('domain');
  });
  it('keeps a domain cookie on its domain', () => {
    const copy = persistentCookieCopy({ ...qobuzSession, domain: '.beatport.com', hostOnly: false, path: '/x' }, now);
    expect(copy).toMatchObject({ url: 'https://beatport.com/x', domain: '.beatport.com' });
  });
  it('leaves cookies that already persist alone', () => {
    expect(persistentCookieCopy({ ...qobuzSession, session: false }, now)).toBeNull();
  });
  it("never keeps another site's cookie from the same jar", () => {
    for (const domain of ['.evergage.com', 'beatportllc.us-7.evergage.com', 'notqobuz.com', 'qobuz.com.evil.io', undefined]) {
      expect(persistentCookieCopy({ ...qobuzSession, domain }, now)).toBeNull();
    }
  });
});

describe('resyncRefusal', () => {
  const root = '/Volumes/Candy Bar/Music';
  it('refuses an XML whose paths are all on another drive', () => {
    // e.g. paths still under /Volumes/Time Machin while the library is on Candy Bar
    expect(resyncRefusal(0, 9000, 9000, root)).toMatch(/would empty the library index/);
  });
  it('refuses an empty XML', () => {
    expect(resyncRefusal(0, 0, 0, root)).toMatch(/zero tracks/);
  });
  it('refuses an XML far smaller than the current index', () => {
    expect(resyncRefusal(1200, 9000, 1500, root)).toMatch(/refusing to wipe/);
  });
  it('allows a normal resync, and any size on a tiny index', () => {
    expect(resyncRefusal(8800, 9000, 9100, root)).toBeNull();
    expect(resyncRefusal(10, 60, 10, root)).toBeNull();
  });
});

describe('store <webview> guards', () => {
  it('accepts only store session partitions', () => {
    expect(isStorePartition('persist:qobuz')).toBe(true);
    expect(isStorePartition('persist:beatport-acct_2')).toBe(true);
    expect(isStorePartition('persist:splice')).toBe(false);
    expect(isStorePartition('')).toBe(false);
    expect(isStorePartition(undefined)).toBe(false);
    // An in-memory (non-persist) partition would lose the login.
    expect(isStorePartition('qobuz')).toBe(false);
  });

  it('lets the guest start only on a store origin', () => {
    expect(isAllowedWebviewSrc('https://www.qobuz.com/shopping-cart')).toBe(true);
    expect(isAllowedWebviewSrc('https://beatport.com/cart')).toBe(true);
    expect(isAllowedWebviewSrc('about:blank')).toBe(true);
    expect(isAllowedWebviewSrc('https://evil.example/qobuz.com/')).toBe(false);
    expect(isAllowedWebviewSrc('http://www.qobuz.com/')).toBe(false);
  });

  it('keeps guest navigation on https (3DS pages may be any host)', () => {
    expect(isAllowedGuestNavigation('https://acs.somebank.example/3ds')).toBe(true);
    expect(isAllowedGuestNavigation('http://www.qobuz.com/')).toBe(false);
    expect(isAllowedGuestNavigation('file:///etc/passwd')).toBe(false);
    expect(isAllowedGuestNavigation('x-apple.systempreferences:')).toBe(false);
  });
});

describe('store panel pages', () => {
  it('tells checkout proper from the cart', () => {
    expect(isStoreCheckoutStep('beatport', 'https://www.beatport.com/checkout?step=2')).toBe(true);
    expect(isStoreCheckoutStep('qobuz', 'https://www.qobuz.com/us-en/checkout/payment')).toBe(true);
    expect(isStoreCheckoutStep('beatport', 'https://www.beatport.com/cart')).toBe(false);
    expect(isStoreCheckoutStep('qobuz', 'https://www.qobuz.com/shopping-cart')).toBe(false);
    // Browsing your downloads is not a checkout.
    expect(isStoreCheckoutStep('beatport', 'https://www.beatport.com/library/downloads')).toBe(false);
    expect(isStoreCheckoutStep('qobuz', 'https://www.beatport.com/checkout')).toBe(false);
  });

  it('takes an order or downloads page as a purchase confirmation, never a cart, sign-in or checkout step', () => {
    expect(isPurchaseConfirmation('qobuz', 'https://www.qobuz.com/us-en/order/confirmation/123')).toBe(true);
    expect(isPurchaseConfirmation('qobuz', 'https://www.qobuz.com/us-en/my-account/downloads')).toBe(true);
    expect(isPurchaseConfirmation('beatport', 'https://www.beatport.com/my/orders/987')).toBe(true);
    expect(isPurchaseConfirmation('beatport', 'https://www.beatport.com/checkout/success')).toBe(true);
    // The way there isn't the purchase.
    expect(isPurchaseConfirmation('qobuz', 'https://www.qobuz.com/us-en/shopping-cart')).toBe(false);
    expect(isPurchaseConfirmation('beatport', 'https://www.beatport.com/cart')).toBe(false);
    expect(isPurchaseConfirmation('beatport', 'https://www.beatport.com/checkout/confirm-order')).toBe(false);
    expect(isPurchaseConfirmation('qobuz', 'https://www.qobuz.com/signin?url=order')).toBe(false);
    // A sort parameter that says "order" is not an order page.
    expect(isPurchaseConfirmation('beatport', 'https://www.beatport.com/search?q=x&order_by=-release_date')).toBe(false);
    // Each store only answers for its own site.
    expect(isPurchaseConfirmation('qobuz', 'https://www.beatport.com/my/orders/987')).toBe(false);
    expect(isPurchaseConfirmation('beatport', 'not a url')).toBe(false);
  });

  it('recognises the stores\' sign-in pages', () => {
    expect(isStoreSignInUrl('https://www.qobuz.com/signin?url=aHR0cHM6')).toBe(true);
    expect(isStoreSignInUrl('https://www.qobuz.com/us-en/login')).toBe(true);
    expect(isStoreSignInUrl('https://account.beatport.com/o/authorize/?client_id=x')).toBe(true);
    expect(isStoreSignInUrl('https://www.beatport.com/cart')).toBe(false);
    expect(isStoreSignInUrl('https://www.qobuz.com/us-en/shop')).toBe(false);
    expect(isStoreSignInUrl('https://accounts.google.com/signin')).toBe(false);
  });

  it('strips the app and Electron tokens from the user agent', () => {
    const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) candybar-manager/0.1.0 Chrome/142.0.7444.265 Electron/39.8.8 Safari/537.36';
    expect(plainChromeUserAgent(ua, 'candybar-manager')).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.265 Safari/537.36');
    expect(plainChromeUserAgent('Chrome/1 Safari/2', 'candybar-manager')).toBe('Chrome/1 Safari/2');
  });
});

describe('external URLs', () => {
  it('opens only http(s) and mailto by default', () => {
    expect(isAllowedExternalUrl('https://splice.com/sounds/x')).toBe(true);
    expect(isAllowedExternalUrl('mailto:ben@example.com')).toBe(true);
    expect(isAllowedExternalUrl('file:///Applications/Calculator.app')).toBe(false);
    expect(isAllowedExternalUrl('smb://share')).toBe(false);
    expect(isAllowedExternalUrl('not a url')).toBe(false);
  });

  it('can be narrowed to https only', () => {
    expect(isAllowedExternalUrl('http://example.com', ['https:'])).toBe(false);
    expect(isAllowedExternalUrl('https://example.com', ['https:'])).toBe(true);
  });
});

describe('scripted checkout', () => {
  it('only acts on the store\'s own cart/checkout pages', () => {
    expect(isStoreCheckoutUrl('qobuz', 'https://www.qobuz.com/shopping-cart')).toBe(true);
    expect(isStoreCheckoutUrl('qobuz', 'https://www.qobuz.com/us-en/checkout/payment')).toBe(true);
    expect(isStoreCheckoutUrl('beatport', 'https://www.beatport.com/cart')).toBe(true);
    expect(isStoreCheckoutUrl('beatport', 'https://www.beatport.com/checkout?step=2')).toBe(true);
    // A product page has "Buy" buttons but is not a checkout step.
    expect(isStoreCheckoutUrl('beatport', 'https://www.beatport.com/track/some-track/123')).toBe(false);
    expect(isStoreCheckoutUrl('qobuz', 'https://www.qobuz.com/us-en/album/x/abc')).toBe(false);
    // Wrong store, look-alike host, plain http.
    expect(isStoreCheckoutUrl('qobuz', 'https://www.beatport.com/cart')).toBe(false);
    expect(isStoreCheckoutUrl('qobuz', 'https://qobuz.com.evil.example/cart')).toBe(false);
    expect(isStoreCheckoutUrl('qobuz', 'http://www.qobuz.com/shopping-cart')).toBe(false);
  });

  it('never treats a commit button as an advance step', () => {
    for (const label of ['Complete order', 'Payer', 'Valider et payer', 'PayPal Checkout', 'Checkout with PayPal', 'Buy now', 'Place order']) {
      expect(ADVANCE_RE.test(label), label).toBe(false);
    }
    for (const label of ['Proceed to checkout', 'Go to checkout', 'Continue to payment', 'Continue to review →', 'Next step']) {
      expect(ADVANCE_RE.test(label), label).toBe(true);
    }
  });

  it('recognises the final commit button exactly, and not "Buy now"', () => {
    expect(PLACE_ORDER_RE.test('Place order')).toBe(true);
    expect(PLACE_ORDER_RE.test('Valider la commande')).toBe(true);
    expect(PLACE_ORDER_RE.test('Buy now')).toBe(false);
    expect(PLACE_ORDER_RE.test('Place order and subscribe')).toBe(false);
  });

  it('scrapes an item count when the page states one', () => {
    expect(scrapeItemCount('Your cart\n3 items\nTotal $5.97')).toBe(3);
    expect(scrapeItemCount('Panier (2)')).toBe(2);
    expect(scrapeItemCount('1 track · $1.49')).toBe(1);
    expect(scrapeItemCount('Order total $4.00')).toBeNull();
  });

  it('survives serialization into the injected script', () => {
    // eslint-disable-next-line no-new-func
    const revived = new Function(`return (${scrapeItemCount.toString()})`)() as typeof scrapeItemCount;
    expect(revived('4 items')).toBe(4);
  });
});
