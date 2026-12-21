import { ownAuth, verifySession } from './session.js';
import { envKey, onResetCaches } from './envkey.js';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getDoc } from './firestore.js';

// Who can do what. A person's role is on their staff record (users/{uid}); the sign-in token also
// carries it, for the Firestore and Storage rules. superAdmin also carries admin:true.
//   superAdmin   administrator: all technical control (site, nights, settings, system) and the
//                only role that can make admins
//   director     the club's directors: money and reports (the night's sales, ticket money,
//                refunds, end-of-day reports), plus adding managers and finance
//   manager      the Manager: procurement and purchases, sales, stock and the counts, cash from the
//                staff, customers, approvals, closing the night. No technical areas
//   hrManager    the Human manager: the floor and customers (tables, reviews, complaints) and the
//                people: staff accounts, members, salaries, bonuses, deductions, loans, notices,
//                feedback and performance reviews
//   finance      prices, stock, money, reports and the end-of-day report
//   eventManager the Event manager: ticket money, organiser accounts, the door and gate sales,
//                table service and discounts (the website and the nights are Media's)
//   media        Media: the website and the nights: nights (adding, editing and deleting unsold
//                ones), tickets, table packages, bottles sold online, promos, draws, guest lists
//                (comps), flyers and videos, event requests, Site settings and the website's look,
//                and outside organiser accounts (owner, Dec 2026). Never payment settings, money,
//                the system or staff jobs. Staff on payroll (the Human manager adds them)
//   dj, mc       entertainment: their own page (notices, team messages, pay, feedback)
//   doorStaff    front office: tickets, entry, table bookings and arrivals, customer issues
//   security     entry checks and incidents
//   barManager   the lead bartender: everything a bartender does, plus approving stock (deliveries,
//                counts and corrections), receiving the cash of waiters and bar staff, and the
//                night's accounts (what left the bar vs what was paid, seller by seller)
//   barStaff     bartender: the bar queue, handovers, wastage, the stock count
//   waitStaff    waiters and waitresses: their tables, tabs, rounds and report
//   cashier      money received: cash payments, the cash shift
//   organiser    an outside organiser: their own nights
export const STAFF_ROLES = ['superAdmin', 'director', 'manager', 'hrManager', 'finance', 'eventManager', 'media', 'doorStaff', 'security', 'barManager', 'barStaff', 'waitStaff', 'cashier', 'dj', 'mc', 'organiser'];
export const MANAGERS = ['manager', 'hrManager', 'eventManager'];
export const ADMIN = ['superAdmin'];                                           // site settings, system status
export const CMS = ['superAdmin', 'media'];                                    // the website and the nights: nights, tickets, promos, draws, comps, uploads
export const NIGHTS_VIEW = ['superAdmin', 'director', 'manager', 'hrManager', 'eventManager', 'media', 'finance', 'barManager']; // the nights coming up (read only)
export const TICKET_MONEY = ['superAdmin', 'eventManager'];                    // ticket sales and payments (read); not the director's
export const MONEY = ['superAdmin'];                                           // refunds, pay in bits, SMS, members, attendance (the ticket side; not the director's)
export const DOOR = ['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff', 'security', 'organiser'];
export const STOCK = ['superAdmin', 'director', 'manager', 'finance'];         // products, prices, stock received, reviews
export const REPORTS = ['superAdmin', 'director', 'manager', 'finance'];       // today's sales, staff reports, end of day
export const MEMBERS = ['superAdmin', 'director', ...MANAGERS];                // members, passes and attendance
export const STAFF_ADMIN = ['superAdmin', 'director', 'hrManager', 'eventManager', 'media']; // add, change and remove staff (see canAssign; Media and the Event manager: organisers only)
export const CUSTOMER_CARE = ['superAdmin', 'director', 'manager', 'hrManager']; // customers: payments tonight, top customers, reviews
// Who may give which role: only a super admin makes admins; directors add managers and finance; the
// Human manager adds the staff; the Event manager and Media add outside organisers.
export const HR_ROLES = ['manager', 'eventManager', 'doorStaff', 'security', 'barManager', 'barStaff', 'waitStaff', 'cashier', 'dj', 'mc', 'media'];
export function canAssign(actorRole, role) {
  if (actorRole === 'superAdmin') return STAFF_ROLES.includes(role);
  if (actorRole === 'director') return STAFF_ROLES.includes(role) && role !== 'superAdmin';
  if (actorRole === 'hrManager') return HR_ROLES.includes(role);
  if (actorRole === 'eventManager' || actorRole === 'media') return role === 'organiser';
  return false;
}
// Longer PINs for the roles that control money, stock or staff.
export const pinLength = role => (['superAdmin', 'director', 'manager', 'hrManager', 'finance', 'barManager'].includes(role) ? 6 : 4);

// The staff record is the authority on the role, so a change or removal applies on the very next
// request (a sign-in token lasts up to an hour). Records are cached for a few seconds per Worker.
const recordCache = new Map(); // `${project}|${uid}` → { doc, at }
onResetCaches(() => recordCache.clear());
async function staffRecord(env, uid) {
  const k = `${envKey(env)}|${uid}`, hit = recordCache.get(k);
  if (hit && Date.now() - hit.at < 10000) return hit.doc;
  const doc = await getDoc(env, 'users', uid).catch(() => null);
  recordCache.set(k, { doc, at: Date.now() });
  return doc;
}
export const forgetStaffRecord = (env, uid) => recordCache.delete(`${envKey(env)}|${uid}`);

let jwks;
export async function verifyStaff(req, env) {
  const h = req.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) return null;
  try {
    let payload;
    if (ownAuth(env)) payload = await verifySession(env, h.slice(7));
    else {
      jwks ||= createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
      ({ payload } = await jwtVerify(h.slice(7), jwks, { issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`, audience: env.FIREBASE_PROJECT_ID }));
    }
    const uid = payload.uid || payload.sub;
    const rec = await staffRecord(env, uid);
    if (rec) {
      // Removed, or no staff role on file: no access, whatever the token still says.
      const f = rec.fields, role = f.admin === true ? 'superAdmin' : f.role;
      if (f.removed === true || !STAFF_ROLES.includes(role)) return null;
      // Signed out everywhere (a role change, a removal): tokens made before that moment stop.
      if (ownAuth(env) && f.sessionsFrom && Math.floor(Date.parse(f.sessionsFrom) / 1000) > Number(payload.iat || 0)) return null;
      // More than one job (owner, Dec 2026): a waiter who also works the door, say. The first job
      // opens their screen; every job's permissions apply. Never the admin's by this route.
      const roles = [role, ...extraJobs(f.extraRoles, role)];
      return { ...payload, uid, role, roles, admin: role === 'superAdmin', name: f.name || '', nickname: f.nickname || '', phone: f.phone || '', email: payload.email || f.email || '' };
    }
    // Older accounts without a staff record yet: the token's role.
    if (payload.admin === true || STAFF_ROLES.includes(payload.role)) return { ...payload, uid };
    return null;
  } catch { return null; }
}
export function requireRole(user, roles) { return !!user && (user.admin === true || roles.includes(user.role) || (Array.isArray(user.roles) && user.roles.some(r => roles.includes(r)))); }
// Extra jobs on a staff record: known staff jobs only, never admin or organiser, at most 3.
export const extraJobs = (list, role) => [...new Set((Array.isArray(list) ? list : []).map(String))].filter(r => r !== role && STAFF_ROLES.includes(r) && !['superAdmin', 'organiser'].includes(r)).slice(0, 3);
export const uidOf = user => user?.uid || user?.sub;
