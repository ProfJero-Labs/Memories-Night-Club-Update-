// Twi words under the main buttons, for staff who read Twi more easily than English. Off unless
// the person turns it on from their name menu ("Twi words on buttons"); kept on that phone.
// Short, common words only. A Twi speaker at the club should check them; change any line here.
const WORDS = [
  [/^cash\b/i, 'Sika'],
  [/^momo\b/i, 'MoMo'],
  [/^send order|^send to (the )?bar|^send\b|^customer pays/i, 'Fa kɔ'],
  [/^add drinks?\b/i, 'Fa nsã ka ho'],
  [/^close tab|^close the night/i, 'Tua ka'],
  [/handed to/i, 'Mede ama no'],
  [/^new tab/i, 'Foforɔ'],
  [/^quick sale/i, 'Tɔn ntɛm'],
  [/^admit\b|^seat\b/i, 'Kɔ mu'],
  [/^yes\b/i, 'Aane'],
  [/^no\b|^cancel\b/i, 'Daabi'],
  [/^done\b|^save\b|^confirm/i, 'Awie'],
  [/^undo\b/i, 'San yɛ'],
  [/^back\b|^← back/i, 'San kɔ'],
  [/can.t make it/i, 'Entumi'],
];
export const twiOn = () => { try { return localStorage.getItem('mem-twi') === 'on'; } catch { return false; } };
export function setTwi(on) { try { localStorage.setItem('mem-twi', on ? 'on' : 'off'); } catch { /* private mode */ } }

function label(btn) {
  if (btn.closest('.acct-menu')) return;
  const old = btn.querySelector(':scope > small.twi');
  const text = [...btn.childNodes].filter(n => n !== old).map(n => n.textContent).join(' ').replace(/\s+/g, ' ').trim().replace(/^[^\p{L}←]+/u, '');
  if (btn.dataset.twiSrc === text) return; // already done for this wording
  btn.dataset.twiSrc = text;
  const hit = WORDS.find(([re]) => re.test(text));
  if (old && old.textContent === hit?.[1]) return;
  old?.remove();
  if (hit && hit[1].toLowerCase() !== text.split(' ')[0].toLowerCase()) btn.insertAdjacentHTML('beforeend', `<small class="twi" lang="tw">${hit[1]}</small>`);
}
// Watches the page: buttons drawn later get their word too.
export function startTwi(root = document.body) {
  if (!twiOn()) return;
  document.body.classList.add('twi-on');
  const run = () => root.querySelectorAll('button.big, button.mid, button.sbtn, .bnav [data-k], button[data-act], button[data-a]').forEach(label);
  run();
  new MutationObserver(() => run()).observe(root, { childList: true, subtree: true, characterData: true });
}
