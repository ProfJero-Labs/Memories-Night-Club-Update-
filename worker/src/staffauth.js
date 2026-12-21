// Staff sign in with their phone number and a PIN (4 numbers; 6 for manager, director, finance and
// admin). The Worker checks the PIN and hands back a Firebase custom token, so every staff screen
// keeps using Firebase sign-in and the Worker's usual token check.
//
//   New staff: a manager adds them (name, phone, job). The system picks their starting PIN, texts
//   it to them and shows it to the manager once (in case the text doesn't arrive). They sign in
//   with it straight away and can change it any time (name button → Change my PIN).
//   Forgot PIN: "Text me a new PIN" sends one that works for 30 minutes; the old PIN keeps working
//   until the new one is used (so nobody can lock someone out by asking). Or a manager taps
//   "Send a new PIN".
//   Wrong PINs: 5 in a row locks the PIN for 15 minutes; 10 locks it until a new PIN is sent.
//   Staff are full-time: a session lasts until they sign out, every night.
//
// Staff records: users/{uid}
//   name, phone, email?, role, admin, removed, pinHash, pinSalt, pinSetAt, pinStarter (still the
//   PIN that was texted), pinFails, lockedUntil, pinLocked, tempPinHash, tempPinSalt,
//   tempPinExpires, pinSentAt, lastSignInAt, addedBy, updatedAt
import { hashPin, newSalt } from './lib/pin.js';
import { ownAuth, signSession } from './lib/session.js';
import { getDoc, setDoc, queryWhere, listDocs, signServiceJwt, googleAccessToken } from './lib/firestore.js';
import { now, id, clean, normalizePhone, maskPhone, firstName } from './lib/util.js';
import { requireRole, STAFF_ROLES, STAFF_ADMIN, HR_ROLES, canAssign, pinLength, uidOf, forgetStaffRecord, extraJobs } from './lib/auth.js';
import { sendSms, siteUrl } from './lib/notify.js';
import { securitySignal } from './lib/monitor.js';
import { ensureStaffMember, suspendStaffMember } from './members.js';

const FORBIDDEN = { error: 'You can’t do that with your role.', status: 403 };
export const ROLE_NAMES = { superAdmin: 'System admin', director: 'Director', manager: 'Manager', hrManager: 'Human manager', finance: 'Finance officer', eventManager: 'Event manager', media: 'Media', doorStaff: 'Front office', security: 'Security', barManager: 'Bar manager', barStaff: 'Bartender', waitStaff: 'Waiter / waitress', cashier: 'Cashier', dj: 'DJ', mc: 'MC', organiser: 'Organiser' };
// Teams, for notices and the message board.
export const TEAMS = { managers: 'Managers', bar: 'Bar', floor: 'Floor', door: 'Door and security', entertainment: 'DJs and MCs', office: 'Office' };
export const teamOf = role => ({ superAdmin: 'managers', director: 'managers', manager: 'managers', hrManager: 'managers', eventManager: 'managers', finance: 'office', cashier: 'office', barManager: 'bar', barStaff: 'bar', waitStaff: 'floor', doorStaff: 'door', security: 'door', dj: 'entertainment', mc: 'entertainment', media: 'office' }[role] || '');
const TEMP_PIN_MS = 30 * 60e3, LOCK_MS = 15 * 60e3;
const SIGN_IN_FAIL = 'That phone number and PIN don’t match.';
const audit = (env, user, action, data) => setDoc(env, 'audit_logs', id(), { action, actorUid: uidOf(user) || null, ...data, timestamp: now() });

// ── PINs ──
// (hashPin and newSalt live in lib/pin.js, shared with the set-pin script.)
// A PIN people can remember, but not one anyone would guess first.
export function pinProblem(pin, role) {
  const n = pinLength(role), p = String(pin || '');
  if (!new RegExp(`^\\d{${n}}$`).test(p)) return `Your PIN is ${n} numbers.`;
  if (/^(\d)\1+$/.test(p)) return 'Don’t use the same number for every digit.';
  const up = '01234567890123456789', down = '98765432109876543210';
  if (up.includes(p) || down.includes(p)) return 'Don’t use numbers in a row like 1234.';
  return '';
}
// A starting PIN the system picks: random, and never one pinProblem would refuse.
export function starterPin(role) {
  const n = pinLength(role);
  for (;;) {
    const p = [...crypto.getRandomValues(new Uint32Array(n))].map(x => x % 10).join('');
    if (!pinProblem(p, role)) return p;
  }
}
async function pinFields(pin) { const salt = newSalt(); return { pinSalt: salt, pinHash: await hashPin(pin, salt) }; }
const sameTime = (a, b) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

// ── The Firebase custom token a signed-in staff member's phone exchanges for a session ──
async function customToken(env, uid, role) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const t = Math.floor(Date.now() / 1000);
  return signServiceJwt(env, {
    iss: sa.client_email, sub: sa.client_email, aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: t, exp: t + 3600, uid, claims: { role, admin: role === 'superAdmin' },
  });
}
// Sessions already open on other phones stop when a role changes or someone is removed.
async function revokeSessions(env, uid) {
  if (ownAuth(env)) { // our own tokens: anything made before now stops working
    const rec = await getDoc(env, 'users', uid);
    if (rec) await setDoc(env, 'users', uid, { ...rec.fields, sessionsFrom: now() });
    forgetStaffRecord(env, uid);
    return;
  }
  try {
    const token = await googleAccessToken(env, 'https://www.googleapis.com/auth/identitytoolkit');
    await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/accounts:update`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uid, validSince: String(Math.floor(Date.now() / 1000)) }) });
  } catch { /* a phone-only account that never signed in has no Firebase session to revoke */ }
}

async function staffByPhone(env, phone) {
  const ph = normalizePhone(phone); if (!ph) return null;
  return (await queryWhere(env, 'users', [{ field: 'phone', value: ph }], { limit: 5 })).find(d => d.fields.removed !== true) || null;
}
const roleOfRecord = f => (f.admin === true ? 'superAdmin' : f.role);

// ── Sign in ──
export async function signInWithPin(env, { phone, pin }, ip) {
  const rec = await staffByPhone(env, phone);
  const f = rec?.fields, role = f && roleOfRecord(f);
  if (!rec || !STAFF_ROLES.includes(role)) { await securitySignal(env, 'staff_pin_failed', ip || 'unknown'); return { error: SIGN_IN_FAIL, status: 401 }; }
  const temp = f.tempPinHash && new Date(f.tempPinExpires).getTime() > Date.now();
  if (!f.pinHash && !temp) return { error: 'You don’t have a PIN yet. Tap “First time, or forgot your PIN?” and we’ll text you one.', status: 401, code: 'no_pin' };
  if (f.pinLocked === true && !temp) return { error: 'Your PIN is locked after too many wrong tries. Tap “First time, or forgot your PIN?” for a new one, or ask a manager.', status: 423, code: 'locked' };
  if (f.lockedUntil && new Date(f.lockedUntil).getTime() > Date.now()) return { error: 'Too many wrong PINs. Wait 15 minutes, or ask a manager to send you a new PIN.', status: 423, code: 'locked' };
  const p = String(pin || '');
  const usedTemp = temp && sameTime(await hashPin(p, f.tempPinSalt), f.tempPinHash);
  const ok = usedTemp || (f.pinHash && f.pinLocked !== true && sameTime(await hashPin(p, f.pinSalt), f.pinHash));
  if (!ok) {
    const fails = Number(f.pinFails || 0) + 1;
    await setDoc(env, 'users', rec.id, { ...f, pinFails: fails, lockedUntil: fails >= 5 ? new Date(Date.now() + LOCK_MS).toISOString() : f.lockedUntil || '', pinLocked: fails >= 10 });
    await securitySignal(env, 'staff_pin_failed', ip || 'unknown');
    return { error: fails >= 5 ? 'Too many wrong PINs. Wait 15 minutes, or ask a manager to send you a new PIN.' : SIGN_IN_FAIL, status: 401 };
  }
  // The texted PIN, once used, becomes their PIN.
  const pinNow = usedTemp ? { pinHash: f.tempPinHash, pinSalt: f.tempPinSalt, pinSetAt: now(), pinStarter: true, pinLocked: false, tempPinHash: '', tempPinSalt: '', tempPinExpires: '' } : {};
  await setDoc(env, 'users', rec.id, { ...f, ...pinNow, pinFails: 0, lockedUntil: '', lastSignInAt: now() });
  if (usedTemp) await audit(env, { uid: rec.id }, 'STAFF_PIN_SET', { targetUid: rec.id, how: 'texted' });
  return { token: ownAuth(env) ? await signSession(env, rec.id, role) : await customToken(env, rec.id, role), role, name: f.name || '', ...(ownAuth(env) ? { own: true } : {}) };
}

// "First time, or forgot your PIN?": a new PIN by text to the phone on file, valid 30 minutes. Until
// it's used the old PIN still works, so asking for someone else's can't lock them out. Same reply
// whatever happens, so the page never says which numbers are staff.
const NEUTRAL = { sent: true, message: 'If that number belongs to Memories staff, a new PIN is on its way by text. Sign in with it.' };
export async function sendNewPin(env, { phone }) {
  const rec = await staffByPhone(env, phone);
  if (!rec || !STAFF_ROLES.includes(roleOfRecord(rec.fields))) return NEUTRAL;
  const f = rec.fields;
  if (f.pinSentAt && Date.now() - new Date(f.pinSentAt).getTime() < 60e3) return NEUTRAL; // one text a minute
  const pin = starterPin(roleOfRecord(f)), salt = newSalt();
  await setDoc(env, 'users', rec.id, { ...f, tempPinSalt: salt, tempPinHash: await hashPin(pin, salt), tempPinExpires: new Date(Date.now() + TEMP_PIN_MS).toISOString(), pinSentAt: now() });
  await sendSms(env, f.phone, `MEMORIES STAFF\nYour new PIN: ${pin}\nSign in at ${siteUrl(env, '/login.html')} with your phone number and this PIN within 30 minutes. You can change it after. Don’t share it.${otpLine(env, pin)}`);
  return NEUTRAL;
}

// Signed in: change my own PIN.
export async function changeMyPin(env, user, { current, pin }) {
  const rec = await getDoc(env, 'users', uidOf(user));
  if (!rec) return { error: 'Your staff record wasn’t found. Ask a manager.', status: 404 };
  const f = rec.fields, role = roleOfRecord(f);
  if (f.pinHash && !sameTime(await hashPin(String(current || ''), f.pinSalt), f.pinHash)) return { error: 'Your current PIN isn’t right.' };
  const problem = pinProblem(pin, role); if (problem) return { error: problem };
  const salt = newSalt();
  await setDoc(env, 'users', rec.id, { ...f, pinSalt: salt, pinHash: await hashPin(String(pin), salt), pinSetAt: now(), pinStarter: false, pinFails: 0, lockedUntil: '', pinLocked: false });
  await audit(env, user, 'STAFF_PIN_CHANGED', { targetUid: rec.id });
  return { changed: true };
}

export async function whoAmI(env, user) {
  const rec = await getDoc(env, 'users', uidOf(user));
  const f = rec?.fields || {}, role = user.role;
  const roles = user.roles || [role];
  return { uid: uidOf(user), name: f.name || user.name || '', phoneHint: f.phone ? maskPhone(f.phone) : '', role, roleName: ROLE_NAMES[role] || role, roles, roleNames: roles.map(r => ROLE_NAMES[r] || r), pinLength: pinLength(role), hasPin: !!f.pinHash, pinStarter: f.pinStarter === true, canCollectCash: f.canCollectCash === true || ['cashier', 'manager', 'director', 'superAdmin', 'waitStaff', 'barStaff', 'eventManager'].includes(role), team: teamOf(role) };
}

// ── Managers look after staff ──
// A nickname: the name customers know them by (shown on tips, bills and receipts). Official
// records, pay and reports keep the full name.
const nick = v => clean(v, 30).replace(/[<>"]/g, '');
const staffView = d => {
  const f = d.fields, role = roleOfRecord(f);
  const extra = extraJobs(f.extraRoles, role);
  return { uid: d.id, name: f.name || '', nickname: f.nickname || '', phone: f.phone || '', email: f.email || '', role, roleName: ROLE_NAMES[role] || role, extraRoles: extra, extraNames: extra.map(r => ROLE_NAMES[r] || r), removed: f.removed === true, hasPin: !!f.pinHash, pinStarter: f.pinStarter === true, locked: f.pinLocked === true || (f.lockedUntil && new Date(f.lockedUntil).getTime() > Date.now()), lastSignInAt: f.lastSignInAt || '', canCollectCash: f.canCollectCash === true, ...(role === 'director' ? { sharePct: Number(f.sharePct || 0) } : {}) };
};
export async function listStaffPeople(env, user) {
  if (!requireRole(user, STAFF_ADMIN)) return FORBIDDEN;
  // The Event manager and Media see only the organisers (the accounts that are theirs to look after).
  // The Human manager sees only the staff he looks after (waiters, bar, door, security, cashiers,
  // DJs, MCs): no directors, no shares, nothing of the directors' side.
  const mine = s => (['eventManager', 'media'].includes(user.role) ? s.role === 'organiser' : user.role === 'hrManager' ? HR_ROLES.includes(s.role) : true);
  const all = (await listDocs(env, 'users')).map(staffView).filter(s => !s.removed && STAFF_ROLES.includes(s.role) && mine(s))
    .map(s => (['director', 'superAdmin'].includes(user.role) ? s : (({ sharePct, ...rest }) => rest)(s)));
  return { staff: all.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)), roles: STAFF_ROLES.filter(r => canAssign(user.role, r)).map(r => ({ id: r, name: ROLE_NAMES[r] })) };
}

// The last line lets the phone fill the PIN in by itself on the sign-in page (Android reads a text
// that ends with "@site #code"; an iPhone offers the code above the keyboard).
const otpLine = (env, pin) => { try { const host = new URL(env.PUBLIC_SITE_URL).host; return host ? `\n\n@${host} #${pin}` : ''; } catch { return ''; } };
function pinText(env, name, role, pin, again = false) {
  return `MEMORIES STAFF\nHi ${firstName(name)}, ${again ? 'here is your new PIN' : `you’re on the Memories team as ${ROLE_NAMES[role]}`}.\nSign in at ${siteUrl(env, '/login.html')}\nPhone: your number\nPIN: ${pin}\nYou can change your PIN after signing in (tap your name). Don’t share it.${otpLine(env, pin)}`;
}
// Gives someone a fresh starting PIN (replacing any old one), texts it, and returns it once for
// the manager's screen. The PIN itself is never stored, only its hash.
async function giveStarterPin(env, rec, user, again) {
  const f = rec.fields, role = roleOfRecord(f), pin = starterPin(role);
  await setDoc(env, 'users', rec.id, { ...f, ...(await pinFields(pin)), pinSetAt: now(), pinStarter: true, pinFails: 0, lockedUntil: '', pinLocked: false, tempPinHash: '', tempPinSalt: '', tempPinExpires: '', updatedAt: now() });
  const texted = f.phone ? await sendSms(env, f.phone, pinText(env, f.name, role, pin, again)) : false;
  await audit(env, user, again ? 'STAFF_PIN_RESET' : 'STAFF_PIN_SENT', { targetUid: rec.id });
  return { pin, texted, phoneHint: f.phone ? maskPhone(f.phone) : '', name: f.name || '' };
}

export async function addStaffPerson(env, b, user) {
  if (!requireRole(user, STAFF_ADMIN)) return FORBIDDEN;
  const name = clean(b?.name, 80), phone = normalizePhone(b?.phone), role = String(b?.role || '');
  if (!name) return { error: 'Add their name.' };
  if (!phone) return { error: 'Add their phone number, e.g. 024 123 4567. They sign in with it.' };
  if (!STAFF_ROLES.includes(role)) return { error: 'Pick their job.' };
  if (!canAssign(user.role, role)) return { error: `Your role can’t add a ${ROLE_NAMES[role]}. Ask a director or the system admin.`, status: 403 };
  const extraRoles = extraJobs(b?.extraRoles, role), noExtra = extraRoles.find(r => !canAssign(user.role, r));
  if (noExtra) return { error: `Your role can’t give the ${ROLE_NAMES[noExtra]} job too.`, status: 403 };
  const clash = await staffByPhone(env, phone);
  if (clash) return { error: `${clash.fields.name || clash.fields.email || 'Someone'} already uses that phone number.` };
  const uid = `st${id().slice(0, 24)}`;
  const fields = { name, nickname: nick(b.nickname), phone, email: clean(b.email, 120).toLowerCase(), role, extraRoles, admin: role === 'superAdmin', removed: false, canCollectCash: b.canCollectCash === true && user.role !== 'media', addedBy: uidOf(user), createdAt: now(), updatedAt: now() };
  await setDoc(env, 'users', uid, fields);
  await ensureStaffMember(env, { uid, name, phone, role }, user);
  await audit(env, user, 'STAFF_ADDED', { targetUid: uid, role, name });
  return { uid, ...(await giveStarterPin(env, { id: uid, fields }, user, false)) };
}

export async function updateStaffPerson(env, b, user) {
  if (!requireRole(user, STAFF_ADMIN)) return FORBIDDEN;
  const rec = await getDoc(env, 'users', String(b?.uid || ''));
  if (!rec || rec.fields.removed === true) return { error: 'Staff member not found.', status: 404 };
  const f = rec.fields, oldRole = roleOfRecord(f);
  if (!canAssign(user.role, oldRole)) return { error: `Your role can’t change a ${ROLE_NAMES[oldRole]}.`, status: 403 };
  const role = b.role ? String(b.role) : oldRole;
  if (!STAFF_ROLES.includes(role) || !canAssign(user.role, role)) return { error: `Your role can’t make someone a ${ROLE_NAMES[role] || role}.`, status: 403 };
  if (rec.id === uidOf(user) && role !== oldRole) return { error: 'Ask another manager to change your own job.' };
  const oldExtra = extraJobs(f.extraRoles, oldRole);
  const extraRoles = b.extraRoles === undefined ? extraJobs(oldExtra, role) : extraJobs(b.extraRoles, role);
  const changedExtra = extraRoles.filter(r => !oldExtra.includes(r)).concat(oldExtra.filter(r => !extraRoles.includes(r)));
  const noExtra = changedExtra.find(r => !canAssign(user.role, r));
  if (noExtra) return { error: `Your role can’t give or take away the ${ROLE_NAMES[noExtra]} job.`, status: 403 };
  if (rec.id === uidOf(user) && changedExtra.length) return { error: 'Ask another manager to change your own jobs.' };
  const name = b.name !== undefined ? clean(b.name, 80) : f.name;
  const nickname = b.nickname !== undefined ? nick(b.nickname) : f.nickname || '';
  const phone = b.phone !== undefined ? normalizePhone(b.phone) : f.phone;
  if (!name) return { error: 'Add their name.' };
  if (b.phone !== undefined && !phone) return { error: 'Use a Ghana number, e.g. 024 123 4567.' };
  if (phone && phone !== f.phone) { const clash = await staffByPhone(env, phone); if (clash && clash.id !== rec.id) return { error: `${clash.fields.name || 'Someone'} already uses that phone number.` }; }
  // A director's share of the club (e.g. 35 and 65): set by the system admin only; all directors
  // together can't go over 100.
  let sharePct = f.sharePct ?? null;
  if (b.sharePct !== undefined && b.sharePct !== '' && b.sharePct !== null) {
    if (user.role !== 'superAdmin') return { error: 'Only the system admin sets the directors’ shares.', status: 403 };
    if (role !== 'director') return { error: 'Only a director has a share.' };
    const pct = Number(b.sharePct);
    if (!(pct >= 0 && pct <= 100)) return { error: 'The share is a percentage from 0 to 100.' };
    const others = (await queryWhere(env, 'users', [{ field: 'role', value: 'director' }])).filter(d => d.id !== rec.id && !d.fields.removed).reduce((n, d) => n + Number(d.fields.sharePct || 0), 0);
    if (others + pct > 100) return { error: `The other directors already hold ${others}%. Shares can’t add up to more than 100%.` };
    sharePct = pct;
  }
  // Media looks after organisers, never who handles cash: a cash tick from Media is ignored.
  await setDoc(env, 'users', rec.id, { ...f, name, nickname, phone, role, extraRoles, admin: role === 'superAdmin', canCollectCash: b.canCollectCash === undefined || user.role === 'media' ? f.canCollectCash === true : b.canCollectCash === true, ...(sharePct != null ? { sharePct } : {}), updatedAt: now() });
  forgetStaffRecord(env, rec.id);
  if (role !== oldRole) { await revokeSessions(env, rec.id); await ensureStaffMember(env, { uid: rec.id, name, phone, role }, user); }
  await audit(env, user, 'STAFF_UPDATED', { targetUid: rec.id, from: oldRole, role, name, ...(changedExtra.length ? { extraFrom: oldExtra, extraRoles } : {}) });
  return { uid: rec.id, role };
}

export async function resetStaffPin(env, b, user) {
  if (!requireRole(user, STAFF_ADMIN)) return FORBIDDEN;
  const rec = await getDoc(env, 'users', String(b?.uid || ''));
  if (!rec || rec.fields.removed === true) return { error: 'Staff member not found.', status: 404 };
  const f = rec.fields, role = roleOfRecord(f);
  if (!canAssign(user.role, role)) return { error: `Your role can’t reset a ${ROLE_NAMES[role]}’s PIN.`, status: 403 };
  if (!f.phone) return { error: 'Add their phone number first.' };
  const out = await giveStarterPin(env, rec, user, !!f.pinHash);
  forgetStaffRecord(env, rec.id);
  if (f.pinHash) await revokeSessions(env, rec.id);
  return out;
}

// "Text PINs to everyone": every current staff member with a phone and no PIN yet (e.g. staff
// added before PIN sign-in) gets a starting PIN. Staff who already have a PIN are left alone.
export async function sendStarterPins(env, user) {
  if (!requireRole(user, STAFF_ADMIN)) return FORBIDDEN;
  const sent = [], skipped = [];
  for (const d of await listDocs(env, 'users')) {
    const f = d.fields, role = roleOfRecord(f);
    if (f.removed === true || !STAFF_ROLES.includes(role) || f.pinHash || d.id === uidOf(user)) continue;
    if (!f.phone) { skipped.push({ name: f.name || f.email || d.id, why: 'no phone number' }); continue; }
    if (!canAssign(user.role, role)) { skipped.push({ name: f.name || f.email || d.id, why: `a ${ROLE_NAMES[role]} needs a director` }); continue; }
    sent.push(await giveStarterPin(env, d, user, false));
  }
  return { sent, skipped };
}

export async function removeStaffPerson(env, b, user) {
  if (!requireRole(user, STAFF_ADMIN)) return FORBIDDEN;
  const rec = await getDoc(env, 'users', String(b?.uid || ''));
  if (!rec || rec.fields.removed === true) return { error: 'Staff member not found.', status: 404 };
  const role = roleOfRecord(rec.fields);
  if (rec.id === uidOf(user)) return { error: 'You can’t remove yourself.' };
  if (!canAssign(user.role, role)) return { error: `Your role can’t remove a ${ROLE_NAMES[role]}.`, status: 403 };
  // Kept (marked removed) so their past work still shows who did it; access stops at once.
  await setDoc(env, 'users', rec.id, { ...rec.fields, removed: true, removedAt: now(), removedBy: uidOf(user), pinHash: '', tempPinHash: '', updatedAt: now() });
  forgetStaffRecord(env, rec.id);
  await revokeSessions(env, rec.id);
  await suspendStaffMember(env, rec.id);
  await audit(env, user, 'STAFF_REMOVED', { targetUid: rec.id, role, name: rec.fields.name || rec.fields.email || '' });
  return { removed: true };
}
