import { getDoc, listDocs, queryWhere, setDoc, batchGet, foundFields } from './lib/firestore.js';
import { now, id, clean, dateKey, normalizePhone, validEmail, firstName, cleanTicketColors, monthStyles } from './lib/util.js';
import { sendEmail } from './lib/notify.js';
import { livePromos, publicPromos, isLive as promoLive, bestPromo } from './promos.js';

// ── Site settings: the one place contact details and venue copy live ──
// Unknown production values (phone, email, map) default to empty and simply don't render until an
// admin fills them in. Venue, nights, doors, WhatsApp and the social handles come from the club.
// A field saved blank falls back to its default.
export const DEFAULT_SETTINGS = {
  venue: 'SamRit Hotel, Cape Coast', address: '', nightsLine: 'Friday + Saturday', doorsLine: 'Doors 10PM',
  phone: '', whatsapp: '0249050086', email: '', instagram: '@memoriesnightclub.gh', facebook: 'memoriesnightclub.gh', tiktok: '@memoriesnightclub.gh', mapUrl: '',
  heroImage: '', heroVideo: '', defaultLines: [], closedDates: [], theme: null,
};
export const SETTINGS_FIELDS = { venue: 120, address: 200, nightsLine: 60, doorsLine: 60, phone: 30, whatsapp: 30, email: 120, instagram: 60, facebook: 60, tiktok: 60, mapUrl: 500, heroImage: 500, heroVideo: 1000 };

export async function getSettings(env) {
  const d = await getDoc(env, 'settings', 'site');
  const saved = Object.fromEntries(Object.entries(d?.fields || {}).filter(([, v]) => v !== ''));
  return { ...DEFAULT_SETTINGS, ...saved };
}

// An event's selectable "what should others know?" lines: the night's own list, else the site-wide
// default list, else none (the ticket then leads with the event name — no placeholder copy ships).
export const resolveLines = (event, settings) => {
  const own = (event?.ticketLines || []).filter(Boolean);
  return own.length ? own : (settings?.defaultLines || []).filter(Boolean);
};

const isLive = e => e && e.visibility === 'public' && e.active !== false;
// The night is still on sale until 8h after its start time (doors 10PM → sales close ~6AM).
export const isOver = e => new Date(e.date).getTime() + 8 * 3600e3 < Date.now();

export function publicEvent(id, f, settings) {
  return {
    id, name: f.name || '', date: f.date, doors: f.doors || '', venue: f.venue || settings?.venue || '',
    artwork: f.artwork || '', heroImage: f.heroImage || '', heroVideo: f.heroVideo || '', description: clean(f.description, 240),
    soldOut: f.soldOut === true, featured: f.featured === true,
    ticketStyle: f.ticketStyle || 'auto', ticketColors: cleanTicketColors(f.ticketColors),
  };
}

// Each "Auto" night's ticket design, worked out across the whole month (all nights count, public or
// private, so a private booking still takes its own look).
export const autoStylesFrom = docs => monthStyles(docs.filter(x => x.fields.active !== false).map(x => ({ id: x.id, date: x.fields.date, ticketStyle: x.fields.ticketStyle })));
export async function autoStyleFor(env, eventId) { return autoStylesFrom(await listDocs(env, 'events')).get(eventId) || null; }

export async function publicEvents(env) {
  const [docs, settings, onSale, promoDocs] = await Promise.all([listDocs(env, 'events'), getSettings(env), queryWhere(env, 'ticket_types', [{ field: 'active', value: true }]), queryWhere(env, 'promos', [{ field: 'active', value: true }])]);
  const auto = autoStylesFrom(docs);
  // Automatic promos running now, by night (code promos stay off public pages).
  const promosBy = new Map();
  for (const d of promoDocs) { const p = { id: d.id, ...d.fields }; if (!p.code && promoLive(p)) promosBy.set(p.eventId, [...(promosBy.get(p.eventId) || []), p]); }
  // "From GHS 100" on the home page and the nights wall: the cheapest ticket still on sale per night,
  // at its promo price if one is running.
  const from = new Map();
  for (const t of onSale) {
    const full = Number(t.fields.pricePesewas || 0), left = t.fields.remaining;
    if (!(full > 0) || (typeof left === 'number' && left <= 0)) continue;
    const p = full - bestPromo(promosBy.get(t.fields.eventId) || [], { ticketTypeId: t.id, unit: full, qty: 1 }).discountPesewas;
    if (!from.has(t.fields.eventId) || p < from.get(t.fields.eventId)) from.set(t.fields.eventId, p);
  }
  return docs.filter(x => isLive(x.fields) && !isOver(x.fields))
    .map(x => {
      const ps = promosBy.get(x.id) || [];
      return { ...publicEvent(x.id, x.fields, settings), autoStyle: auto.get(x.id) || null, fromPesewas: from.get(x.id) ?? null, promo: ps.length ? { name: ps[0].name, label: publicPromos([ps[0]], []).promos[0].label, endsAt: ps[0].endsAt || null } : null };
    })
    .sort((a, b) => new Date(a.date) - new Date(b.date));
}

export async function eventBundle(env, eventId) {
  const e = await getDoc(env, 'events', eventId);
  if (!e || !isLive(e.fields)) return null;
  const [tickets, tables, bottles, globalBottles, menuItems, raffles, settings, autoStyle] = await Promise.all([
    queryWhere(env, 'ticket_types', [{ field: 'eventId', value: eventId }]),
    queryWhere(env, 'table_packages', [{ field: 'eventId', value: eventId }]),
    queryWhere(env, 'bottles', [{ field: 'eventId', value: eventId }]),
    queryWhere(env, 'bottles', [{ field: 'eventId', value: 'all' }]),
    listDocs(env, 'menu_items'),
    queryWhere(env, 'raffles', [{ field: 'eventId', value: eventId }]),
    getSettings(env),
    autoStyleFor(env, eventId),
  ]);
  const promosNow = await livePromos(env, eventId);
  const stock = f => (typeof f.remaining === 'number' ? { soldOut: f.remaining <= 0, lastFew: f.remaining > 0 && f.remaining <= 10 } : { soldOut: false, lastFew: false });
  const bySort = (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.pricePesewas - b.pricePesewas;
  const salesClosed = e.fields.salesClosed === true;
  const ticketTypes = salesClosed ? [] : tickets.filter(x => x.fields.active === true).map(x => ({ id: x.id, name: x.fields.name, pricePesewas: Number(x.fields.pricePesewas || 0), admits: Number(x.fields.admits || 1), description: clean(x.fields.description, 140), sortOrder: x.fields.sortOrder ?? 0, ...stock(x.fields) })).sort(bySort);
  const raffle = raffles.find(x => x.fields.public === true && x.fields.enabled === true);
  return {
    event: { ...publicEvent(eventId, e.fields, settings), over: isOver(e.fields), autoStyle },
    lines: resolveLines(e.fields, settings),
    // Guests may ask for an invitation on this night (invite.html): the wording, never the list.
    invitation: e.fields.invitation?.open === true && !isOver(e.fields) ? { title: clean(e.fields.invitation.title, 40) || clean(e.fields.name, 40), tagline: clean(e.fields.invitation.tagline, 60) || 'Her night. Her rules.', perk: e.fields.invitation.perk === undefined ? 'Free drinks till 12AM' : clean(e.fields.invitation.perk, 60), dress: e.fields.invitation.dress === undefined ? 'Strict dress code' : clean(e.fields.invitation.dress, 60) } : null,
    ticketTypes,
    // Promos running now: names and promo prices for the page; codes never leave the server.
    promo: publicPromos(promosNow, ticketTypes),
    tablePackages: salesClosed ? [] : tables.filter(x => x.fields.active === true).map(x => ({ id: x.id, name: x.fields.name, pricePesewas: Number(x.fields.pricePesewas || 0), capacity: Number(x.fields.capacity || 0), includes: clean(x.fields.description, 200), sortOrder: x.fields.sortOrder ?? 0, ...stock(x.fields) })).sort(bySort),
    bottles: (() => {
      const catalog = [...bottles, ...globalBottles].filter(x => x.fields.active === true).map(x => ({ id: x.id, name: x.fields.name, category: x.fields.category || '', pricePesewas: Number(x.fields.pricePesewas || 0), ...stock(x.fields) }));
      // Finance's bar menu fills in when no explicit bottles catalog exists for this night.
      const catalogNames = new Set(catalog.map(b => b.name.toLowerCase()));
      const fromMenu = menuItems.filter(x => !x.fields.deleted && x.fields.available !== false && x.fields.pricePesewas > 0).filter(x => !catalogNames.has(String(x.fields.name || '').toLowerCase())).map(x => ({ id: x.id, name: x.fields.name, category: x.fields.category || '', pricePesewas: Number(x.fields.pricePesewas || 0), soldOut: false, lastFew: false }));
      return [...catalog, ...fromMenu].sort((a, b) => a.category.localeCompare(b.category) || a.pricePesewas - b.pricePesewas);
    })(),
    // Whitelisted: a drawn raffle's raw ticket id is a bearer token and never leaves the server,
    // and the winner's display code stays off public pages too (the door can admit by that code).
    raffle: raffle ? {
      prize: raffle.fields.prize || '', status: raffle.fields.status || 'open',
      cap: Number(raffle.fields.cap) > 0 ? Number(raffle.fields.cap) : 20, spotsTaken: Number(raffle.fields.spotsTaken || 0),
      winner: raffle.fields.status === 'drawn' ? { name: raffle.fields.winnerDisplayName || 'Winner' } : null,
    } : null,
  };
}

// ── Calendar: every Friday and Saturday exists as a slot, whether or not a night is booked ──
export async function calendar(env, weeks = 10) {
  const [events, held, settings] = await Promise.all([
    listDocs(env, 'events'),
    queryWhere(env, 'private_event_requests', [{ field: 'status', value: 'ACCEPTED' }]),
    getSettings(env),
  ]);
  const byDate = new Map();
  for (const e of events) {
    if (e.fields.active === false) continue;
    const k = dateKey(e.fields.date); if (!k) continue;
    const cur = byDate.get(k);
    if (e.fields.visibility === 'public') { if (!cur || cur.state !== 'event') byDate.set(k, { state: 'event', eventId: e.id, name: e.fields.name || '' }); }
    else if (!cur) byDate.set(k, { state: 'held' });
  }
  for (const r of held) { const k = r.fields.date; if (k && !byDate.has(k)) byDate.set(k, { state: 'held' }); }
  const closed = new Set(settings.closedDates || []);
  const days = [];
  const start = new Date(dateKey(now()) + 'T00:00:00Z');
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start.getTime() + i * 864e5), k = dateKey(d), dow = d.getUTCDay();
    const hit = byDate.get(k);
    if (hit) days.push({ date: k, ...hit });
    else if (dow === 5 || dow === 6) days.push({ date: k, state: closed.has(k) ? 'unavailable' : 'open' });
  }
  return { days };
}

// ── Event booking requests ("Book an event") ──
export const PRIVATE_TYPES = ['Corporate', 'Event organiser', 'Large group', 'Other'];
// Older types stay accepted so a page cached from before the rename doesn't fail.
const LEGACY_TYPES = ['Birthday', 'Concert', 'Private celebration'];
export async function createPrivateRequest(env, b) {
  const name = clean(b?.name, 80), phone = normalizePhone(b?.phone);
  const eventType = [...PRIVATE_TYPES, ...LEGACY_TYPES].includes(b?.eventType) ? b.eventType : null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b?.date || '') ? b.date : null;
  const guests = Number(b?.guests);
  if (!eventType) return { error: 'Pick what you are planning.' };
  if (!date) return { error: 'Pick a date.' };
  if (!Number.isInteger(guests) || guests < 1 || guests > 3000) return { error: 'How many people are coming?' };
  if (!name) return { error: 'We need your name.' };
  if (!phone) return { error: 'That phone number doesn’t look right. Use a Ghana number, e.g. 024 123 4567.' };
  if (b?.email && !validEmail(b.email)) return { error: 'That email doesn’t look right.' };
  if (date <= dateKey(now())) return { error: 'Pick a date from tomorrow onwards.' };
  const { days } = await calendar(env, 60);
  const slot = days.find(d => d.date === date);
  if (slot && slot.state !== 'open') return { error: slot.state === 'event' ? `${slot.name} is on that night. Pick another date.` : 'That date is already taken. Pick another.' };
  const rid = id();
  await setDoc(env, 'private_event_requests', rid, {
    eventType, date, guests, name, phone, instagram: clean(b.instagram, 60).replace(/^@?/, b.instagram ? '@' : ''),
    email: clean(b.email, 120), message: clean(b.message, 500), status: 'NEW', createdAt: now(),
  });
  await sendEmail(env, env.STAFF_NOTIFY_EMAIL || env.BREVO_SENDER_EMAIL, 'New event booking request', [
    `${eventType} · ${date} · ${guests} guests`, `${name} · ${phone}${b.instagram ? ' · ' + clean(b.instagram, 60) : ''}`, clean(b.message, 500),
  ]);
  return { id: rid };
}

// ── Tickets as their holder sees them (the token is the credential) ──
// Several tickets bought together: each person has their own ticket and QR ("Ticket 2 of 3").
// Only the buyer's own ticket (number 1, the one texted to them) lists the others so they can send
// them on; a friend's ticket shows its number but never the rest of the group's links.
async function ticketGroup(env, token, t) {
  const order = t.reference ? (await queryWhere(env, 'orders', [{ field: 'reference', value: t.reference }], { limit: 1 }))[0] : null;
  const ids = order?.fields?.ticketIds || [];
  const no = ids.indexOf(token) + 1;
  const price = ticketPrice(order?.fields);
  if (!no || ids.length < 2) return { no: 1, size: 1, price };
  if (no !== 1) return { no, size: ids.length, price };
  const got = await batchGet(env, ids.slice(1).map(x => `tickets/${x}`));
  const others = ids.slice(1).map((x, i) => {
    const f = foundFields(got, `/tickets/${x}`)?.fields || {};
    return { token: x, no: i + 2, status: f.revoked || f.cancelled ? 'cancelled' : f.status || 'valid' };
  });
  return { no, size: ids.length, others, price };
}
// What one ticket of this order cost, and the promo that lowered it (from the order, so tickets
// bought before this was shown still say so). Only for discounted orders; null otherwise.
function ticketPrice(o) {
  const pr = o?.promo, q = Number(o?.quantity || 0);
  if (!pr || !(q > 0) || !(Number(pr.discountPesewas) > 0)) return null;
  const full = Math.round(Number(pr.fullPesewas || 0) / q), off = Math.round(Number(pr.discountPesewas) / q);
  return { fullPesewas: full, paidPesewas: full - off, savedPesewas: off, promoName: pr.name || 'Promo', promoLabel: pr.label || '' };
}

export async function publicTicket(env, token) {
  const d = await getDoc(env, 'tickets', token);
  if (!d) return null;
  const t = d.fields;
  const [ev, raffles, autoStyle] = await Promise.all([getDoc(env, 'events', t.eventId), queryWhere(env, 'raffles', [{ field: 'eventId', value: t.eventId }]), autoStyleFor(env, t.eventId)]);
  const raffle = raffles.find(x => x.fields.enabled === true && x.fields.public === true);
  const group = await ticketGroup(env, token, t);
  return {
    token, firstName: firstName(t.customerName), type: t.type, admits: Number(t.admitCount || 1),
    ticketNo: group.no, groupSize: group.size, ...(group.others ? { others: group.others } : {}),
    eventId: t.eventId, eventName: ev?.fields?.name || t.eventName || '', eventDate: ev?.fields?.date || t.eventDate || '',
    doors: ev?.fields?.doors || '', venue: t.invite ? (clean(ev?.fields?.venue, 60) && !/^memories/i.test(clean(ev?.fields?.venue, 60)) ? clean(ev.fields.venue, 60) : 'SamRit Hotel, Cape Coast') : ev?.fields?.venue || '', artwork: ev?.fields?.artwork || '',
    ticketStyle: ev?.fields?.ticketStyle || 'auto', ticketColors: cleanTicketColors(ev?.fields?.ticketColors), autoStyle,
    identityLine: t.identityLine || '', displayCode: t.displayCode, status: t.revoked || t.cancelled ? 'cancelled' : t.status,
    inDraw: t.inDraw === true, comp: t.comp === true, ...(group.price ? { price: group.price } : {}),
    ...(t.invite ? { invite: { title: t.invite.title || '', tagline: t.invite.tagline || '', perk: t.invite.perk || '', dress: t.invite.dress || '', style: t.invite.style === 'him' ? 'him' : 'her' }, phoneLast4: t.phoneLast4 || '', ...(t.customerName && t.customerName !== 'Guest' ? { fullName: t.customerName } : {}) } : {}),
    // Every ticket for the night sees who won, never the winning code; only the winner's own ticket is told it won.
    raffle: raffle ? { prize: raffle.fields.prize || '', status: raffle.fields.status, winner: raffle.fields.status === 'drawn' ? { name: raffle.fields.winnerDisplayName || 'Winner' } : null,
      youWon: raffle.fields.status === 'drawn' && !!t.displayCode && raffle.fields.winnerDisplayCode === t.displayCode } : null,
  };
}