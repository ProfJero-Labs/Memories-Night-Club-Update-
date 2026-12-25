// The door with no signal (owner decision #10 reversed, 9 Dec 2026).
// While there is signal the phone keeps tonight's list (a hash of each ticket, never the ticket
// itself). With no signal a scan or a search is checked against that list, the guest goes in, and the
// admission waits on this phone. When signal is back the phone sends them; a ticket that another
// phone already let in comes back as "used twice" so the door and the manager see it.
const PACK = id => `door-pack:${id}`;
const QUEUE = 'door-queue';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full: the list stays as it was */ } };

export const savedPack = eventId => (eventId ? read(PACK(eventId), null) : null);
export const savedNights = () => Object.keys(localStorage).filter(k => k.startsWith('door-pack:')).map(k => read(k, null)).filter(Boolean);
export function savePack(pack) {
  if (!pack?.eventId) return;
  // Admissions still waiting to send stay "used" on this phone even if the fresh list doesn't know yet.
  const waiting = new Set(queue().filter(q => q.eventId === pack.eventId).map(q => q.h || q.code));
  pack.tickets.forEach(t => { if (waiting.has(t.h) || waiting.has(t.code)) t.used = true; });
  write(PACK(pack.eventId), { ...pack, savedAt: new Date().toISOString() });
}
export const queue = () => read(QUEUE, []);
const setQueue = q => write(QUEUE, q);
// People let in with no ticket while there was no signal: counted on this phone, sent later. Each
// carries its own id, so sending it twice counts it once.
const FREE = 'door-free-queue';
export const freeQueue = () => read(FREE, []);
const setFree = q => write(FREE, q);
export const waitingCount = () => queue().length + freeQueue().length;
export function countOffline(eventId, { reason, count, note }) {
  const id = newId();
  setFree([...freeQueue(), { localId: id, eventId, reason, count, note: note || '', at: new Date().toISOString() }]);
  return id;
}
export function uncountOffline(localId) {
  const q = freeQueue();
  if (!q.some(x => x.localId === localId)) return false;
  setFree(q.filter(x => x.localId !== localId));
  return true;
}

export async function hashToken(token) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token)));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');

// Check one guest against the saved list. Returns the same shape the server's check-in gives,
// plus offline: true and a local id to undo with.
export async function admitOffline(eventId, { token, code }) {
  const pack = savedPack(eventId);
  if (!pack) return { valid: false, code: 'no_list', offline: true };
  const h = token ? await hashToken(token) : null;
  const want = code ? String(code).toUpperCase() : null;
  const t = pack.tickets.find(x => (h && x.h === h) || (want && x.code.toUpperCase() === want));
  if (!t) return { valid: false, code: 'not_listed', offline: true };
  const ticket = { firstName: t.name, type: t.type, admits: t.admits, displayCode: t.code, comp: t.comp, eventName: pack.eventName };
  if (t.off) return { valid: false, code: 'cancelled', offline: true, ticket };
  if (t.used) return { valid: false, code: 'used', offline: true, ticket };
  t.used = true; write(PACK(eventId), pack);
  const id = newId();
  setQueue([...queue(), { id, eventId, h: t.h, code: t.code, at: new Date().toISOString(), name: t.name }]);
  return { valid: true, code: 'ok', offline: true, ticket, localId: id };
}

// Undo before it was sent: the guest is off this phone's list of admissions.
export function undoOffline(localId) {
  const q = queue(), item = q.find(x => x.id === localId);
  if (!item) return false;
  setQueue(q.filter(x => x.id !== localId));
  const pack = savedPack(item.eventId);
  const t = pack?.tickets.find(x => x.h === item.h);
  if (t) { t.used = false; write(PACK(item.eventId), pack); }
  return true;
}

export function searchOffline(eventId, q) {
  const pack = savedPack(eventId); if (!pack) return null;
  const s = String(q || '').trim().toLowerCase(), digits = s.replace(/\D/g, '');
  const code = s.replace(/^mem-?/, '');
  return pack.tickets.filter(t => t.name.toLowerCase().startsWith(s) || (code.length >= 3 && t.code.toLowerCase().replace(/^mem-/, '').startsWith(code))
    || (digits.length >= 4 && t.last4 && digits.endsWith(t.last4)))
    .slice(0, 20)
    .map(t => ({ code: t.code, firstName: t.name, phoneLast4: t.last4, type: t.type, admits: t.admits, comp: t.comp, status: t.off ? 'cancelled' : t.used ? 'used' : 'valid' }));
}

// Send what's waiting, night by night. Returns the guests another phone had already let in.
let sending = false;
export async function sendWaiting(sapi) {
  if (sending || !waitingCount()) return { sent: 0, twice: [] };
  sending = true;
  let sent = 0; const twice = [];
  try {
    const byNight = {};
    for (const q of queue()) (byNight[q.eventId] ||= []).push(q);
    for (const [eventId, items] of Object.entries(byNight)) {
      const { results } = await sapi('/api/door/sync', { method: 'POST', body: { eventId, items: items.map(({ id, h, code, at }) => ({ id, h, code, at })) }, timeout: 20000 });
      const done = new Set(results.map(r => r.id));
      results.filter(r => r.code === 'used').forEach(r => twice.push({ name: r.name || items.find(i => i.id === r.id)?.name || '', code: r.displayCode || items.find(i => i.id === r.id)?.code || '' }));
      sent += done.size;
      setQueue(queue().filter(x => !done.has(x.id)));
    }
    for (const f of freeQueue()) {
      try { await sapi('/api/door/let-in', { method: 'POST', body: f, timeout: 15000 }); sent++; }
      catch (e) { if (e.status === 0) throw e; /* refused (not allowed, night gone): not kept forever */ }
      setFree(freeQueue().filter(x => x.localId !== f.localId));
    }
  } finally { sending = false; }
  return { sent, twice };
}
