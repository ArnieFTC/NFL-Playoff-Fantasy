// Pulls teams, players, schedule and box scores from ESPN's public JSON endpoints.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import tls from 'node:tls';
import { transaction } from './db.js';
import { normalizeName, scoreGame } from './boxscore.js';
import { SCORING as S, sumItems } from './rules.js';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
const STANDINGS = 'https://site.api.espn.com/apis/v2/sports/football/nfl/standings';
const ATHLETES = 'https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/statistics/byathlete';

// Antivirus and office networks often re-sign HTTPS with a certificate only the computer trusts.
tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const POSITIONS = { QB: 'QB', RB: 'RB', FB: 'RB', HB: 'RB', WR: 'WR', TE: 'TE', PK: 'K', K: 'K' };
const PRO_BOWL_SQUADS = ['31', '32'];

async function getJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`Could not load ${url.split('?')[0]}: ${lastError.cause?.message ?? lastError.message}`);
}

/** A season is named for the year it kicks off; January to July belong to the previous one. */
export function currentSeason(now = new Date()) {
  if (process.env.SEASON) return Number(process.env.SEASON);
  return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
}

// ---------- schedule ----------

export async function syncGames(db, season) {
  const boards = await Promise.all([1, 2, 3, 4, 5].map((week) =>
    getJson(`${SITE}/scoreboard?seasontype=3&week=${week}&dates=${season}`)));
  const games = new Map();
  boards.forEach((board, i) => {
    for (const event of board.events ?? []) {
      if (event.season?.year !== season || event.season?.type !== 3) continue;
      const comp = event.competitions[0];
      const home = comp.competitors.find((c) => c.homeAway === 'home');
      const away = comp.competitors.find((c) => c.homeAway === 'away');
      if (!home || !away) continue;
      const title = `${event.name} ${comp.notes?.[0]?.headline ?? ''}`;
      if (/pro bowl/i.test(title) || PRO_BOWL_SQUADS.includes(home.team.id)) continue;
      const teamId = (c) => (c && Number(c.team.id) > 0 ? c.team.id : null); // "TBD" has a negative id
      const state = event.status.type.state;
      games.set(event.id, {
        round: Math.min(i + 1, 4), // the Super Bowl is week 4 or 5 depending on the Pro Bowl
        kickoff: Date.parse(event.date),
        timeKnown: comp.timeValid === false ? 0 : 1,
        home: teamId(home),
        away: teamId(away),
        homeScore: state === 'pre' ? null : Number(home.score),
        awayScore: state === 'pre' ? null : Number(away.score),
        state,
        detail: event.status.type.shortDetail ?? null,
        winner: state === 'post' ? teamId(comp.competitors.find((c) => c.winner)) : null,
      });
    }
  });
  if (!games.size) return;
  transaction(db, () => {
    // Placeholder games can be replaced by ones with new ids once matchups are known.
    for (const { id } of db.prepare("SELECT id FROM games WHERE season = ? AND state = 'pre'").all(season)) {
      if (!games.has(id)) db.prepare('DELETE FROM games WHERE season = ? AND id = ?').run(season, id);
    }
    const save = db.prepare(`
      INSERT INTO games (season, id, round, kickoff, time_known, home, away, home_score, away_score, state, detail, winner)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (season, id) DO UPDATE SET round = excluded.round, kickoff = excluded.kickoff,
        time_known = excluded.time_known, home = excluded.home, away = excluded.away,
        home_score = excluded.home_score, away_score = excluded.away_score,
        state = excluded.state, detail = excluded.detail, winner = excluded.winner`);
    for (const [id, g] of games) {
      save.run(season, id, g.round, g.kickoff, g.timeKnown, g.home, g.away,
        g.homeScore, g.awayScore, g.state, g.detail, g.winner);
    }
  });
}

// ---------- teams ----------

export async function syncTeams(db, season) {
  const data = await getJson(`${STANDINGS}?season=${season}`);
  const wildCard = db.prepare('SELECT home, away FROM games WHERE season = ? AND round = 1').all(season);
  const bracketSet = wildCard.length === 6 && wildCard.every((g) => g.home && g.away);
  const inWildCard = new Set(wildCard.flatMap((g) => [g.home, g.away]));

  const teams = [];
  for (const conf of data.children ?? []) {
    for (const row of conf.standings.entries) {
      const stat = (name) => row.stats.find((s) => s.name === name);
      const value = (name) => Number(stat(name)?.value ?? stat(name)?.displayValue) || 0;
      const seed = value('playoffSeed') || null;
      const clincher = stat('clincher')?.displayValue;
      let status;
      if (bracketSet) status = inWildCard.has(row.team.id) || seed === 1 ? 'in' : 'out';
      else if (clincher === 'e') status = 'out';
      else status = clincher ? 'in' : 'alive';
      const played = value('wins') + value('losses') + value('ties');
      teams.push({
        id: row.team.id,
        abbr: row.team.abbreviation,
        name: row.team.displayName,
        nickname: row.team.shortDisplayName ?? row.team.name,
        logo: `https://a.espncdn.com/i/teamlogos/nfl/500/${row.team.abbreviation.toLowerCase()}.png`,
        conf: conf.abbreviation,
        seed,
        record: stat('overall')?.displayValue ?? '',
        status,
        against: played ? Math.round((value('pointsAgainst') / played) * 10) / 10 : null,
      });
    }
  }
  if (teams.length !== 32) throw new Error(`Expected 32 teams in the standings, got ${teams.length}`);
  transaction(db, () => {
    const save = db.prepare(`
      INSERT INTO teams (season, id, abbr, name, nickname, logo, conf, seed, record, status, points_against)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (season, id) DO UPDATE SET abbr = excluded.abbr, name = excluded.name,
        nickname = excluded.nickname, logo = excluded.logo, conf = excluded.conf, seed = excluded.seed,
        record = excluded.record, status = excluded.status, points_against = excluded.points_against`);
    for (const t of teams) {
      save.run(season, t.id, t.abbr, t.name, t.nickname, t.logo, t.conf, t.seed, t.record, t.status, t.against);
    }
  });
}

// ---------- players ----------

function seasonTotals(categories, names) {
  const get = (category, stat) => {
    const index = names[category]?.indexOf(stat) ?? -1;
    return index < 0 ? 0 : categories.find((c) => c.name === category)?.values?.[index] ?? 0;
  };
  const counted = [
    [get('passing', 'passingYards'), S.passYard],
    [get('passing', 'passingTouchdowns'), S.passTD],
    [get('passing', 'interceptions'), S.interception],
    [get('rushing', 'rushingYards'), S.rushYard],
    [get('rushing', 'rushingTouchdowns'), S.rushTD],
    [get('receiving', 'receptions'), S.reception],
    [get('receiving', 'receivingYards'), S.recYard],
    [get('receiving', 'receivingTouchdowns'), S.recTD],
    [get('rushing', 'rushingFumblesLost') + get('receiving', 'receivingFumblesLost'), S.fumbleLost],
    [get('scoring', 'returnTouchdowns'), S.returnTD],
    [get('scoring', 'totalTwoPointConvs'), S.twoPoint],
    // Season stats only give distance ranges, so use a typical distance for each.
    [get('kicking', 'fieldGoalsMade1_19') * 18 + get('kicking', 'fieldGoalsMade20_29') * 25
      + get('kicking', 'fieldGoalsMade30_39') * 35 + get('kicking', 'fieldGoalsMade40_49') * 45
      + get('kicking', 'fieldGoalsMade50') * 54, S.fieldGoalYard],
    [get('kicking', 'fieldGoalAttempts') - get('kicking', 'fieldGoalsMade')
      + get('kicking', 'extraPointAttempts') - get('kicking', 'extraPointsMade'), S.missedKick],
    [get('kicking', 'extraPointsMade'), S.extraPoint],
  ];
  const games = get('general', 'gamesPlayed');
  const points = sumItems(counted.map(([count, value]) => ({ pts: count * value })));
  return { games, ppg: games ? Math.round((points / games) * 10) / 10 : 0 };
}

const INACTIVE_GROUPS = {
  injuredReserveOrOut: 'Injured reserve',
  practiceSquad: 'Practice squad',
  suspended: 'Suspended',
};

/** Returns the ids of teams whose roster couldn't be loaded, so the caller can try again soon. */
export async function syncPlayers(db, season, { rosters }) {
  const page = (n) => getJson(`${ATHLETES}?season=${season}&seasontype=2&isqualified=false&limit=500&page=${n}`);
  const first = await page(1);
  const rest = await Promise.all(
    Array.from({ length: (first.pagination?.pages ?? 1) - 1 }, (_, i) => page(i + 2)));
  const names = Object.fromEntries((first.categories ?? []).map((c) => [c.name, c.names]));

  const failed = [];
  const players = new Map();
  for (const { athlete, categories } of [first, ...rest].flatMap((p) => p.athletes ?? [])) {
    const pos = POSITIONS[athlete.position?.abbreviation];
    if (!pos) continue;
    players.set(athlete.id, {
      name: athlete.displayName, pos, teamId: athlete.teamId ?? '',
      headshot: athlete.headshot?.href ?? null, injury: null, ...seasonTotals(categories, names),
    });
  }

  if (rosters) {
    // Rosters are the authority on who plays where today, and on injuries.
    const alive = db.prepare("SELECT id FROM teams WHERE season = ? AND status != 'out'").all(season);
    const loaded = [];
    await Promise.all(alive.map(async ({ id }) => {
      try {
        loaded.push([id, await getJson(`${SITE}/teams/${id}/roster`)]);
      } catch {
        failed.push(id); // this team falls back to the season stats feed
      }
    }));
    if (failed.length > alive.length / 2) throw new Error('Could not load most team rosters');
    const rostered = new Set();
    for (const [teamId, roster] of loaded) {
      for (const group of roster.athletes ?? []) {
        for (const a of group.items) {
          const pos = POSITIONS[a.position?.abbreviation];
          if (!pos) continue;
          rostered.add(a.id);
          const known = players.get(a.id);
          const reported = a.injuries?.[0]?.status;
          players.set(a.id, {
            name: a.displayName, pos, teamId,
            injury: (reported !== 'Active' && reported) || INACTIVE_GROUPS[group.position] || null,
            headshot: a.headshot?.href ?? known?.headshot ?? null,
            games: known?.games ?? 0, ppg: known?.ppg ?? 0,
          });
        }
      }
    }
    // Released players still list their old team in the stats feed.
    const loadedIds = new Set(loaded.map(([id]) => id));
    for (const [id, p] of players) {
      if (loadedIds.has(p.teamId) && !rostered.has(id)) p.teamId = '';
    }
  }

  if (players.size < 200) throw new Error('The player list came back incomplete');
  for (const t of db.prepare('SELECT * FROM teams WHERE season = ?').all(season)) {
    players.set(`DEF-${t.id}`, {
      name: `${t.nickname} Defense`, pos: 'DEF', teamId: t.id,
      headshot: t.logo, injury: null, ppg: null, games: null,
    });
  }

  transaction(db, () => {
    // Anyone no longer listed keeps their row (they may be in a lineup) but leaves the pool.
    db.prepare("UPDATE players SET team_id = '' WHERE season = ?").run(season);
    const save = db.prepare(`
      INSERT INTO players (season, id, name, name_key, pos, team_id, headshot, injury, ppg, games)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (season, id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key,
        pos = excluded.pos, team_id = excluded.team_id, headshot = excluded.headshot,
        injury = excluded.injury, ppg = excluded.ppg, games = excluded.games`);
    for (const [id, p] of players) {
      save.run(season, id, p.name, normalizeName(p.name), p.pos, p.teamId, p.headshot, p.injury, p.ppg, p.games);
    }
  });
  return failed;
}

// ---------- box scores ----------

export function saveGameStats(db, game, summary) {
  const { season } = game;
  const find = db.prepare('SELECT id FROM players WHERE season = ? AND name_key = ? AND team_id = ?');
  const scores = scoreGame(summary, (key, teamId) => find.get(season, key, teamId)?.id ?? null);
  if (!scores.length) throw new Error(`No box score yet for game ${game.id}`);
  transaction(db, () => {
    db.prepare('DELETE FROM stats WHERE season = ? AND game_id = ?').run(season, game.id);
    const save = db.prepare(`INSERT INTO stats (season, game_id, player_id, round, team_id, raw, items)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const s of scores) {
      save.run(season, game.id, s.id, game.round, s.teamId, s.raw, JSON.stringify(s.items));
    }
    db.prepare('UPDATE games SET stats_at = ?, stats_final = ? WHERE season = ? AND id = ?')
      .run(Date.now(), game.state === 'post' ? 1 : 0, season, game.id);
  });
}

export async function syncStats(db, season, now = Date.now()) {
  const games = db.prepare("SELECT * FROM games WHERE season = ? AND state != 'pre' AND home IS NOT NULL").all(season);
  const due = games.filter((g) => !g.stats_final
    // The league corrects stats for a few days after a game.
    || (now - g.kickoff < 5 * 24 * HOUR && now - g.stats_at > 3 * HOUR));
  const results = await Promise.allSettled(due.map(async (game) =>
    saveGameStats(db, game, await getJson(`${SITE}/summary?event=${game.id}`))));
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

// ---------- seasons ----------

const setMeta = (db, key, value) => db.prepare(
  'INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, String(value));

const replayReady = (db, season) =>
  Boolean(db.prepare('SELECT 1 FROM meta WHERE key = ?').get(`replay:${season}`));

const loading = new Map();

/** Download a finished postseason once, for replay leagues. Concurrent callers share one download. */
export async function ensureReplay(db, season) {
  if (replayReady(db, season)) return;
  if (!loading.has(season)) {
    loading.set(season, loadReplay(db, season).finally(() => loading.delete(season)));
  }
  await loading.get(season);
}

async function loadReplay(db, season) {
  await syncGames(db, season);
  await syncTeams(db, season);
  await syncPlayers(db, season, { rosters: false });
  await syncStats(db, season);
  const { n, finals } = db.prepare(
    'SELECT COUNT(*) AS n, SUM(stats_final) AS finals FROM games WHERE season = ?').get(season);
  if (n !== 13 || finals !== 13) throw new Error(`The ${season} postseason came back incomplete`);
  // The stats feed may list a player's latest team; the box scores know who they played for.
  db.prepare(`UPDATE players SET team_id = s.team_id
    FROM (SELECT DISTINCT player_id, team_id FROM stats WHERE season = ?) AS s
    WHERE players.season = ? AND players.id = s.player_id`).run(season, season);
  setMeta(db, `replay:${season}`, 'ready');
}

/** If the scoring code changed since the last run, drop saved stats so every game is scored again. */
export function rescoreIfRulesChanged(db) {
  const hash = createHash('sha256');
  for (const file of ['rules.js', 'boxscore.js']) hash.update(readFileSync(new URL(file, import.meta.url)));
  const version = hash.digest('hex');
  if (db.prepare("SELECT value FROM meta WHERE key = 'scoring'").get()?.value === version) return false;
  transaction(db, () => {
    db.exec(`DELETE FROM stats;
      UPDATE games SET stats_at = NULL, stats_final = 0;
      DELETE FROM meta WHERE key LIKE 'replay:%';`);
    setMeta(db, 'scoring', version);
  });
  return true;
}

/** Keep the live season fresh: every minute while games are on, every 15 the rest of the time. */
export function startLiveSync(db, log = console) {
  let season = currentSeason();
  let gamesAt = 0;
  let playersAt = 0;
  let stopped = false;
  let timer;
  rescoreIfRulesChanged(db);

  async function tick() {
    try {
      // Normally already downloaded; this refills replay leagues after a rescore.
      for (const l of db.prepare("SELECT DISTINCT season FROM leagues WHERE mode = 'replay'").all()) {
        await ensureReplay(db, l.season);
      }
      if (season !== currentSeason()) {
        season = currentSeason();
        gamesAt = playersAt = 0;
      }
      const now = Date.now();
      const active = db.prepare(`SELECT 1 FROM games WHERE season = ?
        AND (state = 'in' OR (state = 'pre' AND time_known = 1 AND kickoff < ?))`)
        .get(season, now + 10 * MINUTE);
      const gamesDue = active || now - gamesAt >= 15 * MINUTE;
      if (gamesDue) {
        await syncGames(db, season);
        gamesAt = now;
      }
      if (now - playersAt >= 3 * HOUR) {
        await syncTeams(db, season);
        const failed = await syncPlayers(db, season, { rosters: true });
        playersAt = failed.length ? now - 3 * HOUR + 5 * MINUTE : now;
        if (failed.length) log.error(`[sync] ${failed.length} team roster(s) unavailable, using season stats for now (will retry)`);
      }
      if (gamesDue) await syncStats(db, season);
    } catch (err) {
      log.error(`[sync] ${err.message} (will retry)`);
    }
    if (!stopped) timer = setTimeout(tick, MINUTE);
  }
  return { ready: tick(), stop() { stopped = true; clearTimeout(timer); } };
}
