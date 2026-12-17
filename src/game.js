// League rules: who can pick what, when lineups lock, and how standings add up.
import { randomInt } from 'node:crypto';
import { transaction } from './db.js';
import { ROUNDS, SCORING, SLOTS, finalPoints, readScoring, scoreStats } from './rules.js';

export class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
const MAX_MEMBERS = 100;
const MAX_LEAGUES = 50;

// ---------- leagues ----------

export function createLeague(db, user, { name, mode, season }) {
  const title = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (title.length < 2 || title.length > 40) throw new GameError('League names need 2 to 40 characters.');
  checkLeagueCount(db, user.id);
  return transaction(db, () => {
    let code;
    do code = newCode(); while (db.prepare('SELECT 1 FROM leagues WHERE code = ?').get(code));
    const { lastInsertRowid: id } = db.prepare(
      'INSERT INTO leagues (name, code, owner_id, season, mode, created) VALUES (?, ?, ?, ?, ?, ?)')
      .run(title, code, user.id, season, mode, Date.now());
    db.prepare('INSERT INTO members VALUES (?, ?, ?)').run(id, user.id, Date.now());
    return Number(id);
  });
}

function checkLeagueCount(db, userId) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM members WHERE user_id = ?').get(userId);
  if (n >= MAX_LEAGUES) throw new GameError(`You can be in up to ${MAX_LEAGUES} leagues.`);
}

export function joinLeague(db, user, code, now = Date.now()) {
  const league = db.prepare('SELECT * FROM leagues WHERE code = ?').get(String(code ?? '').trim().toUpperCase());
  if (!league) throw new GameError('No league has that code. Check it with whoever invited you.', 404);
  if (isMember(db, league.id, user.id)) return league.id;
  if (lockState(db, league, now).locked) {
    throw new GameError(`${league.name} has already started, so it can't take new players.`, 409);
  }
  checkLeagueCount(db, user.id);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM members WHERE league_id = ?').get(league.id);
  if (n >= MAX_MEMBERS) throw new GameError('That league is full.', 409);
  db.prepare('INSERT INTO members VALUES (?, ?, ?)').run(league.id, user.id, now);
  return league.id;
}

export const isMember = (db, leagueId, userId) =>
  Boolean(db.prepare('SELECT 1 FROM members WHERE league_id = ? AND user_id = ?').get(leagueId, userId));

export function getLeague(db, id, userId) {
  const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(id);
  if (!league || !isMember(db, league.id, userId)) throw new GameError("You're not in that league.", 404);
  return league;
}

function requireOwner(league, userId) {
  if (league.owner_id !== userId) throw new GameError('Only the commissioner can do that.', 403);
}

export function removeMember(db, league, actorId, memberId) {
  if (memberId === league.owner_id) throw new GameError("The commissioner can't leave. Delete the league instead.");
  if (actorId !== memberId) requireOwner(league, actorId);
  db.prepare('DELETE FROM members WHERE league_id = ? AND user_id = ?').run(league.id, memberId);
}

export function deleteLeague(db, league, userId) {
  requireOwner(league, userId);
  db.prepare('DELETE FROM leagues WHERE id = ?').run(league.id);
}

/** A league's full scoring: the defaults plus whatever its commissioner changed. */
export const leagueScoring = (league) => ({ ...SCORING, ...JSON.parse(league.scoring ?? '{}') });

/** Frozen at lock, so nobody can move the goalposts once scores are coming in. */
export function saveScoring(db, league, userId, input, now = Date.now()) {
  requireOwner(league, userId);
  if (lockState(db, league, now).locked) throw new GameError('Scoring is locked. The playoffs have started.', 409);
  let changes;
  try {
    changes = readScoring(input);
  } catch (err) {
    throw new GameError(err.message);
  }
  db.prepare('UPDATE leagues SET scoring = ? WHERE id = ?')
    .run(Object.keys(changes).length ? JSON.stringify(changes) : null, league.id);
}

/** Replay leagues: the owner reveals one round at a time. `from` stops a double click skipping a round. */
export function playNextRound(db, league, userId, from) {
  requireOwner(league, userId);
  if (league.mode !== 'replay') throw new GameError('Live leagues follow the real games.');
  if (league.revealed >= 4) throw new GameError('This postseason is over.');
  if (from !== league.revealed) throw new GameError('That round has already been played.', 409);
  db.prepare('UPDATE leagues SET revealed = revealed + 1 WHERE id = ?').run(league.id);
}

// ---------- lock ----------

/** Lineups lock once, for the whole playoffs, when the first wild card game kicks off. */
export function lockState(db, league, now = Date.now()) {
  if (league.mode === 'replay') return { locked: league.revealed > 0, lockAt: null, estimated: false };
  const first = db.prepare(`SELECT kickoff, time_known FROM games
    WHERE season = ? AND round = 1 ORDER BY kickoff, time_known LIMIT 1`).get(league.season);
  if (!first) return { locked: false, lockAt: null, estimated: true };
  const started = db.prepare("SELECT 1 FROM games WHERE season = ? AND state != 'pre'").get(league.season);
  return {
    locked: now >= first.kickoff || Boolean(started),
    lockAt: first.kickoff,
    estimated: !first.time_known,
  };
}

// ---------- lineups ----------

const perGame = (player, scoring) => (player.games
  ? Math.round((scoreStats(JSON.parse(player.season_stats ?? '[]'), scoring).raw / player.games) * 10) / 10 : 0);

/** Everyone on an NFL team. `out` marks players who can't be picked because their team is eliminated. */
export function getPool(db, league) {
  const scoring = leagueScoring(league);
  return db.prepare(`
    SELECT p.id, p.name, p.pos, p.headshot, p.injury, p.games, p.season_stats,
      t.id AS teamId, t.points_against AS allowed, t.status
    FROM players p JOIN teams t ON t.season = p.season AND t.id = p.team_id
    WHERE p.season = ? AND (p.pos = 'DEF' OR p.games > 0 OR p.injury IS NULL)`).all(league.season)
    .map(({ games, season_stats, status, ...p }) => ({
      ...p, ppg: perGame({ games, season_stats }, scoring), out: status === 'out',
    }))
    .sort((a, b) => b.ppg - a.ppg || a.allowed - b.allowed || a.name.localeCompare(b.name));
}

export function saveLineup(db, league, userId, lineup, now = Date.now()) {
  if (!lineup || typeof lineup !== 'object' || Array.isArray(lineup)) throw new GameError('That lineup is not valid.');
  if (lockState(db, league, now).locked) throw new GameError('Lineups are locked. The playoffs have started.', 409);
  const held = new Set(db.prepare('SELECT player_id FROM picks WHERE league_id = ? AND user_id = ?')
    .all(league.id, userId).map((p) => p.player_id));
  const used = new Set();
  const picks = [];
  for (const slot of SLOTS) {
    const playerId = lineup[slot.id];
    if (!playerId) continue;
    const player = db.prepare(`SELECT p.name, p.pos, t.status FROM players p
      LEFT JOIN teams t ON t.season = p.season AND t.id = p.team_id
      WHERE p.season = ? AND p.id = ?`).get(league.season, String(playerId));
    if (!player) throw new GameError('One of those players is not available.');
    if (!slot.eligible.includes(player.pos)) throw new GameError(`${player.name} can't play ${slot.label}.`);
    if (used.has(playerId)) throw new GameError(`${player.name} is already in your lineup.`);
    // A pick whose team has since been knocked out can stay until it's swapped, but can't be added.
    if ((!player.status || player.status === 'out') && !held.has(playerId)) {
      throw new GameError(`${player.name} isn't on a playoff team.`);
    }
    used.add(playerId);
    picks.push([slot.id, playerId]);
  }
  transaction(db, () => {
    db.prepare('DELETE FROM picks WHERE league_id = ? AND user_id = ?').run(league.id, userId);
    const save = db.prepare('INSERT INTO picks VALUES (?, ?, ?, ?)');
    for (const [slot, playerId] of picks) save.run(league.id, userId, slot, playerId);
  });
}

// ---------- scoring ----------

/** Games as this league may see them: replay leagues never learn a result early. */
export function visibleGames(db, league) {
  const games = db.prepare('SELECT * FROM games WHERE season = ? ORDER BY round, kickoff, id').all(league.season);
  return games.map((g) => {
    const game = {
      id: g.id, round: g.round, kickoff: g.kickoff, timeKnown: Boolean(g.time_known), state: g.state,
      detail: g.detail, home: g.home, away: g.away, homeScore: g.home_score, awayScore: g.away_score, winner: g.winner,
    };
    if (league.mode === 'live' || g.round <= league.revealed) return game;
    const hidden = { ...game, state: 'pre', detail: null, homeScore: null, awayScore: null, winner: null };
    return g.round === league.revealed + 1 ? hidden : { ...hidden, home: null, away: null };
  });
}

function leagueContext(db, league) {
  const games = visibleGames(db, league);
  const teams = new Map(db.prepare('SELECT * FROM teams WHERE season = ?').all(league.season).map((t) => [t.id, t]));
  const gameOf = new Map();
  const lostIn = new Map();
  for (const g of games) {
    for (const id of [g.home, g.away]) {
      if (!id) continue;
      gameOf.set(`${id}|${g.round}`, g);
      if (g.winner && g.winner !== id) lostIn.set(id, g.round);
    }
  }
  return { games, teams, gameOf, lostIn, scoring: leagueScoring(league), lastRound: league.mode === 'replay' ? league.revealed : 4 };
}

/**
 * One player's card. Each round has a status:
 *   final / live  points count       dnp  team played, player has no stats
 *   upcoming      still to come      bye  top seed resting in the wild card round
 *   out           team is eliminated
 */
function playerCard(db, league, ctx, playerId) {
  const p = db.prepare('SELECT * FROM players WHERE season = ? AND id = ?').get(league.season, playerId);
  const team = ctx.teams.get(p.team_id);
  const rows = new Map(db.prepare('SELECT round, stats FROM game_stats WHERE season = ? AND player_id = ? AND round <= ?')
    .all(league.season, playerId, ctx.lastRound).map((r) => [r.round, r]));
  const lost = ctx.lostIn.get(p.team_id) ?? Infinity;
  const missed = !team || team.status === 'out';
  const rounds = ROUNDS.map(({ round }) => {
    const game = ctx.gameOf.get(`${p.team_id}|${round}`);
    const row = rows.get(round);
    if (row) {
      const { raw, items } = scoreStats(JSON.parse(row.stats), ctx.scoring);
      return {
        status: game?.state === 'in' ? 'live' : 'final',
        raw, points: finalPoints(raw, round, ctx.scoring), items,
      };
    }
    if (missed || round > lost) return { status: 'out', points: 0 };
    if (game?.state === 'post') return { status: 'dnp', points: 0 };
    if (game?.state === 'in') return { status: 'live', raw: 0, points: 0, items: [] };
    if (round === 1 && team.seed === 1 && team.status === 'in') return { status: 'bye', points: 0 };
    return { status: 'upcoming', points: 0 };
  });
  return {
    id: p.id, name: p.name, pos: p.pos, teamId: p.team_id, headshot: p.headshot, injury: p.injury,
    alive: !missed && lost === Infinity, missed,
    rounds, total: rounds.reduce((sum, r) => sum + r.points, 0),
  };
}

export function getLeagueView(db, league, userId, now = Date.now()) {
  const ctx = leagueContext(db, league);
  const lock = lockState(db, league, now);
  const members = db.prepare(`SELECT u.id, u.username FROM members m JOIN users u ON u.id = m.user_id
    WHERE m.league_id = ? ORDER BY m.joined, u.id`).all(league.id);
  const picks = db.prepare('SELECT user_id, slot, player_id FROM picks WHERE league_id = ?').all(league.id);
  const cards = new Map();
  const card = (id) => {
    if (!cards.has(id)) cards.set(id, playerCard(db, league, ctx, id));
    return cards.get(id);
  };

  const entries = members.map((m) => {
    const mine = picks.filter((p) => p.user_id === m.id);
    const lineup = Object.fromEntries(mine.map((p) => [p.slot, card(p.player_id)]));
    const players = Object.values(lineup);
    return {
      userId: m.id, username: m.username, filled: players.length,
      total: players.reduce((sum, p) => sum + p.total, 0),
      rounds: ROUNDS.map((_, i) => players.reduce((sum, p) => sum + p.rounds[i].points, 0)),
      alive: players.filter((p) => p.alive).length,
      // Nobody sees anyone else's picks until they can't be copied.
      lineup: lock.locked || m.id === userId ? lineup : null,
    };
  });
  if (lock.locked) entries.sort((a, b) => b.total - a.total);
  for (const e of entries) e.rank = lock.locked ? 1 + entries.filter((o) => o.total > e.total).length : null;

  const finished = ctx.games.some((g) => g.round === 4 && g.state === 'post');
  return {
    id: league.id, name: league.name, code: league.code, season: league.season, mode: league.mode,
    scoring: ctx.scoring, ownerId: league.owner_id, revealed: league.revealed, ...lock, finished,
    live: ctx.games.some((g) => g.state === 'in'),
    entries, games: ctx.games,
    teams: Object.fromEntries([...ctx.teams.values()].map((t) => [t.id, {
      abbr: t.abbr, name: t.name, nickname: t.nickname, logo: t.logo, conf: t.conf, seed: t.seed,
      record: t.record, status: t.status, lostIn: ctx.lostIn.get(t.id) ?? null,
    }])),
  };
}

export function listLeagues(db, userId, now = Date.now()) {
  return db.prepare(`SELECT l.* FROM leagues l JOIN members m ON m.league_id = l.id
    WHERE m.user_id = ? ORDER BY m.joined DESC, l.id DESC`).all(userId).map((league) => {
    const view = getLeagueView(db, league, userId, now);
    const me = view.entries.find((e) => e.userId === userId);
    return {
      id: view.id, name: view.name, season: view.season, mode: view.mode, revealed: view.revealed,
      locked: view.locked, lockAt: view.lockAt, estimated: view.estimated, finished: view.finished, live: view.live,
      members: view.entries.length, rank: me.rank, total: me.total, filled: me.filled,
    };
  });
}
