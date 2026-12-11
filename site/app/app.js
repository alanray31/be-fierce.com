// Fierce Baller app shell: tabs, subscription pass, picks, install prompt and offline support.
(() => {
  'use strict';
  const API = 'https://yvtuzyenygu6urm4fhutd234oq0hqvxp.lambda-url.us-east-1.on.aws';
  const CHECKOUT = 'https://buy.stripe.com/9B69ALgSCfwxbqyaoMaR201';
  const PORTAL_LOGIN = 'https://billing.stripe.com/p/login/8x228jbyiacd66e68waR200';
  const DAY = 86400000;
  const $ = (s) => document.querySelector(s);
  // Inside the iPhone App Store app, purchases go through Apple (StoreKit) instead of Stripe.
  const NATIVE = !!(window.FBNative && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.fb);
  const post = (m) => { try { window.webkit.messageHandlers.fb.postMessage(m); } catch { /* not in the app */ } };
  let native = { active: false };
  document.documentElement.classList.toggle('native', NATIVE);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- subscription pass ----------
  // {token, status, trial_end, until, checked, pending}. "pending" is a Stripe checkout we could not verify yet.
  const load = () => { try { return JSON.parse(localStorage.getItem('fb.pass') || 'null'); } catch { return null; } };
  let pass = load();
  const save = (p) => { pass = p; if (p) localStorage.setItem('fb.pass', JSON.stringify(p)); else localStorage.removeItem('fb.pass'); render(); };

  const entitled = () => (NATIVE ? !!native.active : !!pass && pass.until > Date.now());
  async function call(path, body) {
    const r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  }
  function fromServer(d) {
    return { token: d.token, status: d.status, trial_end: d.trial_end, cancel: d.cancel_at_period_end,
      until: Date.now() + 3 * DAY, checked: Date.now() };
  }

  async function verifySession(sid) {
    try {
      const { status, data } = await call('/verify', { session_id: sid });
      if (status === 200 && data.active) return save(fromServer(data));
      if (status === 503 || status === 502 || status === 0) throw new Error('later');
      save(null);
    } catch {
      // Stripe sent the visitor back after checkout; honor it while we cannot check, and check again later.
      save({ pending: sid, status: 'trialing', until: Date.now() + 8 * DAY, checked: 0 });
    }
  }

  async function refresh(force) {
    if (!pass || !navigator.onLine) return;
    if (!force && pass.checked && Date.now() - pass.checked < 6 * 3600000) return;
    if (pass.pending) return verifySession(pass.pending);
    try {
      const { status, data } = await call('/status', { token: pass.token });
      if (status === 200) save(data.active ? fromServer(data) : null);
      else if (status === 401) save(null);
    } catch { /* offline or busy: keep the current pass until it runs out */ }
  }

  async function handleReturn() {
    if (NATIVE) { post({ type: 'ready' }); return; }
    const q = new URLSearchParams(location.search);
    const sid = q.get('session_id'), restore = q.get('restore');
    if (sid || restore) history.replaceState(null, '', '/app/' + location.hash);
    if (sid) { await verifySession(sid); toast(entitled() ? 'Your free week has started. Have fun!' : 'We could not confirm that sign-up.'); go('play'); }
    else if (restore) {
      try {
        const { status, data } = await call('/status', { token: restore });
        if (status === 200 && data.active) { save(fromServer(data)); toast('Subscription restored on this phone.'); go('play'); }
        else toast('That link has expired or has no active subscription.');
      } catch { toast('Could not reach the server. Try the link again in a minute.'); }
    } else refresh(false);
  }

  function renderNative() {
    const plan = $('#plan'), card = $('#sub-card'), n = native, price = esc(n.price || '$0.99');
    const days = n.trialDays || 7, left = n.expires ? Math.max(0, Math.ceil((n.expires * 1000 - Date.now()) / DAY)) : null;
    const legal = '<p class="fine">Payment is charged to your Apple Account. The subscription renews automatically each month unless you cancel at least 24 hours before the period ends. Manage or cancel in Settings › Apple Account › Subscriptions. <a href="https://be-fierce.com/app/privacy.html">Privacy Policy</a> · <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">Terms of Use</a></p>';
    if (n.active) {
      plan.textContent = n.trial ? `Free week${left ? ` · ${left} day${left === 1 ? '' : 's'} left` : ''}` : 'Subscribed'; plan.className = 'plan on';
      card.innerHTML = `<h2>${n.trial ? 'Free week active' : 'Subscribed'}</h2>
        <p>${n.trial ? `Your free trial ends in ${left} day${left === 1 ? '' : 's'}. Then ${price} a month${n.willRenew ? '' : ' (renewal is off)'}.` : `${price} a month${n.willRenew ? '' : '. Renewal is off, so access ends when this month does'}.`}</p>
        <button id="manage">Manage subscription</button>${legal}`;
      $('#manage').addEventListener('click', () => post({ type: 'manage' }));
    } else {
      plan.textContent = 'Free practice'; plan.className = 'plan';
      const trial = n.trialEligible !== false;
      card.innerHTML = `<h2>${trial ? `Play full games free for ${days} days` : 'Unlock full games'}</h2>
        <ul class="perks"><li>Four-quarter games on Rookie, Pro and Fierce</li><li>Best scores saved on your phone</li><li>Weekly NFL Predictor picks</li></ul>
        <button id="buy" class="cta" ${n.productLoaded === false ? 'disabled' : ''}>${trial ? `Start ${days}-day free trial` : `Subscribe for ${price}/month`}</button>
        <p class="note">${trial ? `Free for ${days} days, then ${price} a month.` : `${price} a month.`} Cancel any time.</p>
        <button id="restore-apple" class="link">Restore purchases</button>${legal}`;
      $('#buy').addEventListener('click', (e) => { e.target.disabled = true; e.target.textContent = 'Opening App Store…'; post({ type: 'buy' }); });
      $('#restore-apple').addEventListener('click', () => post({ type: 'restore' }));
    }
    if (window.FB && FB.visible && !FB._game.active) FB.title();
  }

  function render() {
    if (NATIVE) return renderNative();
    const plan = $('#plan'), card = $('#sub-card');
    if (entitled()) {
      const trialLeft = pass.trial_end ? Math.ceil((pass.trial_end * 1000 - Date.now()) / DAY) : null;
      const trial = pass.status === 'trialing';
      plan.textContent = trial ? (trialLeft > 0 ? `Free week · ${trialLeft} day${trialLeft === 1 ? '' : 's'} left` : 'Free week') : 'Subscribed';
      plan.className = 'plan on';
      card.innerHTML = `<h2>${trial ? 'Free week active' : 'Subscribed'}</h2>
        <p>${trial ? `Your free week ${trialLeft > 0 ? `ends in ${trialLeft} day${trialLeft === 1 ? '' : 's'}` : 'is active'}. After that it's $0.99 a month unless you cancel.` : 'Thanks for playing! $0.99 a month.'}
        ${pass.cancel ? ' Your subscription is set to end at the close of this period.' : ''}</p>
        ${pass.pending ? '<p class="note">We are still confirming your sign-up with Stripe. You can play now.</p>' : ''}
        <button id="manage">Manage subscription</button>`;
      $('#manage').addEventListener('click', manage);
    } else {
      plan.textContent = 'Free practice'; plan.className = 'plan';
      card.innerHTML = `<h2>Play full games free for a week</h2>
        <ul class="perks"><li>Four-quarter games on Rookie, Pro and Fierce</li><li>Best scores saved on your phone</li><li>Weekly NFL Predictor picks in your pocket</li></ul>
        <a class="cta" href="${CHECKOUT}" rel="noopener">Start free week</a>
        <p class="note">Then $0.99 a month. Cancel any time. A card is needed to start, and you're not charged for 7 days.</p>`;
    }
    if (window.FB && FB.visible && !FB._game.active) FB.title();
  }

  async function manage() {
    if (pass && pass.token) {
      try { const { status, data } = await call('/portal', { token: pass.token }); if (status === 200 && data.url) { location.href = data.url; return; } } catch { /* fall back */ }
    }
    location.href = PORTAL_LOGIN; // Stripe emails a one-time code to the subscriber's address
  }

  $('#restore').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#restore-email').value.trim(), msg = $('#restore-msg');
    msg.textContent = 'Sending…';
    try {
      const { status } = await call('/restore', { email });
      msg.textContent = status === 200 ? 'If that email has a subscription, a sign-in link is on its way. It works for 30 minutes.'
        : status === 503 ? 'Restoring opens soon. You can also use Manage subscription in Stripe.' : 'Something went wrong. Please try again.';
    } catch { msg.textContent = 'You seem to be offline. Try again when connected.'; }
  });

  // ---------- picks ----------
  let picksLoaded = false;
  async function loadPicks() {
    if (picksLoaded) return;
    const list = $('#picks'), meta = $('#picks-meta');
    try {
      const r = await fetch('/nfl/data.json', { cache: 'no-cache' });
      const d = await r.json(); picksLoaded = true;
      const games = (d.upcoming || []).slice().sort((a, b) => a.kickoff.localeCompare(b.kickoff));
      meta.textContent = `Week ${d.current_week} · updated ${new Date(d.generated_at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
      list.innerHTML = games.map((g) => {
        const p = g.final || g.current || g.prediction || {}, win = p.predicted_winner;
        const pct = Math.round((p.win_probability || 0.5) * 100), away = win === g.away_team;
        const ko = new Date(g.kickoff).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
        const score = p.projected_score ? `${g.away_team} ${Math.round(p.projected_score.away)} – ${g.home_team} ${Math.round(p.projected_score.home)}` : '';
        return `<li class="pick-card"><div class="mu"><span class="${away ? 'win' : ''}">${esc(g.away_team)}</span> at <span class="${!away && win ? 'win' : ''}">${esc(g.home_team)}</span><time>${esc(ko)}</time></div>
          <div class="bar" style="--p:${away ? pct : 100 - pct}%"><i></i></div>
          <div class="info">${win ? `<b>${esc(win)} ${pct}%</b>` : '<b>No pick yet</b>'} <span>${esc(p.confidence || '')}</span> ${g.final ? '<em>final</em>' : ''}<small>${esc(score)}</small></div></li>`;
      }).join('') || '<li class="pick-card">No upcoming games right now.</li>';
    } catch { meta.textContent = 'Picks are unavailable offline. Connect and try again.'; }
  }

  // ---------- tabs ----------
  function go(tab) { if (location.hash !== '#' + tab) location.hash = tab; else show(); }
  function show() {
    const tab = (location.hash.slice(1) || 'play').replace(/[^a-z]/g, '');
    const name = ['play', 'picks', 'account'].includes(tab) ? tab : 'play';
    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== 'view-' + name; });
    document.querySelectorAll('[data-tab]').forEach((a) => a.setAttribute('aria-current', a.dataset.tab === name ? 'page' : 'false'));
    if (window.FB) { if (name === 'play') FB.show(); else FB.hide(); }
    if (name === 'picks') loadPicks();
  }
  addEventListener('hashchange', show);

  // ---------- toast ----------
  function toast(text) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = text; t.setAttribute('role', 'status');
    document.body.append(t); setTimeout(() => t.remove(), 4200);
  }

  // ---------- install ----------
  let deferred = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; $('#install-btn').hidden = false; });
  $('#install-btn').addEventListener('click', async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('#install-btn').hidden = true; });
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) $('#install-card').hidden = true;

  // ---------- iPhone Safari: show how to add the app to the home screen ----------
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (ios && !standalone && !NATIVE && !localStorage.getItem('fb.coach')) {
    const c = document.createElement('div'); c.className = 'coach'; c.setAttribute('role', 'note');
    c.innerHTML = '<b>Install Fierce Baller</b><span>Tap <svg viewBox="0 0 24 24" aria-label="Share"><path d="M12 3v12M7 8l5-5 5 5M5 12v8h14v-8"/></svg> then <b>Add to Home Screen</b></span><button aria-label="Dismiss">✕</button>';
    c.querySelector('button').addEventListener('click', () => { localStorage.setItem('fb.coach', '1'); c.remove(); });
    setTimeout(() => document.body.append(c), 2500);
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') addEventListener('load', () => navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {}));
  addEventListener('online', () => refresh(true));

  function nativeUpdate(s) {
    const was = entitled();
    native = s || { active: false };
    if (s && s.outcome === 'purchased') toast(native.trial ? 'Your free week has started. Have fun!' : 'Subscribed. Thanks!');
    if (s && s.outcome === 'pending') toast('Purchase is waiting for approval.');
    if (s && s.outcome === 'failed') toast('The purchase did not go through.');
    if (s && 'restored' in s) toast(s.restored ? 'Subscription restored.' : 'No subscription found for this Apple Account.');
    render();
    if (!was && entitled() && s && (s.outcome === 'purchased' || s.restored)) go('play');
  }

  window.FBApp = { entitled, refresh, nativeUpdate, native: NATIVE, _setPass: (p) => save(p) };
  render();
  handleReturn();
  addEventListener('DOMContentLoaded', show);
  if (document.readyState !== 'loading') setTimeout(show);
})();
