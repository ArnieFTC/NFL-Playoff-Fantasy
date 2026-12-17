import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createApp } from '../src/server.js';
import { currentSeason, reloadIfStatsChanged } from '../src/sync.js';

const LIVE = currentSeason();
const REPLAY = LIVE - 1;
const HOUR = 3_600_000;
const points = (n) => JSON.stringify([{ key: 'extraPoint', label: 'points', n }]);

/**
 * A tiny postseason. Team 1 is the top seed (bye), then wins twice and reaches the Super Bowl.
 * Team 2 wins the wild card game and loses to team 1. Team 3 loses right away. Team 9 missed out.
 */
function seed(db, season, { kickoff, state }) {
  const team = db.prepare(`INSERT INTO teams (season, id, abbr, name, nickname, conf, seed, record, status, points_against)
    VALUES (?, ?, ?, ?, ?, 'AFC', ?, '', ?, 20)`);
  for (const [id, seedNo, status] of [['1', 1, 'in'], ['2', 2, 'in'], ['3', 7, 'in'], ['9', 12, 'out']]) {
    team.run(season, id, `T${id}`, `Team ${id}`, `Team ${id}`, seedNo, status);
  }
  const player = db.prepare(`INSERT INTO players (season, id, name, name_key, pos, team_id, games, season_stats)
    VALUES (?, ?, ?, ?, ?, ?, 10, '[{"key":"reception","n":50}]')`);
  for (const t of ['1', '2', '3', '9']) {
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'K', 'DEF']) player.run(season, `${pos}${t}`, `${pos} ${t}`, `${pos}${t}`, pos, t);
  }
  const game = db.prepare(`INSERT INTO games (season, id, round, kickoff, time_known, home, away, home_score, away_score, state, winner)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`);
  const done = state === 'post';
  [['g1', 1, '2', '3'], ['g2', 2, '1', '2'], ['g3', 3, '1', null], ['g4', 4, '1', null]].forEach(([id, round, home, away], i) => {
    game.run(season, id, round, kickoff + i * 168 * HOUR, home, away, done ? 20 : null, done ? 10 : null, state, done ? home : null);
  });
  if (!done) return;
  const stat = db.prepare('INSERT INTO game_stats VALUES (?, ?, ?, ?, ?, ?)');
  stat.run(season, 'g1', 'QB2', 1, '2', points(20.9));
  stat.run(season, 'g2', 'QB2', 2, '2', points(10.5));
  stat.run(season, 'g2', 'RB1', 2, '1', points(11.9));
  stat.run(season, 'g3', 'RB1', 3, '1', points(7.2));
  stat.run(season, 'g4', 'RB1', 4, '1', points(30.99));
}

async function start(t, { kickoff = Date.now() + 24 * HOUR } = {}) {
  const db = openDb(':memory:');
  seed(db, LIVE, { kickoff, state: 'pre' });
  seed(db, REPLAY, { kickoff: Date.now() - 8000 * HOUR, state: 'post' });
  const app = createApp(db, { loadReplay: async () => {} });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.closeAllConnections(); app.close(); });
  const base = `http://127.0.0.1:${app.address().port}`;

  const client = () => {
    let cookie = '';
    return async (method, path, body, headers = { 'Content-Type': 'application/json' }) => {
      const res = await fetch(`${base}${path}`, {
        method, headers: { ...headers, cookie }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json() };
    };
  };
  const player = async (username) => {
    const call = client();
    assert.equal((await call('POST', '/api/signup', { username, password: 'correct horse' })).status, 200);
    return call;
  };
  return { db, base, client, player };
}

const create = async (call, mode = 'live') =>
  (await call('POST', '/api/leagues', { name: 'Test League', mode, season: REPLAY })).body.id;
const view = async (call, id) => (await call('GET', `/api/leagues/${id}`)).body;
const me = (league, name) => league.entries.find((e) => e.username === name);

test('accounts: sign up, log out, log in, wrong password', async (t) => {
  const { player, client } = await start(t);
  const ann = await player('Ann');
  assert.equal((await ann('GET', '/api/me')).body.user.username, 'Ann');
  await ann('POST', '/api/logout');
  assert.equal((await ann('GET', '/api/me')).body.user, null);
  assert.equal((await ann('POST', '/api/login', { username: 'ANN', password: 'nope nope' })).status, 401);
  assert.equal((await ann('POST', '/api/login', { username: 'ANN', password: 'correct horse' })).status, 200);
  assert.equal((await client()('POST', '/api/signup', { username: 'ann', password: 'correct horse' })).status, 409);
  assert.equal((await client()('POST', '/api/signup', { username: 'bob', password: 'short' })).status, 400);
});

test('password guessing is cut off', async (t) => {
  const { player, client } = await start(t);
  await player('target');
  const guess = client();
  const tries = await Promise.all(Array.from({ length: 12 }, () => guess('POST', '/api/login', { username: 'target', password: 'wrong wrong' })));
  assert.equal(tries.filter((r) => r.status === 401).length, 10);
  assert.equal(tries.filter((r) => r.status === 429).length, 2);
});

test('requests need a login, league membership and JSON', async (t) => {
  const { player, client } = await start(t);
  const ann = await player('ann');
  const eve = await player('eve');
  const id = await create(ann);
  assert.equal((await client()('GET', `/api/leagues/${id}`)).status, 401);
  assert.equal((await eve('GET', `/api/leagues/${id}`)).status, 404);
  assert.equal((await eve('PUT', `/api/leagues/${id}/lineup`, { lineup: {} })).status, 404);
  assert.equal((await ann('DELETE', `/api/leagues/${id}`, {}, { 'Content-Type': 'text/plain' })).status, 415);
});

test('lineup rules', async (t) => {
  const { player } = await start(t);
  const ann = await player('ann');
  const id = await create(ann);
  const save = (lineup) => ann('PUT', `/api/leagues/${id}/lineup`, { lineup });
  assert.equal((await save({ QB: 'QB1', FLEX: 'TE1', RB1: 'RB1', RB2: 'RB2' })).status, 200);
  assert.equal(me(await view(ann, id), 'ann').filled, 4);
  assert.match((await save({ QB: 'RB1' })).body.error, /can't play QB/);
  assert.match((await save({ FLEX: 'QB1' })).body.error, /can't play FLEX/);
  assert.match((await save({ RB1: 'RB1', FLEX: 'RB1' })).body.error, /already in your lineup/);
  assert.match((await save({ QB: 'QB9' })).body.error, /isn't on a playoff team/);
  assert.equal((await save({ QB: 'nobody' })).status, 400);
  // Failed saves changed nothing, and swapping a player between slots works.
  assert.equal(me(await view(ann, id), 'ann').filled, 4);
  assert.equal((await save({ RB1: 'RB2', RB2: 'RB1' })).status, 200);
  assert.equal(me(await view(ann, id), 'ann').lineup.RB1.id, 'RB2');
});

test('a pick whose team misses the playoffs can stay put while other slots change', async (t) => {
  const { db, player } = await start(t);
  const ann = await player('ann');
  const id = await create(ann);
  await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB3' } });
  db.prepare("UPDATE teams SET status = 'out' WHERE season = ? AND id = '3'").run(LIVE);
  assert.equal((await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB3', K: 'K1' } })).status, 200);
  assert.equal(me(await view(ann, id), 'ann').lineup.QB.missed, true);
});

test('lineups stay secret until lock, then freeze', async (t) => {
  const { db, player } = await start(t);
  const ann = await player('ann');
  const bob = await player('bob');
  const id = await create(ann);
  const { code } = await view(ann, id);
  assert.equal((await bob('POST', '/api/join', { code: code.toLowerCase() })).body.id, id);
  await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB2' } });
  const before = me(await view(bob, id), 'ann');
  assert.equal(before.lineup, null);
  assert.equal(before.filled, 1);

  db.prepare('UPDATE games SET kickoff = ? WHERE season = ? AND round = 1').run(Date.now() - 1000, LIVE);
  assert.equal(me(await view(bob, id), 'ann').lineup.QB.id, 'QB2');
  assert.equal((await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: {} })).status, 409);
  const late = await player('late');
  assert.equal((await late('POST', '/api/join', { code })).status, 409);
});

test('replay league: multipliers, byes, elimination and no spoilers', async (t) => {
  const { player } = await start(t);
  const ann = await player('ann');
  const bob = await player('bob');
  const id = await create(ann, 'replay');
  const { code, games } = await view(ann, id);
  assert.ok(games.every((g) => g.state === 'pre' && g.homeScore === null && g.winner === null));
  assert.deepEqual(games.map((g) => g.home), ['2', null, null, null]);
  await bob('POST', '/api/join', { code });
  await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB2', WR1: 'WR3' } });
  await bob('PUT', `/api/leagues/${id}/lineup`, { lineup: { RB1: 'RB1' } });

  const next = (call, from) => call('POST', `/api/leagues/${id}/next-round`, { from });
  assert.equal((await next(bob, 0)).status, 403);
  await next(ann, 0);
  assert.equal((await next(ann, 0)).status, 409); // double click
  let league = await view(bob, id);
  assert.equal(me(league, 'ann').total, 20);
  assert.deepEqual(me(league, 'ann').lineup.WR1.rounds.map((r) => r.status), ['dnp', 'out', 'out', 'out']);
  assert.deepEqual(me(league, 'bob').lineup.RB1.rounds.map((r) => r.status), ['bye', 'upcoming', 'upcoming', 'upcoming']);

  await next(ann, 1);
  league = await view(bob, id);
  assert.equal(me(league, 'ann').total, 20 + 21);
  assert.equal(me(league, 'ann').alive, 0);
  assert.equal(me(league, 'bob').total, 23);

  await next(ann, 2);
  await next(ann, 3);
  league = await view(bob, id);
  assert.deepEqual(me(league, 'bob').rounds, [0, 23, 21, 123]);
  assert.equal(me(league, 'bob').rank, 1);
  assert.equal(league.finished, true);
  assert.equal((await next(ann, 4)).status, 400);
});

test('live league: points count while the game is still on', async (t) => {
  const { db, player } = await start(t);
  const ann = await player('ann');
  const id = await create(ann);
  await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB2', K: 'K3' } });
  db.prepare("UPDATE games SET state = 'in', home_score = 7, away_score = 0 WHERE season = ? AND id = 'g1'").run(LIVE);
  db.prepare('INSERT INTO game_stats VALUES (?, ?, ?, ?, ?, ?)').run(LIVE, 'g1', 'QB2', 1, '2', points(8.7));
  const league = await view(ann, id);
  assert.equal(league.live, true);
  assert.equal(league.locked, true); // a game under way locks lineups even before the listed kickoff
  const { lineup, total } = me(league, 'ann');
  assert.equal(total, 8);
  assert.equal(lineup.QB.rounds[0].status, 'live');
  assert.equal(lineup.K.rounds[0].status, 'live');
});

test('changing the scoring code rescores games but keeps lineups', async (t) => {
  const { db, player } = await start(t);
  const ann = await player('ann');
  const id = await create(ann, 'replay');
  await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB2' } });
  assert.equal(reloadIfStatsChanged(db), true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_stats').get().n, 0);
  assert.equal(me(await view(ann, id), 'ann').filled, 1);
  assert.equal(reloadIfStatsChanged(db), false);
});

test('the commissioner can change scoring until lock, for their league only', async (t) => {
  const { player } = await start(t);
  const ann = await player('ann');
  const bob = await player('bob');
  const id = await create(ann, 'replay');
  const other = await create(ann, 'replay');
  await bob('POST', '/api/join', { code: (await view(ann, id)).code });
  await ann('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB2' } });
  const save = (call, scoring) => call('PUT', `/api/leagues/${id}/scoring`, { scoring });

  assert.equal((await save(bob, { extraPoint: 99 })).status, 403);
  assert.equal((await save(ann, { extraPoint: 'lots' })).status, 400);
  assert.equal((await save(ann, { extraPoint: 2, round1: 3, reception: 0.5 })).status, 200);
  assert.equal((await view(bob, id)).scoring.round1, 3);
  assert.equal((await view(ann, other)).scoring.round1, 1);
  const average = async (league) => (await ann('GET', `/api/leagues/${league}/pool`)).body.find((p) => p.id === 'WR1').ppg;
  assert.equal(await average(id), 2.5);
  assert.equal(await average(other), 5);

  await ann('POST', `/api/leagues/${id}/next-round`, { from: 0 });
  assert.equal(me(await view(ann, id), 'ann').total, 125); // 20.9 x 2 x 3 = 125.4
  assert.equal((await save(ann, { extraPoint: 50 })).status, 409);
});

test('eliminated players are listed but marked', async (t) => {
  const { player } = await start(t);
  const ann = await player('ann');
  const { body: pool } = await ann('GET', `/api/leagues/${await create(ann)}/pool`);
  assert.equal(pool.find((p) => p.id === 'RB9').out, true);
  assert.equal(pool.find((p) => p.id === 'RB1').out, false);
});

test('leaving, removing and deleting', async (t) => {
  const { player } = await start(t);
  const ann = await player('ann');
  const bob = await player('bob');
  const id = await create(ann);
  const { code, entries } = await view(ann, id);
  await bob('POST', '/api/join', { code });
  const bobId = me(await view(bob, id), 'bob').userId;
  await bob('PUT', `/api/leagues/${id}/lineup`, { lineup: { QB: 'QB1' } });
  assert.equal((await bob('DELETE', `/api/leagues/${id}/members/${entries[0].userId}`)).status, 400);
  assert.equal((await bob('DELETE', `/api/leagues/${id}`)).status, 403);
  assert.equal((await ann('DELETE', `/api/leagues/${id}/members/${bobId}`)).status, 200);
  assert.equal((await bob('GET', `/api/leagues/${id}`)).status, 404);
  await bob('POST', '/api/join', { code });
  assert.equal(me(await view(bob, id), 'bob').filled, 0);
  assert.equal((await ann('DELETE', `/api/leagues/${id}`)).status, 200);
  assert.deepEqual((await bob('GET', '/api/me')).body.leagues, []);
});

test('only public files are served', async (t) => {
  const { base } = await start(t);
  assert.match(await (await fetch(`${base}/join/ABC123`)).text(), /<div id="app">/);
  const escape = await fetch(`${base}/..%2fsrc%2fserver.js`);
  assert.doesNotMatch(await escape.text(), /createServer/);
});
