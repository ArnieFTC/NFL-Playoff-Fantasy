import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { syncPlayers } from '../src/sync.js';

test('one missing roster does not block the player list', async (t) => {
  const db = openDb(':memory:');
  for (const id of ['1', '2', '3']) {
    db.prepare(`INSERT INTO teams (season, id, abbr, name, nickname, status) VALUES (2026, ?, ?, ?, ?, 'alive')`)
      .run(id, `T${id}`, `Team ${id}`, `Team ${id}`);
  }
  const athletes = Array.from({ length: 240 }, (_, i) => ({
    athlete: { id: `p${i}`, displayName: `Player ${i}`, teamId: String(1 + (i % 3)), position: { abbreviation: 'WR' } },
    categories: [],
  }));
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('/teams/3/roster')) return new Response('', { status: 404 });
    if (url.includes('/roster')) return Response.json({ athletes: [] }); // everyone was released
    return Response.json({ pagination: { pages: 1 }, categories: [], athletes });
  });
  assert.deepEqual(await syncPlayers(db, 2026, { rosters: true }), ['3']);
  const onTeam = (id) => db.prepare("SELECT COUNT(*) AS n FROM players WHERE team_id = ? AND pos = 'WR'").get(id).n;
  assert.equal(onTeam('3'), 80); // kept from the stats feed
  assert.equal(onTeam('1'), 0); // a roster that did load still wins
});
