// Homepage NFL preview. Reads the live predictor feed (/nfl/data.json, the same file
// the predictor itself uses) only when the section scrolls near view, and shows the
// next upcoming games with the model's current pick. Nothing here is invented: if the
// feed is missing or a field is absent, the card says so or leaves it out.

interface Game {
  game_id: string;
  kickoff: string;
  home_team: string;
  away_team: string;
  home_name?: string;
  away_name?: string;
  venue?: string;
  reasons?: string[];
  prediction?: Pick | null;
  current?: Pick | null;
  final?: Pick | null;
}
interface Pick {
  predicted_winner?: string;
  home_win_probability?: number;
  away_win_probability?: number;
  confidence?: string;
  forecast_type?: string;
}
interface Feed {
  generated_at?: string;
  model_version?: string;
  current_week?: number;
  season?: number;
  upcoming?: Game[];
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export function relativeAge(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'unknown';
  const mins = Math.max(0, Math.round((now - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs} h ago`;
  return `${Math.round(hrs / 24)} days ago`;
}

/** The pick to show: a locked final pick wins, then the hourly current one, then the opening one. */
export function bestPick(g: Game): Pick | null {
  return g.final ?? g.current ?? g.prediction ?? null;
}

export function pickUpcoming(feed: Feed, now = Date.now(), n = 3): Game[] {
  return (feed.upcoming ?? [])
    .filter((g) => Date.parse(g.kickoff) > now - 3 * 3600_000)
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff))
    .slice(0, n);
}

function card(g: Game): string {
  const p = bestPick(g);
  const ph = typeof p?.home_win_probability === 'number' ? p.home_win_probability : null;
  const pa = ph === null ? null : 1 - ph;
  const winner = p?.predicted_winner;
  const kick = new Date(g.kickoff);
  const when = Number.isFinite(kick.getTime())
    ? kick.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : 'Kickoff time unavailable';
  const conf = p?.confidence ? `<span class="conf conf-${esc(p.confidence.replace(/\s+/g, '-'))}">${esc(p.confidence)}</span>` : '';
  const lockLabel = g.final ? 'Locked pick' : 'Current forecast';
  const why = g.reasons?.[0] ? `<p class="why">${esc(g.reasons[0])}</p>` : '';
  const bar = ph === null || pa === null
    ? '<p class="why">Forecast not posted yet.</p>'
    : `<div class="prob">
        <div class="prob-bar" role="img" aria-label="${esc(g.away_team)} ${Math.round(pa * 100)} percent, ${esc(g.home_team)} ${Math.round(ph * 100)} percent">
          <i class="${winner === g.away_team ? 'pick-a' : 'a'}" style="width:${(pa * 100).toFixed(1)}%"></i>
          <i class="${winner === g.home_team ? 'h' : 'pick-h'}" style="width:${(ph * 100).toFixed(1)}%"></i>
        </div>
        <div class="prob-nums"><span>${Math.round(pa * 100)}%</span><span>${Math.round(ph * 100)}%</span></div>
      </div>`;
  return `<a class="match" href="/nfl/#matchups">
    <div class="match-top"><span>${esc(when)}</span><span>${lockLabel} ${conf}</span></div>
    <div class="teams">
      <div class="team${winner === g.away_team ? ' pick' : ''}"><span class="abbr">${esc(g.away_team)}</span><span class="tname">${esc(g.away_name ?? '')}</span></div>
      <span class="at">@</span>
      <div class="team home${winner === g.home_team ? ' pick' : ''}"><span class="abbr">${esc(g.home_team)}</span><span class="tname">${esc(g.home_name ?? '')}</span></div>
    </div>
    ${bar}
    ${why}
  </a>`;
}

async function load(board: HTMLElement): Promise<void> {
  const games = board.querySelector<HTMLElement>('[data-nfl-games]');
  const meta = board.querySelector<HTMLElement>('[data-nfl-meta]');
  if (!games || !meta) return;
  try {
    const res = await fetch('/nfl/data.json', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const feed = (await res.json()) as Feed;
    const list = pickUpcoming(feed);
    const updated = feed.generated_at ? relativeAge(feed.generated_at) : 'unknown';
    const stale = feed.generated_at ? Date.now() - Date.parse(feed.generated_at) > 6 * 3600_000 : true;
    meta.innerHTML = `<span class="dot${stale ? ' stale' : ''}" aria-hidden="true"></span>
      <span>${feed.season ? `${esc(feed.season)} season` : ''}${feed.current_week ? ` &middot; Week ${esc(feed.current_week)}` : ''}</span>
      <span>&middot; Updated ${esc(updated)}</span>
      ${feed.model_version ? `<span class="pill">Model ${esc(feed.model_version)}</span>` : ''}`;
    games.innerHTML = list.length
      ? list.map(card).join('')
      : '<p class="nfl-error">No upcoming games in the feed right now. Check the full predictor for results and the schedule.</p>';
  } catch {
    meta.textContent = '';
    games.innerHTML = '<p class="nfl-error">This week\'s matchups could not be loaded right now. The full NFL Predictor has every game.</p>';
  } finally {
    board.setAttribute('aria-busy', 'false');
  }
}

export function initNflPreview(): void {
  const board = document.querySelector<HTMLElement>('[data-nfl-board]');
  if (!board) return;
  let started = false;
  const go = () => { if (!started) { started = true; void load(board); } };
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); go(); }
    }, { rootMargin: '600px 0px' });
    io.observe(board);
  } else {
    go();
  }
}
