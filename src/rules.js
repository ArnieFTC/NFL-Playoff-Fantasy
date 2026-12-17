// The default rules. Each league's commissioner can change the scoring values for their league.

export const ROUNDS = [
  { round: 1, name: 'Wild Card' },
  { round: 2, name: 'Divisional' },
  { round: 3, name: 'Conference Championship' },
  { round: 4, name: 'Super Bowl' },
];

export const SLOTS = [
  { id: 'QB', label: 'QB', eligible: ['QB'] },
  { id: 'RB1', label: 'RB', eligible: ['RB'] },
  { id: 'RB2', label: 'RB', eligible: ['RB'] },
  { id: 'WR1', label: 'WR', eligible: ['WR'] },
  { id: 'WR2', label: 'WR', eligible: ['WR'] },
  { id: 'TE', label: 'TE', eligible: ['TE'] },
  { id: 'FLEX', label: 'FLEX', eligible: ['RB', 'WR', 'TE'] },
  { id: 'DEF', label: 'DEF', eligible: ['DEF'] },
  { id: 'K', label: 'K', eligible: ['K'] },
];

export const SCORING_GROUPS = [
  { title: 'Passing', fields: [
    { key: 'passYard', label: 'Each yard', value: 0.04 }, // 1 point per 25 yards
    { key: 'passTD', label: 'Touchdown', value: 4 },
    { key: 'interception', label: 'Interception', value: -2 },
  ] },
  { title: 'Rushing', fields: [
    { key: 'rushYard', label: 'Each yard', value: 0.1 },
    { key: 'rushTD', label: 'Touchdown', value: 6 },
  ] },
  { title: 'Receiving', fields: [
    { key: 'reception', label: 'Catch', value: 1 }, // full PPR
    { key: 'recYard', label: 'Each yard', value: 0.1 },
    { key: 'recTD', label: 'Touchdown', value: 6 },
  ] },
  { title: 'Anyone', fields: [
    { key: 'twoPoint', label: '2-point conversion', value: 2 },
    { key: 'fumbleLost', label: 'Lost fumble', value: -2 },
    { key: 'returnTD', label: 'Kick or punt return touchdown', value: 6 },
    { key: 'ownFumbleTD', label: 'Own fumble recovered for a touchdown', value: 6 },
  ] },
  { title: 'Kicker', fields: [
    { key: 'fieldGoalYard', label: 'Field goal, each yard', value: 0.1 }, // a 47-yarder is 4.7
    { key: 'extraPoint', label: 'Extra point', value: 1 },
    { key: 'missedFieldGoal', label: 'Missed field goal', value: -1 }, // blocked ones included
    { key: 'missedExtraPoint', label: 'Missed extra point', value: -1 },
  ] },
  { title: 'Defense and special teams', fields: [
    { key: 'defSack', label: 'Sack', value: 1 },
    { key: 'defInterception', label: 'Interception', value: 2 },
    { key: 'defFumbleRecovery', label: 'Fumble recovery', value: 2 },
    { key: 'defTD', label: 'Touchdown', value: 6 },
    { key: 'defSafety', label: 'Safety', value: 2 },
    { key: 'defBlockedKick', label: 'Blocked kick', value: 2 },
    { key: 'defTwoPointReturn', label: '2-point return', value: 2 },
  ] },
  { title: 'Defense: points allowed', fields: [
    { key: 'defShutout', label: 'Shutout', value: 10 },
    { key: 'defPointAllowed', label: 'Each point allowed', value: -0.4 },
    { key: 'defAllowedMinimum', label: 'Lowest it can go', value: -4 }, // reached at 35 allowed
  ] },
  { title: 'Round multipliers', fields: ROUNDS.map(({ round, name }) =>
    ({ key: `round${round}`, label: name, value: round, min: 0, max: 20 })) },
];

const FIELDS = SCORING_GROUPS.flatMap((g) => g.fields);
export const SCORING = Object.fromEntries(FIELDS.map((f) => [f.key, f.value]));

/** Check a commissioner's settings. Returns only the values that differ from the defaults. */
export function readScoring(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RangeError('Those settings are not valid.');
  const changes = {};
  for (const { key, label, value, min = -100, max = 100 } of FIELDS) {
    const n = input[key] ?? value;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
      throw new RangeError(`${label} needs a number from ${min} to ${max}.`);
    }
    const rounded = Math.round(n * 1000) / 1000;
    if (rounded !== value) changes[key] = rounded;
  }
  return changes;
}

// Float maths can leave 12.999999999 where 13 was meant, which would floor to 12.
const clean = (n) => Math.round(n * 1e6) / 1e6;

function statPoints({ key, n }, scoring) {
  if (key === 'defPointAllowed') {
    return Math.max(scoring.defAllowedMinimum, scoring.defShutout + n * scoring.defPointAllowed);
  }
  return n * scoring[key];
}

/** Price a list of { key, n } stats with one league's scoring. */
export function scoreStats(stats, scoring = SCORING) {
  const items = stats.map((s) => ({ label: s.label, pts: clean(statPoints(s, scoring)) }));
  return { items, raw: clean(items.reduce((total, item) => total + item.pts, 0)) };
}

/** Apply the round multiplier, then round down to a whole number. */
export const finalPoints = (raw, round, scoring = SCORING) => Math.floor(clean(raw * scoring[`round${round}`]));
