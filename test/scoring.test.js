import test from 'node:test';
import assert from 'node:assert/strict';
import { SCORING, finalPoints, readScoring, scoreStats } from '../src/rules.js';
import { normalizeName, scoreGame } from '../src/boxscore.js';

const HOME = '1';
const AWAY = '2';
const KEYS = {
  passing: ['passingYards', 'passingTouchdowns', 'interceptions', 'sacks-sackYardsLost'],
  rushing: ['rushingYards', 'rushingTouchdowns'],
  receiving: ['receptions', 'receivingYards', 'receivingTouchdowns'],
  fumbles: ['fumbles', 'fumblesLost'],
  kicking: ['fieldGoalsMade/fieldGoalAttempts', 'extraPointsMade/extraPointAttempts'],
  puntReturns: ['puntReturnTouchdowns'],
};
const group = (name, ...athletes) => ({
  name, keys: KEYS[name],
  athletes: athletes.map(([id, displayName, ...stats]) => ({ athlete: { id, displayName }, stats })),
});

/** Scoring plays are [team, awayScore, homeScore, type, text]. */
function summary({ home = [], away = [], homeScore = 0, awayScore = 0, scoring = [], plays = [] }) {
  return {
    header: { competitions: [{ competitors: [
      { id: HOME, homeAway: 'home', score: String(homeScore) },
      { id: AWAY, homeAway: 'away', score: String(awayScore) },
    ] }] },
    boxscore: { players: [{ team: { id: AWAY }, statistics: away }, { team: { id: HOME }, statistics: home }] },
    scoringPlays: scoring.map(([team, a, b, type, text]) =>
      ({ team: { id: team }, awayScore: a, homeScore: b, type: { text: type }, text })),
    drives: { previous: [{ plays: plays.map(([team, type, text], id) =>
      ({ id, start: { team: { id: team } }, type: { text: type }, text })) }] },
  };
}
const raw = (game, id, lookup) => {
  const entry = scoreGame(game, lookup).find((e) => e.id === id);
  return entry && scoreStats(entry.stats).raw;
};
const pointsAllowedScore = (n) => scoreStats([{ key: 'defPointAllowed', n }]).raw;

test('the multiplier applies before rounding down', () => {
  assert.equal(finalPoints(18.96, 1), 18);
  assert.equal(finalPoints(18.96, 2), 37);
  assert.equal(finalPoints(18.96, 3), 56);
  assert.equal(finalPoints(18.96, 4), 75);
  assert.equal(finalPoints(-0.4, 2), -1);
});

test('float noise does not cost a point', () => {
  assert.equal(finalPoints(0.1 * 3 + 0.7 + 11.999999999999998, 1), 13);
});

test('points allowed: 10 for a shutout, minus 0.4 each, never below -4', () => {
  assert.deepEqual([0, 1, 13, 25, 34, 35, 36, 50].map(pointsAllowedScore),
    [10, 9.6, 4.8, 0, -3.6, -4, -4, -4]);
});

test('full PPR for a skill player', () => {
  const game = summary({ home: [
    group('rushing', ['9', 'Dual Threat', '48', '0']),
    group('receiving', ['9', 'Dual Threat', '6', '66', '2']),
    group('fumbles', ['9', 'Dual Threat', '1', '1']),
  ] });
  assert.equal(raw(game, '9'), 4.8 + 6 + 6.6 + 12 - 2);
});

test('quarterback, and the defense that faced them', () => {
  const game = summary({
    home: [group('passing', ['7', 'Q Back', '304', '3', '1', '2-14'])],
    homeScore: 34, awayScore: 3,
  });
  assert.equal(raw(game, '7'), 12.16 + 12 - 2);
  assert.equal(raw(game, `DEF-${AWAY}`), 0.4); // 2 sacks (2) + 1 INT (2) + 34 allowed (-3.6)
  assert.equal(raw(game, `DEF-${HOME}`), 8.8); // 3 allowed
});

test('field goals score by distance, misses cost a point', () => {
  const kicker = group('kicking', ['3', 'Ka’imi Boot', '3/4', '2/3']);
  const scoring = [
    [HOME, 0, 3, 'Field Goal Good', 'Ka’imi Boot 33 Yd Field Goal '],
    [HOME, 0, 6, 'Field Goal Good', 'Ka’imi Boot 52 Yd Field Goal'],
  ];
  assert.equal(raw(summary({ home: [kicker], scoring }), '3'), 2 + 3.3 + 5.2 + 2 - 1 - 1); // the third make has no distance yet: counts as 20 yards
});

test('two-point conversions credit passer and catcher, but not failures', () => {
  const home = [group('passing', ['7', 'Josh Allen', '0', '0', '0', '0-0'])];
  const good = summary({ home, scoring: [[HOME, 0, 8, 'Passing Touchdown',
    'Gabe Davis 27 Yd pass from Josh Allen (Josh Allen Pass to James Cook III for Two-Point Conversion)']] });
  const lookup = (name) => (name === normalizeName('James Cook') ? '4' : null);
  assert.equal(raw(good, '7', lookup), 2);
  assert.equal(raw(good, '4', lookup), 2);
  const failed = summary({ home, scoring: [[HOME, 0, 6, 'Passing Touchdown',
    'Gabe Davis 27 Yd pass from Josh Allen (Two-Point Pass Conversion Failed)']] });
  assert.equal(raw(failed, '7', lookup), undefined);
});

test("ESPN's alternate wording still scores", () => {
  const game = summary({
    home: [group('kicking', ['3', 'H Kicker', '1/1', '0/0']), group('rushing', ['7', 'Geno Smith', '0', '0'], ['8', 'Jake Bobo', '0', '0'])],
    homeScore: 18, awayScore: 21,
    scoring: [
      [HOME, 0, 3, 'Field Goal Good', 'H Kicker Made 57 Yd Field Goal'],
      [HOME, 0, 11, 'Rushing Touchdown', 'K Walker III 1 Yd Rush Geno Smith Pass To Jake Bobo For Two-Point Conversion'],
      [HOME, 0, 18, 'Fumble Recovery (Own)', 'T.J. Watt 26 Yd Fumble Return (H Kicker Kick)'],
    ],
  });
  assert.equal(raw(game, '3'), 5.7);
  assert.equal(raw(game, '7'), 2);
  assert.equal(raw(game, '8'), 2);
  assert.equal(raw(game, `DEF-${HOME}`), 6 + 1.6);
});

test('return touchdowns and safeties go to the defense', () => {
  const game = summary({ homeScore: 15, awayScore: 21, scoring: [
    [HOME, 0, 7, 'Interception Return Touchdown', 'A B 45 Yd Interception Return (C D Kick)'],
    [HOME, 0, 13, 'Sack', 'A B 57 Yd Fumble Recovery (Kick failed)'],
    [HOME, 0, 15, 'Safety', 'Q Back Sacked by A B for Safety'],
    [AWAY, 7, 15, 'Rushing Touchdown', 'E F 1 Yd Run (G H Kick)'],
  ] });
  assert.equal(raw(game, `DEF-${HOME}`), 6 + 6 + 2 + 1.6);
  assert.equal(raw(game, `DEF-${AWAY}`), 4);
});

test('blocked kicks count once, for the blocking team', () => {
  const game = summary({ homeScore: 21, awayScore: 21, plays: [
    [AWAY, 'Blocked Punt', 'X punt is BLOCKED by Y'],
    [AWAY, 'Field Goal Missed', 'X 48 yard field goal is BLOCKED (Y)'],
    [AWAY, 'Rushing Touchdown', 'E F 1 Yd Run (X PAT blocked)'],
    [AWAY, 'Punt', 'X punt is BLOCKED by Y. The play was REVERSED. X punts 40 yards'],
  ] });
  assert.equal(raw(game, `DEF-${HOME}`), 6 + 1.6);
  assert.equal(raw(game, `DEF-${AWAY}`), 1.6);
});

test('names match across suffixes, accents and punctuation', () => {
  assert.equal(normalizeName('Odell Beckham Jr.'), normalizeName('Odell Beckham'));
  assert.equal(normalizeName("D'Andre Swift"), normalizeName('DAndre Swift'));
  assert.equal(normalizeName('Eddy Piñeiro'), normalizeName('Eddy Pineiro'));
});

test('custom scoring changes stats and multipliers', () => {
  const custom = { ...SCORING, reception: 0.5, round4: 5, defPointAllowed: -1, defAllowedMinimum: -10 };
  const stats = [{ key: 'reception', n: 7 }, { key: 'recYard', n: 60 }];
  assert.equal(scoreStats(stats).raw, 13);
  assert.equal(scoreStats(stats, custom).raw, 9.5);
  assert.equal(finalPoints(9.5, 4, custom), 47);
  assert.equal(scoreStats([{ key: 'defPointAllowed', n: 15 }], custom).raw, -5);
});

test('settings are checked, and only differences are kept', () => {
  assert.deepEqual(readScoring({}), {});
  assert.deepEqual(readScoring({ ...SCORING, passTD: 6 }), { passTD: 6 });
  assert.deepEqual(readScoring({ reception: 0 }), { reception: 0 });
  for (const bad of [null, [], { passTD: 'six' }, { passTD: 1e9 }, { passTD: NaN }, { round1: -1 }]) {
    assert.throws(() => readScoring(bad), RangeError);
  }
});
