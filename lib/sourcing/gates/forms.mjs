// Form boxes several gates share: the name and address beside an email.

/**
 * Name boxes beside a gate's email, each given what its own name, placeholder,
 * autocomplete or label asks for: a first name ("First name" over Hypeddit's
 * #email_name), a last name, or the whole name where the form has one box.
 * Boxes already filled are left alone. With no name saved, the email's local
 * part stands in for the first name. Used by the Hypeddit and generic walkers.
 */
export async function fillName(page, name, email) {
  const first = (name?.first || '').trim() || (email || '').split('@')[0];
  const last = (name?.last || '').trim();
  const full = [first, last].filter(Boolean).join(' ');
  const boxes = await page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const labelOf = el => el.labels?.[0]?.innerText
      || el.closest('.hype-form-group, .form-group, .ds-field, .field')?.querySelector('label')?.innerText || '';
    return [...document.querySelectorAll('input[type=text], input:not([type])')].filter(vis).map((el, i) => {
      el.setAttribute('data-tl-name-box', String(i));
      const hint = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('autocomplete') || ''} ${labelOf(el)}`.toLowerCase();
      const kind = /first|given/.test(hint) ? 'first'
        : /last|family|surname/.test(hint) ? 'last'
        : /(^|[\s_-])(full\s*)?name\b/.test(hint) && !/user|comment|artist|track/.test(hint) ? 'full'
        : null;
      return { i, kind, empty: !el.value };
    }).filter(b => b.kind && b.empty);
  }).catch(() => []);
  const split = boxes.some(b => b.kind === 'first');
  for (const b of boxes) {
    const value = b.kind === 'first' ? first : b.kind === 'last' ? last : split ? '' : full;
    if (value) await page.locator(`[data-tl-name-box="${b.i}"]`).fill(value).catch(() => {});
  }
}

/**
 * Address boxes beside a gate's email: street, city, state/region, ZIP and
 * country, each by what its name, placeholder, autocomplete or label asks for.
 * A country <select> is matched by option text or value. Boxes already
 * filled, and parts with nothing saved, are left alone.
 */
export async function fillAddress(page, address) {
  const a = address || {};
  if (!Object.values(a).some(v => (v || '').trim())) return;
  const boxes = await page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const labelOf = el => el.labels?.[0]?.innerText
      || el.closest('.hype-form-group, .form-group, .ds-field, .field')?.querySelector('label')?.innerText || '';
    return [...document.querySelectorAll('input[type=text], input:not([type]), input[type=tel], select')].filter(vis).map((el, i) => {
      el.setAttribute('data-tl-addr-box', String(i));
      const hint = `${el.name} ${el.id} ${el.placeholder || ''} ${el.getAttribute('autocomplete') || ''} ${labelOf(el)}`.toLowerCase();
      const kind = /postal|post\s*code|postcode|\bzip/.test(hint) ? 'postcode'
        : /country/.test(hint) ? 'country'
        : /address-level1|\bstate\b|province|region|county/.test(hint) ? 'region'
        : /address-level2|\bcity\b|\btown\b|locality/.test(hint) ? 'city'
        : /address-line1|street|address(?!.*e-?mail)|addr\b/.test(hint) && !/e-?mail/.test(hint) ? 'line1'
        : null;
      return { i, kind, empty: el.tagName === 'SELECT' ? !el.value || el.selectedIndex <= 0 : !el.value, select: el.tagName === 'SELECT' };
    }).filter(b => b.kind && b.empty);
  }).catch(() => []);
  for (const b of boxes) {
    const value = (a[b.kind] || '').trim();
    if (!value) continue;
    const loc = page.locator(`[data-tl-addr-box="${b.i}"]`);
    if (b.select) {
      await loc.evaluate((el, v) => {
        const want = v.toLowerCase();
        const opt = [...el.options].find(o => o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want)
          || [...el.options].find(o => o.text.toLowerCase().includes(want));
        if (opt) { el.value = opt.value; el.dispatchEvent(new Event('change', { bubbles: true })); }
      }, value).catch(() => {});
    } else {
      await loc.fill(value).catch(() => {});
    }
  }
}

/**
 * A phone or mobile box beside a gate's email (input type=tel, or a text box
 * whose name, placeholder, autocomplete or label says phone/mobile/cell).
 * Boxes already filled are left alone; nothing happens with no number saved.
 */
export async function fillPhone(page, phone) {
  const value = (phone || '').trim();
  if (!value) return;
  const boxes = await page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const labelOf = el => el.labels?.[0]?.innerText
      || el.closest('.hype-form-group, .form-group, .ds-field, .field')?.querySelector('label')?.innerText || '';
    return [...document.querySelectorAll('input[type=tel], input[type=text], input[type=number], input:not([type])')].filter(vis).map((el, i) => {
      el.setAttribute('data-tl-phone-box', String(i));
      const hint = `${el.name} ${el.id} ${el.placeholder || ''} ${el.getAttribute('autocomplete') || ''} ${labelOf(el)}`.toLowerCase();
      const isPhone = el.type === 'tel' ? !/postal|zip|post\s*code/.test(hint) : /phone|mobile|\bcell\b|\btel\b|sms|whatsapp/.test(hint);
      return { i, isPhone, empty: !el.value };
    }).filter(b => b.isPhone && b.empty);
  }).catch(() => []);
  for (const b of boxes) await page.locator(`[data-tl-phone-box="${b.i}"]`).fill(value).catch(() => {});
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "1994-03-07" → { y: 1994, m: 3, d: 7 }, or null for anything else. */
export function parseBirthDate(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec((s || '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? { y, m: mo, d } : null;
}

/** What a birthday text box gets: the order its placeholder asks for
 *  ("DD/MM/YYYY", "YYYY-MM-DD"), else the US MM/DD/YYYY. */
export function birthDateText(b, placeholder = '') {
  const p2 = n => String(n).padStart(2, '0');
  const ph = placeholder.toLowerCase();
  const sep = ph.includes('-') ? '-' : ph.includes('.') ? '.' : '/';
  if (/^\s*y{2,4}/.test(ph)) return [b.y, p2(b.m), p2(b.d)].join(sep);
  if (/^\s*d{1,2}/.test(ph)) return [p2(b.d), p2(b.m), b.y].join(sep);
  return [p2(b.m), p2(b.d), b.y].join(sep);
}

/**
 * The personal boxes some gates and fan sign-ups add to the email: a date of
 * birth (a date input, one text box, or day / month / year boxes or menus) and
 * a gender (a menu or radio buttons). Boxes already filled, and anything not
 * saved, are left alone. `who` is { birthDate: 'YYYY-MM-DD', gender }.
 */
export async function fillPersonal(page, who) {
  const birth = parseBirthDate(who?.birthDate);
  const gender = (who?.gender || '').trim().toLowerCase();
  if (!birth && !gender) return;
  const boxes = await page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const labelOf = el => el.labels?.[0]?.innerText
      || el.closest('.hype-form-group, .form-group, .ds-field, .field, fieldset')?.querySelector('label, legend')?.innerText || '';
    return [...document.querySelectorAll('input[type=date], input[type=text], input[type=number], input[type=tel], input:not([type]), input[type=radio], select')].filter(vis).map((el, i) => {
      el.setAttribute('data-tl-personal-box', String(i));
      const own = `${el.name} ${el.id} ${el.placeholder || ''} ${el.getAttribute('autocomplete') || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
      const hint = `${own} ${labelOf(el)}`.toLowerCase();
      const birthy = /birth|\bdob\b|bday|\bage\b/.test(hint);
      const kind = /gender|\bsex\b|pronoun/.test(hint) ? 'gender'
        : el.type === 'date' && (birthy || !/release|event|show|start|end/.test(hint)) ? 'date'
        : birthy && /d{1,2}\W+m{1,2}|m{1,2}\W+d{1,2}|y{2,4}\W+m{1,2}/.test(own) ? 'birth'
        : birthy && /bday-day|(^|[^a-z])(day|dd)([^a-z]|$)/.test(own) ? 'day'
        : birthy && /bday-month|(^|[^a-z])(month|mm)([^a-z]|$)/.test(own) ? 'month'
        : birthy && /bday-year|(^|[^a-z])(year|yyyy)([^a-z]|$)/.test(own) ? 'year'
        : birthy && el.type !== 'radio' ? 'birth'
        : null;
      const select = el.tagName === 'SELECT';
      return {
        i, kind, select, radio: el.type === 'radio', placeholder: el.placeholder || '',
        radioText: el.type === 'radio' ? `${el.value} ${el.labels?.[0]?.innerText || ''}`.toLowerCase() : '',
        empty: select ? !el.value || el.selectedIndex <= 0 : el.type === 'radio' ? !document.querySelector(`input[type=radio][name="${CSS.escape(el.name)}"]:checked`) : !el.value,
      };
    }).filter(b => b.kind && b.empty);
  }).catch(() => []);

  const pickOption = (loc, wants) => loc.evaluate((el, w) => {
    const norm = s => s.trim().toLowerCase();
    const opt = [...el.options].find(o => w.includes(norm(o.text)) || w.includes(norm(o.value)))
      || [...el.options].find(o => w.some(x => x.length > 2 && norm(o.text).startsWith(x)));
    if (opt) { el.value = opt.value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
  }, wants).catch(() => {});
  const p2 = n => String(n).padStart(2, '0');
  const iso = birth ? `${birth.y}-${p2(birth.m)}-${p2(birth.d)}` : '';
  // "female" must not match the "male" radio, so compare whole words.
  const genderWords = gender ? [gender, gender[0], { male: 'man', female: 'woman', 'non-binary': 'nonbinary', nonbinary: 'non-binary' }[gender]].filter(Boolean) : [];

  for (const b of boxes) {
    const loc = page.locator(`[data-tl-personal-box="${b.i}"]`);
    if (b.kind === 'gender') {
      if (!gender) continue;
      if (b.select) await pickOption(loc, genderWords);
      else if (b.radio) { if (b.radioText.split(/[^a-z-]+/).some(w => genderWords.includes(w))) await loc.check().catch(() => {}); }
      else await loc.fill(who.gender.trim()).catch(() => {});
      continue;
    }
    if (!birth || b.radio) continue;
    if (b.kind === 'date') await loc.fill(iso).catch(() => {});
    else if (b.kind === 'birth') { if (!b.select) await loc.fill(birthDateText(birth, b.placeholder)).catch(() => {}); }
    else if (b.select) {
      const wants = b.kind === 'day' ? [String(birth.d), p2(birth.d)]
        : b.kind === 'month' ? [String(birth.m), p2(birth.m), MONTHS[birth.m - 1], MONTHS[birth.m - 1].slice(0, 3)]
        : [String(birth.y)];
      await pickOption(loc, wants);
    } else {
      await loc.fill(b.kind === 'day' ? p2(birth.d) : b.kind === 'month' ? p2(birth.m) : String(birth.y)).catch(() => {});
    }
  }
}
