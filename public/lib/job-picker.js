// The job picker (owner, Dec 2026): 8 jobs as big pictures instead of a list of 16 job titles.
// A job with more than one kind (Bar: bartender or bar manager) asks which, with plain words.
// "Also works as" gives one person a second job (a waiter who also works the door).
// The 16 jobs underneath, and what each may do, are unchanged; only who you can give is shown.
import { $, $$, esc } from '../app.js';

export const JOBS = [
  ['waiter', '🍽️', 'Waiter', [['waitStaff', 'Waiter / waitress']]],
  ['bar', '🍸', 'Bar', [['barStaff', 'Bartender'], ['barManager', 'Runs the bar (bar manager)']]],
  ['door', '🚪', 'Door', [['doorStaff', 'Front office: tickets and tables'], ['security', 'Security: checks only']]],
  ['cashier', '💵', 'Cashier', [['cashier', 'Cashier']]],
  ['floor', '📋', 'Manager', [['manager', 'Manager: stock, cash, closing the night'], ['hrManager', 'People and pay (HR)'], ['eventManager', 'Events and tickets']]],
  ['finance', '📊', 'Finance', [['finance', 'Finance officer']]],
  ['owner', '👑', 'Owner', [['director', 'Director'], ['superAdmin', 'System admin (technical)']]],
  ['team', '🎧', 'Team', [['dj', 'DJ'], ['mc', 'MC'], ['media', 'Website and nights (media)']]],
  ['organiser', '🎟️', 'Organiser', [['organiser', 'Outside organiser']]],
];
const jobOf = role => JOBS.find(j => j[3].some(([r]) => r === role));
const NO_EXTRA = ['superAdmin', 'organiser'];

// roles: the jobs this person may give ([{ id, name }]). Returns { role(), extras() }.
export function jobPicker(holder, roles, prefix, role = '', extras = []) {
  const can = new Set(roles.map(r => r.id));
  const jobs = JOBS.map(([k, icon, name, kinds]) => [k, icon, name, kinds.filter(([r]) => can.has(r))]).filter(j => j[3].length);
  let job = jobOf(role)?.[0] || (jobs.length === 1 ? jobs[0][0] : '');
  let picked = role || (jobs.length === 1 && jobs[0][3].length === 1 ? jobs[0][3][0][0] : '');
  const also = new Set(extras);
  const nameOf = r => roles.find(x => x.id === r)?.name || r;
  const draw = () => {
    const j = jobs.find(x => x[0] === job);
    const extraOpts = roles.map(r => r.id).filter(r => r !== picked && !NO_EXTRA.includes(r));
    holder.innerHTML = `<input type="hidden" id="${prefix}Role" value="${esc(picked)}">
      <div class="sfield"><span class="lbl">Job</span><div class="job-grid" role="radiogroup" aria-label="Job">${jobs.map(([k, icon, name, kinds]) => `<button type="button" class="job-tile" data-job="${k}" ${kinds.length === 1 ? `data-role="${esc(kinds[0][0])}"` : ''} role="radio" aria-checked="${k === job}"><span class="job-ico" aria-hidden="true">${icon}</span>${esc(name)}</button>`).join('')}</div></div>
      ${j && j[3].length > 1 ? `<div class="sfield"><span class="lbl">Which ${esc(j[2].toLowerCase())} job?</span><div class="job-kinds" role="radiogroup">${j[3].map(([r, label]) => `<button type="button" class="mid kind" data-kind="${esc(r)}" role="radio" aria-checked="${r === picked}">${esc(label)}</button>`).join('')}</div></div>` : ''}
      ${picked && !NO_EXTRA.includes(picked) && extraOpts.length ? `<details class="fold" ${also.size ? 'open' : ''}><summary>Also works as${also.size ? `: ${[...also].map(nameOf).map(esc).join(', ')}` : ' (optional)'}</summary><div class="chips">${extraOpts.map(r => `<button type="button" class="chip" data-extra="${esc(r)}" aria-pressed="${also.has(r)}">${esc(nameOf(r))}</button>`).join('')}</div><span class="hint">One person, more than one job: they can use every job’s screen.</span></details>` : ''}`;
    $$('[data-job]', holder).forEach(b => b.onclick = () => { job = b.dataset.job; const k = jobs.find(x => x[0] === job)[3]; picked = k.length === 1 ? k[0][0] : (k.some(([r]) => r === picked) ? picked : ''); also.delete(picked); draw(); });
    $$('[data-kind]', holder).forEach(b => b.onclick = () => { picked = b.dataset.kind; also.delete(picked); draw(); });
    $$('[data-extra]', holder).forEach(b => b.onclick = () => { const r = b.dataset.extra; also.has(r) ? also.delete(r) : also.add(r); b.setAttribute('aria-pressed', String(also.has(r))); });
  };
  draw();
  return { role: () => picked, extras: () => [...also].filter(r => r !== picked), focus: () => $('.job-tile', holder)?.focus() };
}
