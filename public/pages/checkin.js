// checkin.html (/door): scanner, paste, and search, against one chosen night.
// Built for a dark room, one hand, hundreds of scans: big results, tones, no paragraphs.
import { $, esc, params, shortDate, nightKey } from '../app.js';
import { requireStaff, staffHeader, sapi } from '../staff.js';
import { savedPack, savedNights, savePack, admitOffline, undoOffline, searchOffline, sendWaiting, waitingCount, countOffline, uncountOffline } from '../lib/door-offline.js';
import { ask, sheet, say, busy as busyBtn } from '../lib/ops-ui.js';
const user = await requireStaff(['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff', 'security', 'organiser']);
staffHeader(user, 'Door');
if (['superAdmin', 'director', 'manager', 'eventManager'].includes(user.role)) $('#adminLink').hidden = false;
if (user.role === 'organiser') { $('#adminLink').hidden = false; $('#adminLink').href = 'organiser.html'; $('#adminLink').textContent = 'My nights'; }
$('#goSell').onclick = () => { location.hash = 'sell'; };

// ── The night ──
// ?event= wins; otherwise tonight's night (the night still open, however late it is); otherwise
// staff must choose. Changing night is always a deliberate action.
const ev = $('#ev');
const night = () => ev.value;
try {
  const { events, tonight: open } = await sapi('/api/door/events');
  ev.innerHTML += events.map(e => `<option value="${esc(e.id)}">${esc(shortDate(e.date))} · ${esc(e.name)}</option>`).join('');
  const tonight = events.filter(e => nightKey(e.date) === (open || nightKey()));
  const want = params.get('event');
  if (want && events.some(e => e.id === want)) ev.value = want;
  else if (tonight.length === 1) ev.value = tonight[0].id;
  else { const saved = sessionStorage.getItem('door-event'); if (tonight.some(e => e.id === saved)) ev.value = saved; }
  $('#evHint').textContent = !events.length ? 'No nights to check in yet.' : night() ? '' : 'Choose the night before scanning.';
} catch (e) {
  // No signal: the nights this phone saved a list for can still be checked.
  const saved = savedNights();
  if (e.status === 0 && saved.length) {
    ev.innerHTML += saved.map(p => `<option value="${esc(p.eventId)}">${esc(p.eventName || 'Saved night')} (saved list)</option>`).join('');
    const last = sessionStorage.getItem('door-event'); ev.value = saved.some(p => p.eventId === last) ? last : saved[0].eventId;
    $('#evHint').textContent = '';
  } else $('#evHint').textContent = e.status === 0 ? 'No connection. Reload when you have signal.' : e.message;
}
ev.dispatchEvent(new Event('night-ready'));
ev.onchange = () => { sessionStorage.setItem('door-event', night()); $('#evHint').textContent = ''; $('#hits').innerHTML = ''; summary(); };

// ── Headcount from the server (every phone sees the same numbers) ──
let summaryT;
let packAt = 0, offlineNow = false;
async function summary() {
  clearTimeout(summaryT);
  if (night() && document.visibilityState === 'visible') {
    try {
      const s = await sapi(`/api/door/summary?eventId=${encodeURIComponent(night())}`); $('#inCount').textContent = s.admitted; $('#expCount').textContent = s.expected;
      offlineNow = false;
      await sync();
      // Keep tonight's list fresh on this phone, for when the signal goes.
      if (Date.now() - packAt > 60e3 || savedPack(night())?.eventId !== night()) { savePack(await sapi(`/api/door/pack?eventId=${encodeURIComponent(night())}`)); packAt = Date.now(); }
    } catch (e) { if (e.status === 0) offlineNow = true; /* keep the last numbers; the next poll retries */ }
  }
  offBar();
  summaryT = setTimeout(summary, 15000);
}
// One line that says how the door is working right now.
function offBar() {
  const bar = $('#offBar'); if (!bar) return;
  const p = savedPack(night()), n = waitingCount();
  const t = p?.savedAt ? new Date(p.savedAt).toLocaleTimeString('en-GB', { timeZone: 'Africa/Accra', hour: '2-digit', minute: '2-digit' }) : '';
  if (offlineNow) { bar.hidden = false; bar.className = 'say warn off-bar'; bar.innerHTML = p ? `<b>No signal: still working</b>Checking from the list saved at ${esc(t)}.${n ? ` ${n} waiting to send.` : ''}` : '<b>No signal</b>No saved list on this phone yet. Find guests by name when signal is back.'; }
  else if (n) { bar.hidden = false; bar.className = 'say off-bar'; bar.innerHTML = `<b>Sending ${n}…</b>Guests let in without signal.`; }
  else bar.hidden = true;
}
async function sync() {
  if (!waitingCount()) return;
  const r = await sendWaiting(sapi);
  if (r.twice.length) {
    $('#twice').hidden = false;
    $('#twice').innerHTML = `<b>Used twice</b>${r.twice.map(x => `${esc(x.name)} ${esc(x.code)}`).join(', ')}: let in by another phone too. The manager can see it.`;
    tone(false);
  }
}
window.addEventListener('online', () => summary());
window.addEventListener('offline', () => { offlineNow = true; offBar(); });
summary();

// ── Feedback: tone + vibration ──
let audio;
function tone(ok) {
  try {
    audio ||= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 880 : 220; o.type = ok ? 'sine' : 'square';
    g.gain.setValueAtTime(0.15, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + (ok ? 0.15 : 0.45));
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + (ok ? 0.15 : 0.45));
  } catch { /* no audio: vibration and colour still show it */ }
  navigator.vibrate?.(ok ? 80 : [60, 60, 160]);
}

// ── What counts as a ticket: a raw token, or a verify/ticket link carrying one ──
function parseTicket(raw) {
  const s = String(raw || '').trim();
  let t = s;
  try { const u = new URL(s); if (!/\/(verify|ticket)(\.html)?$/.test(u.pathname)) return null; t = u.searchParams.get('token') || ''; } catch { /* not a URL: a raw token */ }
  return /^[0-9A-Za-z_-]{16,100}$/.test(t) ? t : null;
}

let phoneCount = 0, busy = false;
const RESULT = {
  ok: ['ok', 'Entry confirmed'], used: ['no', 'Already checked in'], invalid: ['no', 'Ticket not valid'], cancelled: ['no', 'Ticket cancelled'],
  wrong_night: ['warn', 'Wrong night'], forbidden: ['no', 'Not your night'], no_event: ['warn', 'Choose the night'],
  not_listed: ['no', 'Not on the list'], no_list: ['warn', 'No signal'],
  seated: ['ok', 'Table seated'], table_used: ['no', 'Table already seated'], hold_ended: ['warn', 'Hold ended: no table free'],
};
function show(r) {
  const [cls, title] = RESULT[r.code] || ['no', r.message || 'Not valid'];
  const t = r.ticket || {};
  $('#out').innerHTML = `<div class="result ${cls}" role="alert">
    ${r.valid && t.admits > 1 ? `<div class="admits">Admits ${t.admits}</div>` : ''}
    <h1 class="display">${esc(title)}</h1>
    ${t.firstName ? `<p style="margin:0;font-size:24px"><strong>${esc(t.firstName)}</strong>${!r.valid && t.admits > 1 ? ` · admits ${t.admits}` : ''}</p>` : ''}
    ${t.eventName ? `<p class="foot-small" style="margin:0">${esc(t.eventName)} · ${esc(t.type || '')} · ${esc(t.displayCode || '')}${t.comp ? ' · comp' : ''}</p>` : ''}
    ${t.note ? `<p style="margin:0"><b>${esc(t.note)}</b></p>` : ''}
    ${r.valid && t.perk ? `<p style="margin:0;font-size:20px"><b>${esc(t.perk)}</b> (invitation)</p>` : ''}
    ${(r.code === 'used' || r.code === 'table_used') && t.checkedInAt ? `<p class="foot-small" style="margin:0">First scanned ${esc(new Date(t.checkedInAt).toLocaleTimeString('en-GB', { timeZone: 'Africa/Accra', hour: '2-digit', minute: '2-digit' }))}</p>` : ''}
    ${r.offline ? `<p class="foot-small" style="margin:0">${r.code === 'not_listed' ? 'Not on this phone’s saved list. If they bought it in the last minutes, wait for signal.' : r.code === 'no_list' ? 'This phone has no saved list. Find them by name when signal is back.' : 'No signal: checked from the saved list. It sends by itself later.'}</p>` : ''}
    ${r.checkinId || r.localId ? '<button type="button" class="sbtn undo" id="undo">Undo · admitted by mistake</button>' : ''}</div>`;
  // Let in without signal by mistake: taken off this phone before it is sent.
  if (r.localId) {
    $('#undo').onclick = () => {
      if (!undoOffline(r.localId)) { $('#undo').textContent = 'Already sent: ask the manager'; return; }
      $('#out').innerHTML = `<div class="result warn" role="alert"><h1 class="display">Admission undone</h1><p style="margin:0">${esc(t.firstName || '')} ${esc(t.displayCode || '')} can be checked again.</p></div>`;
      phoneCount = Math.max(0, phoneCount - (t.admits || 1)); $('#counted').textContent = `This phone: ${phoneCount}`; offBar();
    };
  }
  // Tapped Admit by mistake: undo it while the card is up (the server allows 2 minutes).
  if (r.checkinId) {
    const b = $('#undo'), gone = setTimeout(() => b?.remove(), 120e3);
    b.onclick = async () => {
      b.disabled = true;
      try {
        const u = await sapi('/api/checkin/undo', { method: 'POST', body: { checkinId: r.checkinId } });
        clearTimeout(gone);
        $('#out').innerHTML = `<div class="result warn" role="alert"><h1 class="display">Admission undone</h1><p style="margin:0">${esc(u.ticket?.firstName || '')} ${esc(u.ticket?.displayCode || '')} can be scanned again.</p></div>`;
        phoneCount = Math.max(0, phoneCount - (t.admits || 1)); $('#counted').textContent = `This phone: ${phoneCount}`; summary();
      } catch (e) { b.disabled = false; b.textContent = e.status === 0 ? 'No connection. Try undo again' : e.message; }
    };
  }
}
// A member or staff result: who they are, never a ticket. Verified entries don't change the
// ticket headcount; they're the HR attendance log.
function showMember(r) {
  const m = r.member || {};
  const cls = r.valid ? 'ok' : r.code === 'stale_pass' ? 'warn' : 'no';
  $('#out').innerHTML = `<div class="result ${cls}" role="alert">
    <h1 class="display">${esc(r.message || 'Not valid')}</h1>
    ${m.name ? `<p style="margin:0;font-size:24px"><strong>${esc(m.name)}</strong></p><p class="foot-small" style="margin:0">${esc([m.type === 'staff' ? 'Staff' : 'Member', m.department, m.position, m.staffNo].filter(Boolean).join(' · '))}</p>` : ''}
    ${r.hint ? `<p style="margin:0">${esc(r.hint)}</p>` : ''}
    ${r.reentry && gatePhone ? '<button type="button" class="big" id="mBack">Back in (they showed their app)</button>' : ''}</div>`;
  tone(!!r.valid);
  // Already in tonight and went out: they show their app, and they're let back in (logged, not counted twice).
  const back = $('#mBack');
  if (back) back.onclick = async () => {
    back.disabled = true;
    try { showMember(await sapi('/api/members/door/reentry', { method: 'POST', body: { phone: gatePhone } })); }
    catch (e) { back.disabled = false; e.status === 0 ? offline() : showMember({ valid: false, message: 'Try again', hint: e.message }); }
  };
}
let gatePhone = '';
// Staff and members don't show a QR: they're verified through their app (their number, then the
// code on their phone). An old pass QR scanned by habit points the door there.
function memberPass() {
  showMember({ valid: false, message: 'Use their number', hint: 'Staff and members are checked with the app: type their phone number below and ask for the code on their screen.' });
  $('#memberGate').open = true; $('#mNum').focus();
}
const isMemberPass = raw => /^MP1\./.test(String(raw || '').trim());

const offline = () => { $('#out').innerHTML = '<div class="result offline" role="alert"><h1 class="display">No connection</h1><p style="margin:0">Not checked. Try again when you have signal, or find the guest by name.</p></div>'; navigator.vibrate?.([30, 30, 30]); };

async function admit(body) {
  if (!night()) { show({ code: 'no_event' }); tone(false); ev.focus(); return; }
  if (busy) return;
  busy = true;
  $('#out').innerHTML = '<div class="loading" style="padding:10px 0">Checking…</div>';
  try {
    if (offlineNow && savedPack(night()) && !body.table) throw Object.assign(new Error('offline'), { status: 0 });
    const r = await sapi('/api/checkin', { method: 'POST', body: { ...body, eventId: night() }, timeout: 8000 });
    show(r); tone(r.valid);
    if (r.valid && !r.ticket?.table) { phoneCount += r.ticket?.admits || 1; $('#counted').textContent = `This phone: ${phoneCount}`; summary(); }
  } catch (e) {
    if (e.status === 0 && body.table) offline();
    else if (e.status === 0) {
      // No signal: the saved list decides, and the admission is sent later.
      offlineNow = true;
      const r = await admitOffline(night(), body);
      show(r); tone(r.valid);
      if (r.valid) { phoneCount += r.ticket?.admits || 1; $('#counted').textContent = `This phone: ${phoneCount}`; $('#inCount').textContent = Number($('#inCount').textContent || 0) + (r.ticket?.admits || 1); }
      offBar();
    }
    else { $('#out').innerHTML = `<div class="result no" role="alert"><h1 class="display">Try again</h1><p style="margin:0">${esc(e.message)}</p></div>`; tone(false); }
  }
  busy = false;
}

$('#manual').onsubmit = ev2 => {
  ev2.preventDefault();
  if (isMemberPass($('#code').value)) { $('#code').value = ''; return memberPass(); }
  const t = parseTicket($('#code').value);
  if (!t) { $('#out').innerHTML = '<div class="result no" role="alert"><h1 class="display">That is not a ticket code.</h1></div>'; tone(false); return; }
  $('#code').value = '';
  admit({ token: t });
};

// ── Search ──
function hits(results) {
  $('#hits').innerHTML = results.length ? results.map(r => `<li><span><strong>${esc(r.firstName)}</strong>${r.phoneLast4 ? ` · …${esc(r.phoneLast4)}` : ''}<br><span class="foot-small">${r.table ? 'Table · ' : ''}${esc(r.type)} · ${esc(r.code)}${r.admits > 1 ? ` · admits ${r.admits}` : ''}${r.invite ? ' · invitation' : r.comp ? ' · comp' : ''}</span></span>${r.status === 'valid' ? `<button class="sbtn red" type="button" ${r.table ? 'data-table' : 'data-code'}="${esc(r.code)}">${r.table ? 'Seat' : 'Admit'}</button>` : `<span class="pill ${r.status === 'used' ? 'amber' : 'red'}">${r.status === 'used' ? (r.table ? 'Seated' : 'In') : esc(r.status)}</span>`}</li>`).join('') : '<li>No match for this night.</li>';
  $('#hits').querySelectorAll('[data-code]').forEach(b => b.onclick = () => admit({ code: b.dataset.code }).then(() => $('#search').dispatchEvent(new Event('input'))));
  $('#hits').querySelectorAll('[data-table]').forEach(b => b.onclick = () => admit({ table: b.dataset.table }).then(() => $('#search').dispatchEvent(new Event('input'))));
}
let searchT;
$('#search').oninput = () => {
  clearTimeout(searchT);
  const q = $('#search').value.trim();
  if (q.length < 2 || !night()) { $('#hits').innerHTML = q.length >= 2 ? '<li>Choose the night first.</li>' : ''; return; }
  searchT = setTimeout(async () => {
    try {
      if (offlineNow && savedPack(night())) throw Object.assign(new Error('offline'), { status: 0 });
      hits((await sapi(`/api/door/search?eventId=${encodeURIComponent(night())}&q=${encodeURIComponent(q)}`, { timeout: 8000 })).results);
    } catch (e) {
      const local = e.status === 0 ? searchOffline(night(), q) : null;
      if (local) { offlineNow = true; offBar(); hits(local); }
      else $('#hits').innerHTML = `<li>${e.status === 0 ? 'No connection.' : esc(e.message)}</li>`;
    }
  }, 300);
};

// ── Camera ──
// One code at a time: after a read the result shows, then scanning carries on by itself (the same
// code is ignored for a few seconds). "Scan now" skips the wait. The camera turns off when the page
// is hidden and comes back on by itself when it's shown again; the screen stays awake while scanning.
let stream = null, scanning = false, loopT, resumeT, wasOn = false, lastCode = '', lastAt = 0, wake = null;
function stopCamera() {
  scanning = false; clearTimeout(loopT);
  stream?.getTracks().forEach(t => t.stop()); stream = null;
  $('#video').srcObject = null; $('#frame').hidden = true; $('#torch').hidden = true; $('#next').hidden = true;
  $('#camOff').hidden = false;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { wasOn = !!stream; stopCamera(); }
  else { summary(); if (wasOn) { wasOn = false; $('#start').click(); } }
});
window.addEventListener('pagehide', stopCamera);

let detect;
async function setupDetector(video) {
  if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats?.())?.includes('qr_code')) {
    const bd = new BarcodeDetector({ formats: ['qr_code'] });
    return async () => (await bd.detect(video))[0]?.rawValue;
  }
  await new Promise((res, rej) => { if (window.jsQR) return res(); const s = document.createElement('script'); s.src = 'vendor/jsQR.min.js'; s.onload = res; s.onerror = rej; document.head.append(s); });
  const c = document.createElement('canvas'), ctx = c.getContext('2d', { willReadFrequently: true });
  return async () => { const w = video.videoWidth, h = video.videoHeight; if (!w) return null; const s = Math.min(1, 640 / Math.max(w, h)); c.width = w * s; c.height = h * s; ctx.drawImage(video, 0, 0, c.width, c.height); return window.jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data; };
}
async function loop() {
  if (!scanning) return;
  try {
    const v = await detect();
    if (v && v === lastCode && Date.now() - lastAt < 6000) { loopT = setTimeout(loop, 300); return; }
    if (v) {
      lastCode = v; lastAt = Date.now();
      scanning = false; $('#frame').hidden = true;
      if (isMemberPass(v)) { memberPass(); return; }
      const t = parseTicket(v);
      if (t) await admit({ token: t }); else { $('#out').innerHTML = '<div class="result no" role="alert"><h1 class="display">That is not a ticket code.</h1></div>'; tone(false); }
      // Keep going by itself: long enough to read the result, then the next guest.
      $('#next').hidden = false; $('#next').textContent = 'Scan now';
      clearTimeout(resumeT); resumeT = setTimeout(resume, $('#out .result.ok') ? 2500 : 4000);
      return;
    }
  } catch { /* keep scanning */ }
  loopT = setTimeout(loop, 200);
}
function resume() { clearTimeout(resumeT); if (!stream) return; $('#next').hidden = true; $('#frame').hidden = false; scanning = true; loop(); }
$('#next').onclick = resume;

$('#start').onclick = async () => {
  if (!night()) { show({ code: 'no_event' }); ev.focus(); return; }
  const video = $('#video');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    video.srcObject = stream; await video.play();
  } catch { $('#camOff').innerHTML = '<p>Camera blocked. Allow camera access for this site, or paste the ticket link below.</p>'; return; }
  $('#camOff').hidden = true;
  const track = stream.getVideoTracks()[0];
  if (track?.getCapabilities?.().torch) {
    const btn = $('#torch'); btn.hidden = false;
    btn.onclick = async () => { const on = btn.getAttribute('aria-pressed') !== 'true'; try { await track.applyConstraints({ advanced: [{ torch: on }] }); btn.setAttribute('aria-pressed', String(on)); } catch { btn.hidden = true; } };
  }
  detect ||= await setupDetector(video);
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
  resume();
};

// ── Staff or member at the gate, by phone: a code appears on their app; they read it; the door enters it ──
let mPhone = '';
$('#mPhone').onsubmit = async ev => {
  ev.preventDefault();
  const btn = $('#mPhone button'); btn.disabled = true;
  gatePhone = $('#mNum').value;
  try {
    const r = await sapi('/api/members/door/request-code', { method: 'POST', body: { phone: $('#mNum').value } });
    if (!r.sent) { showMember({ valid: false, ...r }); btn.disabled = false; return; }
    mPhone = $('#mNum').value;
    $('#out').innerHTML = `<div class="result warn" role="status"><h1 class="display">Code on their app</h1><p style="margin:0">Ask ${esc(r.firstName)} (${esc(r.phoneHint)}) to open ${r.staff ? 'their staff dashboard or ' : ''}their Memories Pass and read you the 6-digit gate code.</p></div>`;
    $('#mPhone').hidden = true; $('#mCode').hidden = false; $('#mCodeIn').value = ''; $('#mCodeIn').focus();
  } catch (e) { e.status === 0 ? offline() : showMember({ valid: false, message: 'Try again', hint: e.message }); }
  btn.disabled = false;
};
$('#mCode').onsubmit = async ev => {
  ev.preventDefault();
  try {
    gatePhone = mPhone;
    const r = await sapi('/api/members/door/confirm', { method: 'POST', body: { phone: mPhone, code: $('#mCodeIn').value } });
    showMember(r);
    if (r.valid || r.code !== 'wrong_code') { $('#mCode').hidden = true; $('#mPhone').hidden = false; $('#mNum').value = ''; }
    else { $('#mCodeIn').value = ''; $('#mCodeIn').focus(); }
  } catch (e) { e.status === 0 ? offline() : showMember({ valid: false, message: 'Try again', hint: e.message }); }
};
// Phone dead or no data: let a known member in by name, with a reason (recorded for the manager).
$('#mManual').onclick = async () => {
  const reason = await ask({ title: 'Let them in by name', label: 'Why can’t they use the app? Check their face or ID first.', quick: ['Phone dead', 'No data', 'Forgot phone', 'App won’t open'], send: 'Let them in' });
  if (!reason) return;
  try { showMember(await sapi('/api/members/door/manual', { method: 'POST', body: { phone: mPhone, reason } })); $('#mCode').hidden = true; $('#mPhone').hidden = false; $('#mNum').value = ''; }
  catch (e) { e.status === 0 ? offline() : showMember({ valid: false, message: 'Try again', hint: e.message }); }
};
$('#mCancel').onclick = () => { $('#mCode').hidden = true; $('#mPhone').hidden = false; $('#mNum').focus(); };
// Organisers run their own nights' doors, not the club's staff list.
if (user.role === 'organiser') $('#memberGate').hidden = true;

// ── Let in with no ticket: everyone through the door is counted, paid or not ──
// Guest list, the organiser's guests, artists and crew, and people with a ticket the organiser sold
// outside the system. One tap and a reason; a group in one go. Club staff only: what an organiser
// owes depends on these counts. Works with no signal (sent later, counted once).
const REASONS = [['guestlist', 'Guest list'], ['guest', 'Organiser’s guest'], ['crew', 'Artist, DJ or crew'], ['outside', 'Ticket sold outside the system'], ['other', 'Other']];
if (['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff'].includes(user.role)) $('#letIn').hidden = false;
function bumpIn(n) { phoneCount = Math.max(0, phoneCount + n); $('#counted').textContent = `This phone: ${phoneCount}`; $('#inCount').textContent = Math.max(0, Number($('#inCount').textContent || 0) + n); }
$('#letIn').onclick = () => {
  if (!night()) { show({ code: 'no_event' }); ev.focus(); return; }
  let reason = '', count = 1;
  const { box, close } = sheet(`<h2>Let in, no ticket</h2><p class="lead" style="margin:0">Why are they coming in?</p>
    <div class="reasons" role="group" aria-label="Reason">${REASONS.map(([k, l]) => `<button type="button" class="row-btn" data-r="${k}" aria-pressed="false"><span class="t">${esc(l)}</span></button>`).join('')}</div>
    <div class="sfield" id="liNoteBox" hidden><label for="liNote">Who are they?</label><input id="liNote" maxlength="120" autocomplete="off"></div>
    <div class="stepper" aria-label="How many people"><button type="button" class="sbtn ghost" id="liMinus" aria-label="One less">−</button><b id="liCount">1</b><button type="button" class="sbtn ghost" id="liPlus" aria-label="One more">+</button><span class="foot-small">people</span></div>
    <div id="liMsg"></div><div class="sheet-dock"><button class="big red" id="liGo" type="button" disabled>Count them in</button></div>`, { label: 'Let in, no ticket' });
  const setCount = n => { count = Math.min(20, Math.max(1, n)); $('#liCount', box).textContent = count; };
  $('#liMinus', box).onclick = () => setCount(count - 1);
  $('#liPlus', box).onclick = () => setCount(count + 1);
  box.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
    reason = b.dataset.r;
    box.querySelectorAll('[data-r]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    $('#liNoteBox', box).hidden = reason !== 'other'; if (reason === 'other') $('#liNote', box).focus();
    $('#liGo', box).disabled = false;
  });
  $('#liGo', box).onclick = async () => {
    const note = $('#liNote', box).value.trim();
    if (reason === 'other' && !note) { say($('#liMsg', box), 'Say who they are (a few words).', 'bad'); return; }
    const label = REASONS.find(r => r[0] === reason)[1], body = { eventId: night(), reason, count, note };
    try {
      if (offlineNow) throw Object.assign(new Error('offline'), { status: 0 });
      const r = await busyBtn($('#liGo', box), () => sapi('/api/door/let-in', { method: 'POST', body, timeout: 8000 }), 'Counting…');
      close(); counted({ count, label, entryId: r.entryId }); summary();
    } catch (e) {
      if (e.status !== 0) { say($('#liMsg', box), e.message, 'bad'); return; }
      offlineNow = true; const localId = countOffline(night(), body);
      close(); counted({ count, label, localId }); offBar();
    }
  };
};
function counted({ count, label, entryId, localId }) {
  bumpIn(count); tone(true);
  $('#out').innerHTML = `<div class="result ok" role="alert"><h1 class="display">${count > 1 ? `${count} people` : '1 person'} in</h1><p style="margin:0;font-size:20px">${esc(label)}</p>
    ${localId ? '<p class="foot-small" style="margin:0">No signal: counted on this phone. It sends by itself later.</p>' : ''}
    <button type="button" class="sbtn undo" id="liUndo">Undo · counted by mistake</button></div>`;
  const b = $('#liUndo'), gone = setTimeout(() => b?.remove(), 120e3);
  b.onclick = async () => {
    b.disabled = true;
    try {
      if (localId) { if (!uncountOffline(localId)) { b.textContent = 'Already sent: ask the manager'; return; } offBar(); }
      else await sapi('/api/door/let-in/undo', { method: 'POST', body: { entryId } });
      clearTimeout(gone); bumpIn(-count);
      $('#out').innerHTML = `<div class="result warn" role="alert"><h1 class="display">Count undone</h1><p style="margin:0">${count > 1 ? `${count} people` : '1 person'} taken off.</p></div>`;
      if (!localId) summary();
    } catch (e) { b.disabled = false; b.textContent = e.status === 0 ? 'No connection. Try undo again' : e.message; }
  };
}
