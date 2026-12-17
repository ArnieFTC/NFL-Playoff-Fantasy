import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password TEXT NOT NULL,
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leagues (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      owner_id INTEGER NOT NULL REFERENCES users(id),
      season INTEGER NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('live', 'replay')),
      revealed INTEGER NOT NULL DEFAULT 0, -- replay leagues: rounds played so far
      scoring TEXT, -- JSON of the values this league changed from the defaults
      created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS members (
      league_id INTEGER NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined INTEGER NOT NULL,
      PRIMARY KEY (league_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS picks (
      league_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      slot TEXT NOT NULL,
      player_id TEXT NOT NULL,
      PRIMARY KEY (league_id, user_id, slot),
      UNIQUE (league_id, user_id, player_id),
      FOREIGN KEY (league_id, user_id) REFERENCES members(league_id, user_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS teams (
      season INTEGER NOT NULL, id TEXT NOT NULL,
      abbr TEXT NOT NULL, name TEXT NOT NULL, nickname TEXT NOT NULL,
      logo TEXT, conf TEXT, seed INTEGER, record TEXT,
      status TEXT NOT NULL, -- in / alive / out of the playoff picture
      points_against REAL,
      PRIMARY KEY (season, id)
    );
    CREATE TABLE IF NOT EXISTS players (
      season INTEGER NOT NULL, id TEXT NOT NULL,
      name TEXT NOT NULL, name_key TEXT NOT NULL,
      pos TEXT NOT NULL, team_id TEXT NOT NULL,
      headshot TEXT, injury TEXT, games INTEGER,
      season_stats TEXT, -- JSON list of { key, n } regular season totals
      PRIMARY KEY (season, id)
    );
    CREATE TABLE IF NOT EXISTS games (
      season INTEGER NOT NULL, id TEXT NOT NULL, round INTEGER NOT NULL,
      kickoff INTEGER NOT NULL, time_known INTEGER NOT NULL,
      home TEXT, away TEXT, home_score INTEGER, away_score INTEGER,
      state TEXT NOT NULL, -- pre / in / post
      detail TEXT, winner TEXT,
      stats_at INTEGER, stats_final INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (season, id)
    );
    CREATE TABLE IF NOT EXISTS game_stats (
      season INTEGER NOT NULL, game_id TEXT NOT NULL, player_id TEXT NOT NULL,
      round INTEGER NOT NULL, team_id TEXT NOT NULL,
      stats TEXT NOT NULL, -- JSON list of { key, label, n }
      PRIMARY KEY (season, game_id, player_id)
    );
    CREATE INDEX IF NOT EXISTS game_stats_player ON game_stats (season, player_id, round);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    DROP TABLE IF EXISTS stats; -- replaced by game_stats, refilled on the next sync
  `);
  // Databases made before these columns existed
  for (const [table, column] of [['leagues', 'scoring'], ['players', 'season_stats']]) {
    const exists = db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
