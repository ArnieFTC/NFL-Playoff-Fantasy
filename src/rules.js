// Every number that decides who wins lives in this file.

export const ROUNDS = [
  { round: 1, name: 'Wild Card', multiplier: 1 },
  { round: 2, name: 'Divisional', multiplier: 2 },
  { round: 3, name: 'Conference Championship', multiplier: 3 },
  { round: 4, name: 'Super Bowl', multiplier: 4 },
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

export const SCORING = {
  passYard: 0.04, // 1 point per 25 yards
  passTD: 4,
  interception: -2,
  rushYard: 0.1, // 1 point per 10 yards
  rushTD: 6,
  reception: 1, // full PPR
  recYard: 0.1,
  recTD: 6,
  returnTD: 6,
  ownFumbleTD: 6,
  twoPoint: 2,
  fumbleLost: -2,

  fieldGoalYard: 0.1, // yardage divided by 10, so a 47-yarder is 4.7
  extraPoint: 1,
  missedKick: -1, // field goal or extra point, blocked ones included

  defSack: 1,
  defInterception: 2,
  defFumbleRecovery: 2,
  defTD: 6, // any defensive or special teams touchdown
  defSafety: 2,
  defBlockedKick: 2,
  defTwoPointReturn: 2,
  defShutout: 10, // what a defense starts with...
  defPointAllowed: -0.4, // ...and loses for every point allowed...
  defAllowedMinimum: -4, // ...down to this, reached at 35 allowed
};

// Float maths can leave 12.999999999 where 13 was meant, which would floor to 12.
const clean = (n) => Math.round(n * 1e6) / 1e6;

/** Apply the round multiplier, then round down to a whole number. */
export function finalPoints(raw, round) {
  return Math.floor(clean(raw * ROUNDS[round - 1].multiplier));
}

export const pointsAllowedScore = (allowed) =>
  Math.max(SCORING.defAllowedMinimum, clean(SCORING.defShutout + allowed * SCORING.defPointAllowed));

export const sumItems = (items) => clean(items.reduce((total, item) => total + item.pts, 0));
