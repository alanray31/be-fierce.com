import { describe, expect, it } from 'vitest';
import { bestPick, pickUpcoming, relativeAge } from '../../src/home/nfl-preview';

describe('homepage NFL preview', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const g = (id: string, kickoff: string, extra = {}) => ({ game_id: id, kickoff, home_team: 'NE', away_team: 'MIN', ...extra });

  it('shows the next games in kickoff order and skips old ones', () => {
    const feed = { upcoming: [g('c', '2026-12-12T18:00:00Z'), g('old', '2026-12-09T18:00:00Z'), g('a', '2026-12-10T18:00:00Z'), g('b', '2026-12-11T01:00:00Z'), g('d', '2026-12-13T18:00:00Z')] };
    expect(pickUpcoming(feed, now).map((x) => x.game_id)).toEqual(['a', 'b', 'c']);
    expect(pickUpcoming({}, now)).toEqual([]);
  });

  it('prefers the locked final pick, then the current forecast, then the opening pick', () => {
    const opening = { predicted_winner: 'NE' }, current = { predicted_winner: 'MIN' }, final = { predicted_winner: 'NE', confidence: 'Solid' };
    expect(bestPick(g('x', '', { prediction: opening, current, final }))).toBe(final);
    expect(bestPick(g('x', '', { prediction: opening, current, final: null }))).toBe(current);
    expect(bestPick(g('x', '', { prediction: opening }))).toBe(opening);
    expect(bestPick(g('x', ''))).toBeNull();
  });

  it('describes feed age honestly', () => {
    expect(relativeAge('2026-12-10T11:59:40Z', now)).toBe('just now');
    expect(relativeAge('2026-12-10T11:20:00Z', now)).toBe('40 min ago');
    expect(relativeAge('2026-12-10T06:00:00Z', now)).toBe('6 h ago');
    expect(relativeAge('2026-12-05T12:00:00Z', now)).toBe('5 days ago');
    expect(relativeAge('not a date', now)).toBe('unknown');
  });
});
