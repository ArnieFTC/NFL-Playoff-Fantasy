import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import * as auth from './auth.js';
import * as game from './game.js';
import { SCORING, SCORING_GROUPS, SLOTS } from './rules.js';
import { currentSeason, ensureReplay, startLiveSync } from './sync.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const FIRST_REPLAY = 2021;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
};
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https://a.espncdn.com; "
    + "style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
    + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

const replaySeasons = () =>
  Array.from({ length: currentSeason() - FIRST_REPLAY }, (_, i) => currentSeason() - 1 - i);

async function readBody(req) {
  // Browsers can't send JSON cross-site without permission, so this also blocks forged requests.
  if (!/^application\/json/i.test(req.headers['content-type'] ?? '')) throw new game.GameError('Expected JSON.', 415);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10_000) throw new game.GameError('That request is too large.', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (body && typeof body === 'object') return body;
  } catch { /* handled below */ }
  throw new game.GameError('That request is not valid.');
}

export function createApp(db, { loadReplay = ensureReplay } = {}) {
  // handler(ctx) -> JSON body. ctx: { req, res, user, body, params, secure }
  const open = {
    'POST /api/signup': async ({ res, body, secure }) => {
      const id = await auth.signUp(db, body.username, body.password);
      res.setHeader('Set-Cookie', auth.startSession(db, id, secure));
      return { ok: true };
    },
    'POST /api/login': async ({ res, body, secure }) => {
      const id = await auth.logIn(db, body.username, body.password);
      res.setHeader('Set-Cookie', auth.startSession(db, id, secure));
      return { ok: true };
    },
    'POST /api/logout': ({ req, res, secure }) => {
      res.setHeader('Set-Cookie', auth.endSession(db, req, secure));
      return { ok: true };
    },
    'GET /api/me': ({ user }) => ({
      user,
      leagues: user ? game.listLeagues(db, user.id) : [],
      season: currentSeason(),
      replaySeasons: replaySeasons(),
      rules: { SLOTS, SCORING, SCORING_GROUPS },
    }),
  };

  const signedIn = {
    'POST /api/leagues': async ({ user, body }) => {
      const replay = body.mode === 'replay';
      const season = replay ? Number(body.season) : currentSeason();
      if (replay) {
        if (!replaySeasons().includes(season)) throw new game.GameError("That season isn't available.");
        try {
          await loadReplay(db, season);
        } catch (err) {
          console.error(`[replay] ${err.message}`);
          throw new game.GameError(`Couldn't download the ${season} playoffs. Try again in a minute.`, 502);
        }
      }
      return { id: game.createLeague(db, user, { name: body.name, mode: replay ? 'replay' : 'live', season }) };
    },
    'POST /api/join': ({ user, body }) => ({ id: game.joinLeague(db, user, body.code) }),
    'GET /api/leagues/:id': ({ user, league }) => game.getLeagueView(db, league, user.id),
    'GET /api/leagues/:id/pool': ({ league }) => game.getPool(db, league),
    'PUT /api/leagues/:id/lineup': ({ user, league, body }) => {
      game.saveLineup(db, league, user.id, body.lineup);
      return game.getLeagueView(db, league, user.id);
    },
    'PUT /api/leagues/:id/scoring': ({ user, league, body }) => {
      game.saveScoring(db, league, user.id, body.scoring);
      return game.getLeagueView(db, game.getLeague(db, league.id, user.id), user.id);
    },
    'POST /api/leagues/:id/next-round': ({ user, league, body }) => {
      game.playNextRound(db, league, user.id, body.from);
      return game.getLeagueView(db, game.getLeague(db, league.id, user.id), user.id);
    },
    'DELETE /api/leagues/:id': ({ user, league }) => {
      game.deleteLeague(db, league, user.id);
      return { ok: true };
    },
    'DELETE /api/leagues/:id/members/:member': ({ user, league, params }) => {
      game.removeMember(db, league, user.id, Number(params.member));
      return { ok: true };
    },
  };

  const routes = [
    ...Object.entries(open).map((r) => [...r, false]),
    ...Object.entries(signedIn).map((r) => [...r, true]),
  ].map(([route, handler, needsUser]) => {
    const [method, path] = route.split(' ');
    return { method, pattern: new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>\\d+)')}$`), handler, needsUser };
  });

  async function handleApi(req, res, path) {
    const route = routes.find((r) => r.method === req.method && r.pattern.test(path));
    if (!route) throw new game.GameError('Not found.', 404);
    const params = route.pattern.exec(path).groups ?? {};
    const user = auth.currentUser(db, req);
    if (route.needsUser && !user) throw new game.GameError('Please log in.', 401);
    const body = req.method === 'GET' ? null : await readBody(req);
    const league = params.id ? game.getLeague(db, Number(params.id), user.id) : null;
    const secure = req.headers['x-forwarded-proto'] === 'https';
    return route.handler({ req, res, user, body, params, league, secure });
  }

  async function handleStatic(res, path) {
    const file = resolve(PUBLIC, `.${path}`);
    const isAsset = file.startsWith(PUBLIC + sep) && TYPES[extname(file)];
    // Any other address is a page inside the app, like /league/3 or /join/ABC123.
    const target = isAsset ? file : join(PUBLIC, 'index.html');
    let content;
    try {
      content = await readFile(target);
    } catch {
      throw new game.GameError('Not found.', 404);
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(target)], 'Cache-Control': 'no-cache' });
    res.end(content);
  }

  return createServer(async (req, res) => {
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
    try {
      const path = decodeURIComponent(req.url.split('?')[0]);
      if (path.startsWith('/api/')) {
        const body = JSON.stringify(await handleApi(req, res, path));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(body);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        await handleStatic(res, path);
      } else {
        throw new game.GameError('Not found.', 404);
      }
    } catch (err) {
      const known = err instanceof game.GameError || err instanceof URIError;
      if (!known) console.error(err);
      if (res.headersSent) return res.end();
      res.writeHead(err.status ?? (known ? 400 : 500), { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: known ? err.message : 'Something went wrong on our end. Try again.' }));
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = openDb(process.env.DB_PATH ?? join(ROOT, 'data', 'game.db'));
  const port = Number(process.env.PORT ?? 3000);
  const app = createApp(db);
  app.listen(port, () => console.log(`Playoff Fantasy is running at http://localhost:${port}\nKeep this window open while you play. Press Ctrl+C to stop.`));
  const sync = startLiveSync(db);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      console.log('Playoff Fantasy stopped.');
      sync.stop();
      app.closeAllConnections();
      app.close(() => { db.close(); process.exit(0); });
    });
  }
}
