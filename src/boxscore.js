// Turns an ESPN game summary into fantasy scores.
import { SCORING as S, pointsAllowedScore, sumItems } from './rules.js';

const SHORTEST_FIELD_GOAL = 20; // stands in for a distance ESPN hasn't posted yet
const num = (v) => Number.parseFloat(v) || 0;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const normalizeName = (name) =>
  name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z]/g, '');

function readGroup(group) {
  return group.athletes.filter((a) => a.athlete?.id).map((a) => ({
    id: a.athlete.id,
    name: a.athlete.displayName,
    stat: Object.fromEntries(group.keys.map((key, i) => [key, a.stats[i]])),
  }));
}

// A replay review repeats the play text; only what follows the last reversal counts.
const afterReversal = (text) => (text ?? '').split(/play was REVERSED\.?/i).at(-1);

/**
 * @param summary ESPN summary JSON
 * @param lookup  (normalizedName, teamId) => playerId, for players missing from the box score
 * @returns {{id, name, teamId, raw, items: {label, pts}[]}[]}
 */
export function scoreGame(summary, lookup = () => null) {
  const competitors = summary.header?.competitions?.[0]?.competitors ?? [];
  const teamIds = competitors.map((c) => String(c.team?.id ?? c.id));
  if (teamIds.length !== 2) return [];
  const opponent = (id) => teamIds.find((t) => t !== String(id));
  const score = Object.fromEntries(competitors.map((c, i) => [teamIds[i], num(c.score)]));
  const homeId = teamIds[competitors.findIndex((c) => c.homeAway === 'home')];

  const entries = new Map();
  const names = new Map();
  const entry = (id, name, teamId) => {
    if (!entries.has(id)) entries.set(id, { id, name, teamId, items: [] });
    if (name) names.set(`${teamId}|${normalizeName(name)}`, id);
    return entries.get(id);
  };
  const add = (e, label, pts) => e.items.push({ label, pts });
  const addNamed = (name, teamId, label, pts) => {
    const key = normalizeName(name);
    const id = names.get(`${teamId}|${key}`) ?? lookup(key, teamId);
    if (id) add(entry(id, name, teamId), label, pts);
  };

  const defense = Object.fromEntries(teamIds.map((id) => [id,
    { sacks: 0, interceptions: 0, fumbles: 0, tds: 0, safeties: 0, blocks: 0, twoPoint: 0 }]));

  // --- box score ---
  const unexplainedFieldGoals = new Map();
  for (const team of summary.boxscore?.players ?? []) {
    const teamId = String(team.team.id);
    const opp = defense[opponent(teamId)];
    for (const group of team.statistics) {
      for (const { id, name, stat } of readGroup(group)) {
        const e = entry(id, name, teamId);
        const each = (key, label, value) => {
          const n = num(stat[key]);
          if (n) add(e, label(n), n * value);
        };
        const made = (key) => num(String(stat[key] ?? '0').split(/[/-]/)[0]);
        switch (group.name) {
          case 'passing':
            each('passingYards', (n) => `${n} passing yds`, S.passYard);
            each('passingTouchdowns', (n) => `${n} passing TD`, S.passTD);
            each('interceptions', (n) => `${n} INT thrown`, S.interception);
            opp.interceptions += num(stat.interceptions);
            opp.sacks += made('sacks-sackYardsLost');
            break;
          case 'rushing':
            each('rushingYards', (n) => `${n} rushing yds`, S.rushYard);
            each('rushingTouchdowns', (n) => `${n} rushing TD`, S.rushTD);
            break;
          case 'receiving':
            each('receptions', (n) => plural(n, 'catch', 'catches'), S.reception);
            each('receivingYards', (n) => `${n} receiving yds`, S.recYard);
            each('receivingTouchdowns', (n) => `${n} receiving TD`, S.recTD);
            break;
          case 'fumbles':
            each('fumblesLost', (n) => `${n} lost ${n === 1 ? 'fumble' : 'fumbles'}`, S.fumbleLost);
            opp.fumbles += num(stat.fumblesLost);
            break;
          case 'kickReturns':
            each('kickReturnTouchdowns', (n) => `${n} kick return TD`, S.returnTD);
            break;
          case 'puntReturns':
            each('puntReturnTouchdowns', (n) => `${n} punt return TD`, S.returnTD);
            break;
          case 'kicking': {
            const [fg = 0, fgTries = 0] = String(stat['fieldGoalsMade/fieldGoalAttempts'] ?? '').split('/').map(num);
            const [xp = 0, xpTries = 0] = String(stat['extraPointsMade/extraPointAttempts'] ?? '').split('/').map(num);
            unexplainedFieldGoals.set(id, fg);
            if (xp) add(e, plural(xp, 'extra point'), xp * S.extraPoint);
            if (fgTries > fg) add(e, plural(fgTries - fg, 'missed field goal'), (fgTries - fg) * S.missedKick);
            if (xpTries > xp) add(e, plural(xpTries - xp, 'missed extra point'), (xpTries - xp) * S.missedKick);
            break;
          }
        }
      }
    }
  }

  // --- scoring plays: field goal distance, 2-pt conversions, defensive scores ---
  let previous = { home: 0, away: 0 };
  for (const play of summary.scoringPlays ?? []) {
    const teamId = String(play.team?.id);
    if (!defense[teamId]) continue;
    const side = teamId === homeId ? 'home' : 'away';
    const gained = num(play[`${side}Score`]) - previous[side];
    previous = { home: num(play.homeScore), away: num(play.awayScore) };
    const type = play.type?.text ?? '';
    const text = play.text ?? '';

    const fg = text.match(/^(.+?) (?:Made )?(\d+) Yd Field Goal/i);
    if (fg && gained === 3) {
      addNamed(fg[1], teamId, `${fg[2]}-yd field goal`, Number(fg[2]) * S.fieldGoalYard);
      const id = names.get(`${teamId}|${normalizeName(fg[1])}`);
      if (unexplainedFieldGoals.has(id)) unexplainedFieldGoals.set(id, unexplainedFieldGoals.get(id) - 1);
      continue;
    }
    if (/Defensive (2pt|PAT|Two)/i.test(`${type} ${text}`)) {
      defense[teamId].twoPoint++;
      continue;
    }
    if (/safety/i.test(type) || (gained === 2 && /safety/i.test(text))) {
      defense[teamId].safeties++;
      continue;
    }
    if (gained < 6) continue;

    // ESPN sometimes files a defense's fumble return under "Own" too; the text tells them apart.
    if (/Fumble Recovery \(Own\)/i.test(type) && !/Fumble Return/i.test(text)) {
      const who = text.match(/^(.+?) (?:-?\d+ Yd )?Fumble Recovery/i);
      if (who) addNamed(who[1], teamId, 'Fumble recovery TD', S.ownFumbleTD);
    } else if (!/^(Passing|Rushing) Touchdown$/i.test(type) && !/Yds? (pass from|run|rush)\b/i.test(text)) {
      defense[teamId].tds++;
    }
    const two = !/failed|no good/i.test(text)
      && text.match(/(?:\(|\bYds?,? (?:(?:Run|Rush) )?)([^()]+?) (?:Pass to ([^()]+?)|Run|Rush) for Two-Point Conversion/i);
    if (two) {
      addNamed(two[1], teamId, two[2] ? '2-pt pass' : '2-pt run', S.twoPoint);
      if (two[2]) addNamed(two[2], teamId, '2-pt catch', S.twoPoint);
    }
  }
  // The box score can show a field goal before the play list does: count the minimum until then.
  for (const [id, n] of unexplainedFieldGoals) {
    if (n > 0) add(entries.get(id), `${plural(n, 'field goal')}, distance pending`, n * SHORTEST_FIELD_GOAL * S.fieldGoalYard);
  }

  // --- blocked kicks ---
  const drives = [...(summary.drives?.previous ?? [])];
  if (summary.drives?.current) drives.push(summary.drives.current);
  const seen = new Set();
  for (const play of drives.flatMap((d) => d.plays ?? [])) {
    if (seen.has(play.id)) continue;
    seen.add(play.id);
    const type = play.type?.text ?? '';
    const text = afterReversal(play.text);
    const start = String(play.start?.team?.id);
    if (!defense[start] || /no play/i.test(text)) continue;
    if (/(extra point is|PAT) blocked/i.test(text)) {
      // The team that scored the touchdown is the one whose kick was blocked.
      const offensive = /^(Passing|Rushing) Touchdown$|\(Own\)/i.test(type);
      defense[offensive ? opponent(start) : start].blocks++;
    } else if (/^Blocked (Punt|Field Goal)/i.test(type) || /(punt|field goal) is BLOCKED/i.test(text)) {
      defense[opponent(start)].blocks++;
    }
  }

  for (const id of teamIds) {
    const d = defense[id];
    const e = entry(`DEF-${id}`, null, id);
    const each = (n, value, one, many) => n && add(e, plural(n, one, many), n * value);
    each(d.sacks, S.defSack, 'sack');
    each(d.interceptions, S.defInterception, 'interception');
    each(d.fumbles, S.defFumbleRecovery, 'fumble recovery', 'fumble recoveries');
    each(d.tds, S.defTD, 'defense/special teams TD');
    each(d.safeties, S.defSafety, 'safety', 'safeties');
    each(d.blocks, S.defBlockedKick, 'blocked kick');
    each(d.twoPoint, S.defTwoPointReturn, '2-pt return');
    const allowed = score[opponent(id)];
    add(e, plural(allowed, 'point allowed', 'points allowed'), pointsAllowedScore(allowed));
  }

  // Defenders and others who did nothing that scores are left out.
  return [...entries.values()].filter((e) => e.items.length).map((e) => ({ ...e, raw: sumItems(e.items) }));
}
