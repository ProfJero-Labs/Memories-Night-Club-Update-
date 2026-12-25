// Door check-in: the QR carries only a verify URL with the ticket token; the scanner sends the
// token here and the ticket is marked used inside a transaction, so a second scan always fails.
import { getDoc, batchGet, commitTx, updateWrite, parseFields, withTransaction, queryWhere, foundFields } from './lib/firestore.js';
import { now, id, firstName, tableCode, normalizePhone } from './lib/util.js';
import { requireRole, uidOf } from './lib/auth.js';
import { releaseHolds } from './gate.js';

export const tokenFrom = raw => {
  const s = String(raw || '').trim();
  try { const u = new URL(s); return u.searchParams.get('token') || ''; } catch { return s; }
};

// Door staff can only admit against a chosen night: no "any night" mode on the server either.
// A ticket is identified by its token (scan / pasted link) or, from door search, by its display
// code within that night, so search results never need to carry the token.
export async function checkin(env, rawToken, user, { eventId, code } = {}) {
  if (!eventId) return { valid: false, code: 'no_event', message: 'PICK TONIGHT’S NIGHT FIRST' };
  let token = tokenFrom(rawToken);
  if (!token && code) {
    const hit = (await queryWhere(env, 'tickets', [{ field: 'eventId', value: String(eventId) }])).find(t => t.fields.displayCode === String(code).toUpperCase());
    if (!hit) return { valid: false, code: 'invalid', message: 'TICKET NOT VALID' };
    token = hit.id;
  }
  if (!/^[0-9A-Za-z_-]{1,100}$/.test(token)) return { valid: false, code: 'invalid', message: 'TICKET NOT VALID' };
  // Organisers may only check in tickets for their own nights.
  let organiserEvents = null;
  if (!requireRole(user, ['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff', 'security'])) {
    if (user?.role !== 'organiser') return { valid: false, code: 'forbidden', message: 'NOT ALLOWED' };
    organiserEvents = true;
  }
  return withTransaction(env, async tx => {
    const f = (await batchGet(env, [`tickets/${token}`], tx)).find(x => x.found)?.found;
    if (!f) return { valid: false, code: 'invalid', message: 'TICKET NOT VALID' };
    const t = parseFields(f.fields);
    const summary = { firstName: firstName(t.customerName), eventName: t.eventName, type: t.type, admits: Number(t.admitCount || 1), displayCode: t.displayCode, comp: t.comp === true, ...(t.invite ? { perk: [t.invite.perk, t.invite.dress].filter(Boolean).join(' · ') } : {}) };
    if (organiserEvents) {
      const ev = await getDoc(env, 'events', t.eventId);
      if (!ev || ev.fields.organiserId !== uidOf(user)) return { valid: false, code: 'forbidden', message: 'NOT YOUR NIGHT', ticket: { eventName: t.eventName } };
    }
    if (eventId && t.eventId !== eventId) return { valid: false, code: 'wrong_night', message: 'WRONG NIGHT', ticket: summary };
    if (t.revoked || t.cancelled) return { valid: false, code: 'cancelled', message: 'TICKET CANCELLED', ticket: summary };
    if (t.status === 'used') return { valid: false, code: 'used', message: 'ALREADY CHECKED IN', ticket: { ...summary, checkedInAt: t.checkedInAt } };
    const when = now(), checkinId = id();
    await commitTx(env, [
      updateWrite(env, 'tickets', token, { ...t, status: 'used', checkedInAt: when, checkedInBy: uidOf(user) }),
      updateWrite(env, 'checkins', checkinId, { ticketId: token, eventId: t.eventId, admits: summary.admits, checkedInAt: when, checkedInBy: uidOf(user) }),
    ], tx);
    return { valid: true, code: 'ok', message: 'ENTRY CONFIRMED', ticket: summary, checkinId };
  });
}

// Undo an admission tapped by mistake (owner decision #6's default): whoever admitted can undo it
// for UNDO_MINUTES; a manager or super admin any time. Nothing is deleted: the check-in keeps who
// undid it and when, the ticket is valid again, and the audit log has the entry.
export const UNDO_MINUTES = 2;
export async function undoCheckin(env, user, checkinId) {
  if (!/^[0-9a-f]{32}$/.test(String(checkinId || ''))) return { error: 'Nothing to undo.', status: 400 };
  const r = await withTransaction(env, async tx => {
    const c = (await batchGet(env, [`checkins/${checkinId}`], tx)).find(x => x.found)?.found;
    if (!c) return { error: 'Nothing to undo.', status: 404 };
    const ci = parseFields(c.fields);
    if (ci.undoneAt) return { error: 'Already undone.', status: 400 };
    const boss = requireRole(user, ['superAdmin', 'director', 'manager']);
    if (!boss && ci.checkedInBy !== uidOf(user)) return { error: 'Only the person who admitted them (or a manager) can undo it.', status: 403 };
    if (!boss && Date.now() - new Date(ci.checkedInAt).getTime() > UNDO_MINUTES * 60e3) return { error: `Undo is only open for ${UNDO_MINUTES} minutes. Ask a manager.`, status: 403 };
    const f = (await batchGet(env, [`tickets/${ci.ticketId}`], tx)).find(x => x.found)?.found;
    if (!f) return { error: 'Nothing to undo.', status: 404 };
    const t = parseFields(f.fields), when = now();
    await commitTx(env, [
      updateWrite(env, 'tickets', ci.ticketId, { ...t, status: 'valid', checkedInAt: null, checkedInBy: null, lastUndoneAt: when }),
      updateWrite(env, 'checkins', checkinId, { ...ci, undoneAt: when, undoneBy: uidOf(user) }),
      updateWrite(env, 'audit_logs', id(), { action: 'CHECKIN_UNDONE', actorUid: uidOf(user), checkinId, eventId: ci.eventId, admittedBy: ci.checkedInBy, admittedAt: ci.checkedInAt, timestamp: when }),
    ], tx);
    return { undone: true, ticket: { firstName: firstName(t.customerName), displayCode: t.displayCode, eventName: t.eventName } };
  });
  return r;
}

// Public check of a ticket's state (what the QR's URL opens on a guest's own phone).
export async function verifyTicket(env, rawToken) {
  const token = tokenFrom(rawToken);
  const d = /^[0-9A-Za-z_-]{1,100}$/.test(token) ? await getDoc(env, 'tickets', token) : null;
  if (!d) return { valid: false, code: 'invalid', message: 'THIS TICKET ISN’T VALID.' };
  const t = d.fields;
  if (t.revoked || t.cancelled) return { valid: false, code: 'cancelled', message: 'THIS TICKET WAS CANCELLED.' };
  if (t.status === 'used') return { valid: false, code: 'used', message: 'THIS TICKET HAS ALREADY BEEN USED.', ticket: { eventName: t.eventName, firstName: firstName(t.customerName), displayCode: t.displayCode } };
  return { valid: true, code: 'ok', message: 'VALID TICKET', ticket: { eventName: t.eventName, firstName: firstName(t.customerName), displayCode: t.displayCode, admits: Number(t.admitCount || 1) } };
}

// Is this staff member allowed to see this night at the door?
async function doorNight(env, user, eventId) {
  const ev = eventId ? await getDoc(env, 'events', String(eventId)) : null;
  if (!ev) return null;
  if (!requireRole(user, ['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff', 'security']) && ev.fields.organiserId !== uidOf(user)) return null;
  return ev;
}

// The real headcount for a night, from the tickets themselves (every phone at the door sees the
// same numbers). admitted/expected count people (a ticket can admit more than one).
export async function doorSummary(env, user, eventId) {
  const ev = await doorNight(env, user, eventId); if (!ev) return { error: 'Not your night.', status: 403 };
  const [all, free] = await Promise.all([queryWhere(env, 'tickets', [{ field: 'eventId', value: ev.id }]), queryWhere(env, 'door_entries', [{ field: 'eventId', value: ev.id }])]);
  const tickets = all.map(t => t.fields).filter(t => !t.revoked && !t.cancelled);
  const heads = list => list.reduce((n, t) => n + Number(t.admitCount || 1), 0);
  // People let in with no ticket (guest list, crew, outside tickets) are in the headcount too.
  const noTicket = free.map(e => e.fields).filter(e => !e.undoneAt).reduce((n, e) => n + Number(e.count || 1), 0);
  return { eventId: ev.id, admitted: heads(tickets.filter(t => t.status === 'used')) + noTicket, expected: heads(tickets), comps: heads(tickets.filter(t => t.comp === true)), noTicket, tickets: tickets.length };
}

// A table booking arriving: found in door search (name, last 4 digits, TBL- code), seated once.
export async function seatTable(env, user, eventId, code) {
  const ev = await doorNight(env, user, eventId); if (!ev) return { valid: false, code: 'forbidden', message: 'NOT YOUR NIGHT' };
  const want = String(code || '').toUpperCase();
  await releaseHolds(env, ev.id);
  const hit = (await queryWhere(env, 'orders', [{ field: 'eventId', value: ev.id }, { field: 'kind', value: 'table' }])).find(o => tableCode(o.id) === want && o.fields.status === 'confirmed');
  if (!hit) return { valid: false, code: 'invalid', message: 'TABLE NOT FOUND' };
  return withTransaction(env, async tx => {
    const got = await batchGet(env, [`orders/${hit.id}`, `table_packages/${hit.fields.packageId}`], tx);
    const o = foundFields(got, `/orders/${hit.id}`).fields, pkg = foundFields(got, `/table_packages/${hit.fields.packageId}`)?.fields || null;
    const summary = { firstName: firstName(o.buyerName), eventName: o.eventName, type: o.packageName || 'Table', displayCode: tableCode(hit.id), table: true, ...(o.reservation ? { note: 'Reserved: they pay at the club' } : {}) };
    if (o.arrivedAt) return { valid: false, code: 'table_used', message: 'TABLE ALREADY SEATED', ticket: { ...summary, checkedInAt: o.arrivedAt } };
    const when = now(), writes = [];
    // Came after their hold ended: seated only if a table of that kind is still free.
    if (o.released) {
      if (pkg && typeof pkg.remaining === 'number') {
        if (pkg.remaining < 1) return { valid: false, code: 'hold_ended', message: 'HOLD ENDED: NO TABLE FREE', ticket: { ...summary, note: 'Their hold ended and the tables have gone. Offer another table, or a ticket.' } };
        writes.push(updateWrite(env, 'table_packages', hit.fields.packageId, { ...pkg, remaining: pkg.remaining - 1 }));
      }
    }
    writes.unshift(updateWrite(env, 'orders', hit.id, { ...o, released: false, arrivedAt: when, arrivedBy: uidOf(user) }));
    await commitTx(env, writes, tx);
    return { valid: true, code: 'seated', message: 'TABLE SEATED', ticket: summary };
  });
}

// Find a guest at the door by first name, ticket code or the last 4 digits of their phone.
// Returns what the door needs to recognise them; never the token or the full phone number.
// Table bookings for the night come back too, marked as tables.
export async function doorSearch(env, user, eventId, q) {
  const ev = await doorNight(env, user, eventId); if (!ev) return { error: 'Not your night.', status: 403 };
  const s = String(q || '').trim().toLowerCase();
  if (s.length < 2) return { results: [] };
  const code = s.replace(/^mem-?/, ''), tcode = s.replace(/^tbl-?/, '');
  // A whole phone number (an invitation is found by the number it was sent to).
  const phone = /^[+\d\s-]{9,16}$/.test(s) ? normalizePhone(s) : null;
  const tables = (await queryWhere(env, 'orders', [{ field: 'eventId', value: ev.id }, { field: 'kind', value: 'table' }]))
    .filter(o => o.fields.status === 'confirmed')
    .filter(o => String(o.fields.buyerName || '').toLowerCase().includes(s) || (/^\d{4}$/.test(s) && String(o.fields.buyerPhone || '').slice(-4) === s)
      || (tcode.length >= 3 && tableCode(o.id).toLowerCase().replace(/^tbl-/, '').startsWith(tcode)))
    .slice(0, 10)
    .map(o => ({ table: true, code: tableCode(o.id), firstName: firstName(o.fields.buyerName), phoneLast4: String(o.fields.buyerPhone || '').slice(-4), type: o.fields.packageName || 'Table', admits: 1, status: o.fields.arrivedAt ? 'used' : 'valid' }));
  const results = (await queryWhere(env, 'tickets', [{ field: 'eventId', value: ev.id }])).map(t => t.fields)
    .filter(t => firstName(t.customerName).toLowerCase().startsWith(s) || String(t.customerName || '').toLowerCase().includes(s)
      || (code.length >= 3 && String(t.displayCode || '').toLowerCase().replace(/^mem-/, '').startsWith(code))
      || (/^\d{4}$/.test(s) && t.phoneLast4 === s) || (phone && t.phone === phone))
    .slice(0, 20)
    .map(t => ({ code: t.displayCode, firstName: firstName(t.customerName), phoneLast4: t.phoneLast4 || '', type: t.type || '', admits: Number(t.admitCount || 1), status: t.revoked || t.cancelled ? 'cancelled' : t.status, comp: t.comp === true, ...(t.invite ? { invite: true, perk: [t.invite.perk, t.invite.dress].filter(Boolean).join(' · ') } : {}) }));
  return { results: [...tables, ...results] };
}

// ── Offline door (reverses owner decision #10, Jeffery 9 Dec 2026) ──
// Signal at the gate is weak. Each door phone downloads tonight's list while it has signal: for
// each ticket a hash of its token (never the token itself, so the list can't be turned into
// tickets), its code, first name, last 4 digits, how many it admits and whether it's used. With no
// signal the phone checks a scan or a search against that list, lets the guest in, and keeps the
// admission. When signal is back it sends them here: each one is marked used exactly as a normal
// scan would be. A ticket already used (another phone, or the same guest twice) comes back as
// "used" so the door and the manager see it. Sending the same admission twice does nothing.
export const tokenHash = async token => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token))))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);

export async function doorPack(env, user, eventId) {
  const ev = await doorNight(env, user, eventId); if (!ev) return { error: 'Not your night.', status: 403 };
  const docs = await queryWhere(env, 'tickets', [{ field: 'eventId', value: ev.id }]);
  const tickets = [];
  for (const d of docs) {
    const t = d.fields;
    tickets.push({ h: await tokenHash(d.id), code: t.displayCode || '', name: firstName(t.customerName), last4: t.phoneLast4 || '', type: t.type || '', admits: Number(t.admitCount || 1), used: t.status === 'used', off: !!(t.revoked || t.cancelled), comp: t.comp === true });
  }
  return { eventId: ev.id, eventName: ev.fields.name || '', at: now(), tickets };
}

export async function doorSync(env, user, eventId, items) {
  const ev = await doorNight(env, user, eventId); if (!ev) return { error: 'Not your night.', status: 403 };
  const list = Array.isArray(items) ? items.slice(0, 500) : [];
  if (!list.length) return { results: [] };
  const docs = await queryWhere(env, 'tickets', [{ field: 'eventId', value: ev.id }]);
  const byHash = new Map(), byCode = new Map();
  for (const d of docs) { byHash.set(await tokenHash(d.id), d.id); if (d.fields.displayCode) byCode.set(String(d.fields.displayCode).toUpperCase(), d.id); }
  const results = [];
  for (const it of list) {
    const lid = String(it?.id || '');
    if (!/^[0-9a-f]{32}$/.test(lid)) { results.push({ id: lid, code: 'invalid' }); continue; }
    const token = byHash.get(String(it.h || '')) || byCode.get(String(it.code || '').toUpperCase());
    if (!token) { results.push({ id: lid, code: 'invalid' }); continue; }
    const at = !Number.isNaN(Date.parse(it.at)) && Date.parse(it.at) <= Date.now() + 60e3 ? new Date(it.at).toISOString() : now();
    const r = await withTransaction(env, async tx => {
      const got = await batchGet(env, [`tickets/${token}`, `checkins/${lid}`], tx);
      if (got.find(x => x.found?.name?.endsWith(`/checkins/${lid}`))) return { id: lid, code: 'ok', again: true };
      const f = got.find(x => x.found?.name?.endsWith(`/tickets/${token}`))?.found;
      if (!f) return { id: lid, code: 'invalid' };
      const t = parseFields(f.fields);
      const who = { name: firstName(t.customerName), displayCode: t.displayCode };
      if (t.revoked || t.cancelled) return { id: lid, code: 'cancelled', ...who };
      if (t.status === 'used') {
        await commitTx(env, [updateWrite(env, 'audit_logs', id(), { action: 'OFFLINE_DOUBLE_ENTRY', actorUid: uidOf(user), ticketId: token, eventId: ev.id, displayCode: t.displayCode, firstCheckedInAt: t.checkedInAt || null, offlineAt: at, timestamp: now() })], tx);
        return { id: lid, code: 'used', ...who, firstAt: t.checkedInAt || null };
      }
      await commitTx(env, [
        updateWrite(env, 'tickets', token, { ...t, status: 'used', checkedInAt: at, checkedInBy: uidOf(user), checkedInOffline: true }),
        updateWrite(env, 'checkins', lid, { ticketId: token, eventId: ev.id, admits: Number(t.admitCount || 1), checkedInAt: at, checkedInBy: uidOf(user), offline: true, syncedAt: now() }),
      ], tx);
      return { id: lid, code: 'ok', ...who };
    });
    results.push(r);
  }
  return { results };
}
