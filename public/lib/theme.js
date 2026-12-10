// The website's look, set by Media in the control room (owner, Dec 2026): four colours, two fonts,
// button corners and the film grain. Shared by the Worker (to check what is saved) and the site
// (to apply it). Nothing here touches the page until applyTheme() is called.
//
// Safety: colours must be #rrggbb, fonts come from a fixed list of Google Fonts (the CSP already
// allows fonts.googleapis.com), and text on the background must stay readable (WCAG AA, 4.5:1).
// Button and small accent colours are adjusted automatically so white or body text on them stays
// readable whatever accent is chosen. A blank theme means the club's original look.

export const THEME_DEFAULTS = Object.freeze({
  background: '#0d0a09', text: '#f3ead9', accent: '#e0245e', highlight: '#c4841c',
  headingFont: 'Anton', bodyFont: 'Archivo', corners: 'square', grain: true,
});

// [name, CSS stack]. The first of each list is the original.
export const HEADING_FONTS = [
  ['Anton', "'Anton', 'Impact', 'Arial Narrow Bold', sans-serif"],
  ['Bebas Neue', "'Bebas Neue', 'Impact', sans-serif"],
  ['Oswald', "'Oswald', 'Arial Narrow', sans-serif"],
  ['Archivo Black', "'Archivo Black', 'Arial Black', sans-serif"],
  ['Abril Fatface', "'Abril Fatface', Georgia, serif"],
  ['Playfair Display', "'Playfair Display', Georgia, serif"],
  ['Righteous', "'Righteous', system-ui, sans-serif"],
  ['Monoton', "'Monoton', 'Impact', sans-serif"],
];
export const BODY_FONTS = [
  ['Archivo', "'Archivo', system-ui, -apple-system, 'Segoe UI', sans-serif"],
  ['Inter', "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif"],
  ['Poppins', "'Poppins', system-ui, sans-serif"],
  ['Montserrat', "'Montserrat', system-ui, sans-serif"],
  ['DM Sans', "'DM Sans', system-ui, sans-serif"],
  ['Lato', "'Lato', system-ui, sans-serif"],
  ['Nunito Sans', "'Nunito Sans', system-ui, sans-serif"],
];
export const CORNERS = { square: '0px', soft: '8px', round: '999px' };
export const CORNER_LABELS = [['square', 'Square'], ['soft', 'Slightly rounded'], ['round', 'Fully rounded']];

const HEX = /^#[0-9a-f]{6}$/;
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const hex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const lum = h => { const [r, g, b] = rgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
export const mix = (a, b, t) => { const [p, q] = [rgb(a), rgb(b)]; return hex(p.map((v, i) => v + (q[i] - v) * t)); };
// Move `c` toward `to` in small steps until it reaches `ratio` against `on` (or gives up at `to`).
const nudge = (c, to, on, ratio) => { for (let t = 0; t <= 1.0001; t += 0.05) { const m = mix(c, to, t); if (contrast(m, on) >= ratio) return m; } return to; };

// Checks a theme sent by the control room. Returns { theme } (null = the original look) or { error }.
export function cleanTheme(t) {
  if (t === null || t === undefined || t === '' || (typeof t === 'object' && !Object.keys(t).length)) return { theme: null };
  if (typeof t !== 'object' || Array.isArray(t)) return { error: 'The website look wasn’t understood.' };
  const out = {};
  for (const k of ['background', 'text', 'accent', 'highlight']) {
    const v = String(t[k] ?? THEME_DEFAULTS[k]).trim().toLowerCase();
    if (!HEX.test(v)) return { error: 'Pick each colour with the colour picker.' };
    out[k] = v;
  }
  if (contrast(out.text, out.background) < 4.5) return { error: 'The text colour is too hard to read on that background. Pick a lighter text or a darker background (or the other way round).' };
  out.headingFont = HEADING_FONTS.some(([n]) => n === t.headingFont) ? t.headingFont : THEME_DEFAULTS.headingFont;
  out.bodyFont = BODY_FONTS.some(([n]) => n === t.bodyFont) ? t.bodyFont : THEME_DEFAULTS.bodyFont;
  out.corners = CORNERS[t.corners] ? t.corners : THEME_DEFAULTS.corners;
  out.grain = t.grain === undefined ? THEME_DEFAULTS.grain : t.grain === true;
  return { theme: out };
}

// The CSS variables for a theme. Only what differs from the original is overridden, so the
// original look stays exactly as the designer built it.
export function themeVars(theme) {
  const t = { ...THEME_DEFAULTS, ...(theme || {}) }, D = THEME_DEFAULTS, v = {};
  const colorsChanged = t.background !== D.background || t.text !== D.text;
  if (colorsChanged) {
    const bg = t.background, fg = t.text, a = alpha => `rgba(${rgb(fg).join(', ')}, ${alpha})`;
    Object.assign(v, {
      '--ink': bg, '--ink-rgb': rgb(bg).join(', '), '--ink-2': mix(bg, fg, 0.05), '--ink-3': mix(bg, fg, 0.1),
      '--paper': fg, '--paper-2': mix(fg, bg, 0.1), '--muted': nudge(mix(fg, bg, 0.4), fg, mix(bg, fg, 0.1), 4.5),
      '--line': a(0.14), '--line-2': a(0.28), 'color-scheme': lum(bg) > 0.4 ? 'light' : 'dark',
    });
  }
  if (colorsChanged || t.accent !== D.accent) {
    const bg = t.background, ink3 = mix(bg, t.text, 0.1), dark = lum(bg) <= 0.4;
    const btn = nudge(t.accent, '#000000', '#ffffff', 4.5);
    Object.assign(v, {
      '--crimson': t.accent, '--crimson-btn': btn, '--crimson-hover': mix(btn, '#000000', 0.12),
      '--crimson-text': nudge(t.accent, dark ? '#ffffff' : '#000000', ink3, 4.6), '--crimson-deep': mix(t.accent, bg, 0.5),
    });
  }
  if (t.highlight !== D.highlight) v['--mustard'] = t.highlight;
  if (t.headingFont !== D.headingFont) v['--display'] = HEADING_FONTS.find(([n]) => n === t.headingFont)[1];
  if (t.bodyFont !== D.bodyFont) v['--sans'] = BODY_FONTS.find(([n]) => n === t.bodyFont)[1];
  if (t.corners !== D.corners) v['--radius'] = CORNERS[t.corners];
  if (!t.grain) v['--grain'] = '0';
  return v;
}

// The Google Fonts stylesheet for fonts the original page doesn't load already ('' when none).
export function fontsHref(theme) {
  const t = { ...THEME_DEFAULTS, ...(theme || {}) };
  const need = [...new Set([t.headingFont, t.bodyFont])].filter(n => n !== 'Anton' && n !== 'Archivo');
  if (!need.length) return '';
  return 'https://fonts.googleapis.com/css2?' + need.map(n => `family=${n.replace(/ /g, '+')}${n === t.bodyFont ? ':wght@400;600;700' : ''}`).join('&') + '&display=swap';
}

// Puts a theme on a page (browser only). `el` defaults to the whole page.
export function applyTheme(theme, el = document.documentElement) {
  const vars = themeVars(theme);
  for (const k of ['--ink', '--ink-rgb', '--ink-2', '--ink-3', '--paper', '--paper-2', '--muted', '--line', '--line-2', 'color-scheme', '--crimson', '--crimson-btn', '--crimson-hover', '--crimson-text', '--crimson-deep', '--mustard', '--display', '--sans', '--radius', '--grain']) el.style.removeProperty(k);
  for (const [k, val] of Object.entries(vars)) el.style.setProperty(k, val);
  const href = fontsHref(theme), id = 'theme-fonts';
  let link = document.getElementById(id);
  if (href) { if (!link) { link = Object.assign(document.createElement('link'), { id, rel: 'stylesheet' }); document.head.append(link); } if (link.href !== href) link.href = href; }
  else link?.remove();
  if (el === document.documentElement && vars['--ink']) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', vars['--ink']);
}
