// The name boxes beside a gate's email, filled in a real (headless) Chrome.
// Hypeddit's markup is as its gate pages served it on 2026-11-04.
//
// Needs Google Chrome: CANDYBAR_BROWSER_TESTS=1 npx vitest run forms

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { fillName, fillAddress, fillPhone, fillPersonal, parseBirthDate, birthDateText } from '../gates/forms.mjs';

const RUN = !!process.env.CANDYBAR_BROWSER_TESTS;

describe.skipIf(!RUN)('fillName, in Chrome', () => {
  let browser, page;
  beforeAll(async () => {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage();
  }, 30000);
  afterAll(async () => { await browser?.close(); }, 30000);

  const values = () => page.$$eval('input', els => Object.fromEntries(els.map(e => [e.id || e.name || e.placeholder, e.value])));

  it("gives Hypeddit's first-name box the first name, not the email or the whole name", async () => {
    await page.setContent(`
      <div class="hype-form-group"><label class="hype-form-label">First name</label>
        <div class="hype-form-select"><input type="text" class="hype-form-control" name="email_name" id="email_name" autocomplete="off"></div></div>
      <div class="hype-form-group"><label class="hype-form-label">Email address</label>
        <div class="hype-form-select"><input type="text" class="hype-form-control" name="email_address" id="email_address" autocomplete="off"></div></div>`);
    await fillName(page, { first: 'Sam', last: 'Rivera' }, 'sam@example.com');
    expect(await values()).toEqual({ email_name: 'Sam', email_address: '' });
  });

  it('splits a first/last form, and gives a single name box the whole name', async () => {
    await page.setContent('<input name="fname" placeholder="First name"><input name="lname" placeholder="Last name"><input type="text" placeholder="Comment">');
    await fillName(page, { first: 'Sam', last: 'Rivera' }, 'sam@example.com');
    expect(await values()).toEqual({ fname: 'Sam', lname: 'Rivera', Comment: '' });
    await page.setContent('<label for="n">Your name</label><input id="n" type="text"><input id="u" name="username" type="text">');
    await fillName(page, { first: 'Sam', last: 'Rivera' }, 'sam@example.com');
    expect(await values()).toEqual({ n: 'Sam Rivera', u: '' });
  });

  const ADDRESS = { line1: '1 Main St', city: 'Austin', region: 'TX', postcode: '78701', country: 'United States' };

  it("fills an address form by what each box asks for, and never Hypeddit's email box", async () => {
    await page.setContent(`
      <div class="hype-form-group"><label>Email address</label><input type="text" name="email_address" id="email_address"></div>
      <input name="street" placeholder="Street address"><input autocomplete="address-level2" id="city">
      <label for="st">State</label><input id="st"><input name="zip" placeholder="ZIP code">
      <select id="country"><option value="">Country…</option><option value="CA">Canada</option><option value="US">United States</option></select>`);
    await fillAddress(page, ADDRESS);
    expect(await values()).toEqual({ email_address: '', street: '1 Main St', city: 'Austin', st: 'TX', zip: '78701' });
    expect(await page.$eval('#country', el => el.value)).toBe('US');
  });

  it("gives Bandcamp's postal-code box the ZIP, and does nothing with no address saved", async () => {
    await page.setContent('<input id="fan_email_postalcode" placeholder="Postal code">');
    await fillAddress(page, ADDRESS);
    expect(await values()).toEqual({ fan_email_postalcode: '78701' });
    await page.setContent('<input name="zip">');
    await fillAddress(page, {});
    expect(await values()).toEqual({ zip: '' });
  });

  it('gives phone boxes the phone number, never the ZIP, email or comment boxes', async () => {
    await page.setContent('<input type="tel" id="tel"><input name="mobile_number" placeholder="Mobile"><input type="tel" name="zip" placeholder="ZIP code"><input type="text" name="email_address"><input type="text" placeholder="Comment">');
    await fillPhone(page, '512-555-0100');
    expect(await values()).toEqual({ tel: '512-555-0100', mobile_number: '512-555-0100', zip: '', email_address: '', Comment: '' });
    await page.setContent('<input type="tel" id="tel" value="kept"><input type="tel" id="t2">');
    await fillPhone(page, '');
    expect(await values()).toEqual({ tel: 'kept', t2: '' });
  });

  it('falls back to the email for a first name when none is saved, and leaves filled boxes alone', async () => {
    await page.setContent('<input id="first" autocomplete="given-name"><input id="last" autocomplete="family-name" value="Kept">');
    await fillName(page, { first: '', last: '' }, 'sam.gates@example.com');
    expect(await values()).toEqual({ first: 'sam.gates', last: 'Kept' });
  });
});

describe('birth date parsing', () => {
  it('reads YYYY-MM-DD and nothing else', () => {
    expect(parseBirthDate('1994-03-07')).toEqual({ y: 1994, m: 3, d: 7 });
    expect(parseBirthDate('03/07/1994')).toBeNull();
    expect(parseBirthDate('1994-13-07')).toBeNull();
    expect(parseBirthDate('')).toBeNull();
  });
  it("writes a text box in the order its placeholder asks for", () => {
    const b = { y: 1994, m: 3, d: 7 };
    expect(birthDateText(b)).toBe('03/07/1994');
    expect(birthDateText(b, 'DD/MM/YYYY')).toBe('07/03/1994');
    expect(birthDateText(b, 'YYYY-MM-DD')).toBe('1994-03-07');
  });
});

describe.skipIf(!RUN)('fillPersonal, in Chrome', () => {
  let browser, page;
  beforeAll(async () => {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage();
  }, 30000);
  afterAll(async () => { await browser?.close(); }, 30000);
  const who = { birthDate: '1994-03-07', gender: 'Female' };
  const val = sel => page.$eval(sel, e => e.value);

  it('fills a date input, a birthday text box and a gender menu, and leaves other boxes alone', async () => {
    await page.setContent(`<input type="email" id="e"><input type="date" id="d" name="birthday">
      <label for="t">Date of birth</label><input type="text" id="t" placeholder="DD/MM/YYYY">
      <select id="g" name="gender"><option value="">Select</option><option value="m">Male</option><option value="f">Female</option></select>
      <input type="text" id="c" placeholder="Comment">`);
    await fillPersonal(page, who);
    expect(await val('#d')).toBe('1994-03-07');
    expect(await val('#t')).toBe('07/03/1994');
    expect(await val('#g')).toBe('f');
    expect(await val('#c')).toBe('');
    expect(await val('#e')).toBe('');
  });

  it('fills day / month / year menus and picks the right gender radio', async () => {
    await page.setContent(`<fieldset><legend>Birthday</legend>
      <select id="mo" name="birth_month"><option value="">Month</option><option value="1">January</option><option value="3">March</option></select>
      <select id="da" name="birth_day"><option value="">Day</option><option>6</option><option>7</option></select>
      <input id="yr" name="birth_year" placeholder="YYYY"></fieldset>
      <label><input type="radio" name="gender" value="male" id="rm">Male</label>
      <label><input type="radio" name="gender" value="female" id="rf">Female</label>`);
    await fillPersonal(page, who);
    expect(await val('#mo')).toBe('3');
    expect(await val('#da')).toBe('7');
    expect(await val('#yr')).toBe('1994');
    expect(await page.$eval('#rf', e => e.checked)).toBe(true);
    expect(await page.$eval('#rm', e => e.checked)).toBe(false);
  });

  it('does nothing with nothing saved', async () => {
    await page.setContent('<input type="date" id="d" name="birthday">');
    await fillPersonal(page, {});
    expect(await val('#d')).toBe('');
  });
});
