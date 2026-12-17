# Playoff Fantasy

Pick one lineup for the whole NFL playoffs. The further your players' teams go, the more their points are worth.

| Round | Points |
| --- | --- |
| Wild Card | 1x |
| Divisional | 2x |
| Conference Championship | 3x |
| Super Bowl | 4x |

- **Lineup:** QB, 2 RB, 2 WR, TE, FLEX (RB/WR/TE), DEF, K. No draft and no salary cap, so friends can pick the same players.
- **Scoring:** full PPR. Each player's game score is multiplied by the round, then rounded down.
- **Kickers:** a field goal is worth its distance divided by 10, so a 47-yarder is 4.7. An extra point is 1, and any miss is -1.
- **Defenses:** points allowed are worth 10 for a shutout, minus 0.4 for every point given up, and never less than -4.
- **Lock:** lineups lock at the first Wild Card kickoff and stay locked through the Super Bowl. Other people's picks are hidden until then.
- **1 seeds:** they skip the Wild Card round, so their players score nothing that week and start at 2x.

There are two kinds of league. **Live** leagues follow the current season and update every minute during games. **Replay** leagues use a past postseason (2021 onwards), and the commissioner plays it one round at a time.

## Run it

You need [Node.js](https://nodejs.org) 24.5 or newer. There is nothing to install.

```
npm start
```

Open http://localhost:3000.

## Play with friends

Your friends need to be able to reach the game.

**From your own computer (free).** Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), leave `npm start` running, and in a second terminal run:

```
cloudflared tunnel --url http://localhost:3000
```

It prints a public `https://….trycloudflare.com` address. Open the game at that address yourself, then use **Copy invite link**. It only works while your computer is on, and the address changes each time you restart it. Accounts and leagues are kept.

**On a host (always on).** Use any host that runs a Dockerfile and gives you a persistent disk, such as Railway, Render or Fly.io. Mount the disk at `/data`. Without it, every account and league is wiped on each deploy. Run a single instance.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DB_PATH` | `data/game.db` | Where accounts, leagues and scores are stored |
| `SEASON` | current | Force the live season, named for the year it starts |

If a friend forgets their password, run `npm run reset-password -- theirname`.

## Change the rules

The person who creates a league is its commissioner. They can change every scoring value and round multiplier in the league's **Scoring** tab until lineups lock. It only affects that league.

The standard values and the lineup slots are in [src/rules.js](src/rules.js). Changing a standard value there also changes it in existing leagues, unless their commissioner set it.

## How it works

| File | Job |
| --- | --- |
| `src/rules.js` | Standard scoring, slots, and the maths |
| `src/boxscore.js` | Turns a box score and play list into countable stats |
| `src/sync.js` | Downloads teams, rosters, schedule and box scores |
| `src/game.js` | Leagues, lineup rules, locking, standings |
| `src/server.js`, `src/auth.js`, `src/db.js` | Web server, accounts, SQLite storage |
| `public/` | The website (plain JavaScript, no build step) |

Run the tests with `npm test`.

Stats come from ESPN's public but undocumented endpoints. They could change without notice. This project isn't affiliated with the NFL or ESPN.
