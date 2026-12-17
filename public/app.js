// Playoff Fantasy front end. No framework and no build step.

// ---------- small helpers ----------

/** Build a DOM element. Text is always inserted as text, so names can't inject markup. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || (value === false && !key.startsWith('aria-'))) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true && !key.startsWith('aria-') ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const $app = document.getElementById('app');
const $toast = document.getElementById('toast');
let toastTimer;
function toast(message) {
  $toast.textContent = message;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 4500);
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again.'), { status: res.status });
  return data;
}

/** Run an action from a button or form: disabled while busy, errors shown. */
async function run(control, action) {
  if (control?.disabled) return;
  if (control) control.disabled = true;
  try {
    await action();
  } catch (err) {
    toast(err.message);
  } finally {
    if (control) control.disabled = false;
  }
}

function go(path, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route();
}
const link = (href, props, ...children) => h('a', {
  href, ...props,
  onclick(e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    go(href);
  },
}, ...children);

const ordinal = (n) => {
  const tail = n % 100;
  const suffix = tail > 10 && tail < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th';
  return `${n}${suffix}`;
};
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Kickoffs without a set time are stored as midnight Eastern, so show just that date. */
function when(time, timeKnown) {
  const day = { weekday: 'short', month: 'short', day: 'numeric' };
  return timeKnown
    ? new Date(time).toLocaleString([], { ...day, hour: 'numeric', minute: '2-digit' })
    : new Date(time).toLocaleDateString([], { ...day, timeZone: 'America/New_York' });
}

const ROUND_LABELS = ['Wild Card', 'Divisional', 'Conference', 'Super Bowl'];

// ---------- app state ----------

let me = null; // { user, leagues, season, replaySeasons, rules }
let page = 0; // goes up on every navigation, so late responses for an old page are ignored
let refreshTimer;

async function route() {
  const current = ++page;
  clearTimeout(refreshTimer);
  document.querySelector('dialog')?.remove();
  try {
    const fresh = await api('GET', '/me');
    if (current !== page) return;
    me = fresh;
    const path = location.pathname;
    const invite = /^\/join\/(\w+)/.exec(path)?.[1];
    const leagueId = /^\/league\/(\d+)/.exec(path)?.[1];
    if (!me.user) return showWelcome(invite);
    if (invite) {
      try {
        const { id } = await api('POST', '/join', { code: invite });
        return go(`/league/${id}`, true);
      } catch (err) {
        toast(err.message);
        return go('/', true);
      }
    }
    if (leagueId) return await showLeague(Number(leagueId), current);
    showHome();
  } catch (err) {
    if (current !== page) return;
    if (err.status === 404) {
      toast(err.message);
      return go('/', true);
    }
    $app.replaceChildren(h('main', { class: 'narrow' },
      h('h1', {}, "Couldn't load this page"),
      h('p', {}, err.message),
      h('button', { class: 'primary', onclick: route }, 'Try again')));
  }
}
addEventListener('popstate', route);

function shell(...content) {
  $app.replaceChildren(
    h('header', { class: 'top' },
      link('/', { class: 'brand' }, 'Playoff Fantasy'),
      h('div', { class: 'who' },
        h('span', {}, me.user.username),
        h('button', {
          class: 'quiet',
          onclick: (e) => run(e.target, async () => { await api('POST', '/logout'); go('/'); }),
        }, 'Log out'))),
    h('main', {}, ...content));
}

// ---------- welcome ----------

const multiplier = (i) => `${view.league.scoring[`round${i + 1}`]}x`;
const climb = (scoring = me.rules.SCORING) => h('ol', { class: 'climb', 'aria-label': 'Points multiplier by round' },
  ROUND_LABELS.map((name, i) => h('li', { class: `r${i + 1}` },
    h('strong', {}, `${scoring[`round${i + 1}`]}x`), h('span', {}, name))));

function showWelcome(invite) {
  let mode = 'signup';
  const title = h('h2');
  const submit = h('button', { class: 'primary', type: 'submit' });
  const password = h('input', { id: 'password', name: 'password', type: 'password', required: true, minlength: 8, maxlength: 200 });
  const hint = h('small', {}, 'At least 8 characters.');
  const swap = h('button', { type: 'button', class: 'linkish', onclick: () => { mode = mode === 'signup' ? 'login' : 'signup'; paint(); } });
  const paint = () => {
    const signup = mode === 'signup';
    title.textContent = signup ? 'Create your account' : 'Log in';
    submit.textContent = signup ? 'Create account' : 'Log in';
    swap.textContent = signup ? 'Already have an account? Log in' : 'New here? Create an account';
    password.autocomplete = signup ? 'new-password' : 'current-password';
    hint.hidden = !signup;
  };
  paint();
  document.title = 'Playoff Fantasy';
  $app.replaceChildren(h('main', { class: 'welcome' },
    h('section', {},
      h('p', { class: 'brand' }, 'Playoff Fantasy'),
      h('h1', {}, 'One lineup. The whole playoffs.'),
      h('p', { class: 'lead' }, 'Pick nine players before the Wild Card round, with no draft and no salary cap. The further their teams go, the more every point is worth.'),
      climb()),
    h('form', {
      class: 'panel',
      onsubmit(e) {
        e.preventDefault();
        const form = new FormData(e.target);
        run(submit, async () => {
          await api('POST', `/${mode}`, { username: form.get('username'), password: form.get('password') });
          await route();
        });
      },
    },
      invite && h('p', { class: 'notice' }, "You've been invited to a league. Sign in and you'll go straight to it."),
      title,
      h('label', { for: 'username' }, 'Username'),
      h('input', { id: 'username', name: 'username', required: true, minlength: 2, maxlength: 20, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' }),
      h('label', { for: 'password' }, 'Password'),
      password, hint, submit, swap)));
}

// ---------- home ----------

function leagueStatus(l) {
  if (l.mode === 'replay') {
    if (l.finished) return 'Finished';
    return l.revealed ? `${ROUND_LABELS[l.revealed - 1]} played` : 'Not started';
  }
  if (l.finished) return 'Finished';
  if (l.live) return 'Games on now';
  if (l.locked) return 'Lineups locked';
  return l.lockAt ? `Locks ${when(l.lockAt, !l.estimated)}` : 'Lineups open';
}

function showHome() {
  document.title = 'Your leagues · Playoff Fantasy';
  const submit = h('button', { class: 'primary', type: 'submit' }, 'Create league');
  const joinButton = h('button', { type: 'submit' }, 'Join');
  const seasonPick = h('select', { name: 'season', 'aria-label': 'Season to replay' },
    me.replaySeasons.map((y) => h('option', { value: y }, `${y} season`)));
  const typeChoice = (value, checked, name, detail) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: 'mode', value, checked }),
    h('span', {}, h('strong', {}, name), h('small', {}, detail)));

  shell(
    h('h1', {}, 'Your leagues'),
    me.leagues.length
      ? h('ul', { class: 'leagues' }, me.leagues.map((l) => h('li', {}, link(`/league/${l.id}`, {},
        h('span', { class: 'league-name' }, h('strong', {}, l.name),
          h('small', {}, `${l.season} ${l.mode === 'replay' ? 'replay' : 'playoffs'} · ${count(l.members, 'player')}`)),
        h('span', { class: 'league-state' }, leagueStatus(l)),
        h('span', { class: 'league-score' }, l.locked
          ? [h('strong', {}, l.total), h('small', {}, `${ordinal(l.rank)} of ${l.members}`)]
          : [h('strong', {}, `${l.filled}/9`), h('small', {}, 'picked')])))))
      : h('p', { class: 'empty' }, 'No leagues yet. Create one and send your friends the invite link, or join with a code.'),
    h('div', { class: 'two-up' },
      h('form', {
        class: 'panel',
        onsubmit(e) {
          e.preventDefault();
          const form = new FormData(e.target);
          submit.textContent = form.get('mode') === 'replay' ? 'Loading that postseason…' : 'Creating…';
          run(submit, async () => {
            const { id } = await api('POST', '/leagues', Object.fromEntries(form));
            go(`/league/${id}`);
          }).finally(() => { submit.textContent = 'Create league'; });
        },
      },
        h('h2', {}, 'Create a league'),
        h('label', { for: 'league-name' }, 'League name'),
        h('input', { id: 'league-name', name: 'name', required: true, minlength: 2, maxlength: 40, autocomplete: 'off' }),
        h('fieldset', {},
          h('legend', {}, 'Which playoffs?'),
          typeChoice('live', true, `${me.season} playoffs`, 'Scores update during the real games.'),
          typeChoice('replay', false, 'Replay a past postseason', 'Play it right now, one round at a time.'),
          h('div', { class: 'season-pick' }, seasonPick)),
        submit),
      h('form', {
        class: 'panel',
        onsubmit(e) {
          e.preventDefault();
          const code = new FormData(e.target).get('code');
          run(joinButton, async () => go(`/league/${(await api('POST', '/join', { code })).id}`));
        },
      },
        h('h2', {}, 'Join a league'),
        h('label', { for: 'code' }, 'League code'),
        h('input', { id: 'code', name: 'code', class: 'code', required: true, maxlength: 6, autocomplete: 'off', spellcheck: 'false' }),
        joinButton)));
}

// ---------- league ----------

const TABS = [['lineup', 'Lineup'], ['standings', 'Standings'], ['games', 'Games'], ['rules', 'Scoring']];
let view = null; // the open league: { league, pool, tab, shownUser, slot, filter, team, search, limit }

async function showLeague(id, current) {
  const league = await api('GET', `/leagues/${id}`);
  const pool = league.locked ? [] : await api('GET', `/leagues/${id}/pool`);
  if (current !== page) return;
  view = { league, pool, tab: 'lineup', shownUser: me.user.id, slot: null, filter: 'ALL', team: '', search: '', limit: 60 };
  if (!league.locked) selectSlot(firstOpenSlot());
  document.title = `${league.name} · Playoff Fantasy`;
  paintLeague();
  scheduleRefresh(current);
}

function scheduleRefresh(current) {
  const { league } = view;
  if (league.finished) return;
  const untilLock = league.lockAt && !league.locked ? Math.max(1000, league.lockAt - Date.now() + 1000) : Infinity;
  const delay = league.live ? 30_000 : 60_000;
  refreshTimer = setTimeout(async () => {
    try {
      const fresh = await api('GET', `/leagues/${league.id}`);
      if (current !== page) return;
      const wasLocked = view.league.locked;
      const rescored = JSON.stringify(fresh.scoring) !== JSON.stringify(view.league.scoring);
      if (rescored && !fresh.locked) {
        view.pool = await api('GET', `/leagues/${league.id}/pool`);
        if (current !== page) return;
      }
      // Keep the editor's own copy of the lineup: it may be ahead of this response.
      if (!fresh.locked) myEntry(fresh).lineup = myEntry(view.league).lineup;
      view.league = fresh;
      const editing = !fresh.locked && (view.tab === 'lineup' || view.unsavedScoring);
      const busy = document.querySelector('dialog[open]');
      if (!busy && (!editing || wasLocked !== fresh.locked)) paintLeague();
    } catch { /* the next refresh will try again */ }
    if (current === page) scheduleRefresh(current);
  }, Math.min(delay, untilLock));
}

const myEntry = (league) => league.entries.find((e) => e.userId === me.user.id);
const isOwner = () => view.league.ownerId === me.user.id;

function paintLeague() {
  const { league } = view;
  const focused = document.activeElement?.id;
  const panel = { lineup: league.locked ? scorecard : editor, standings, games, rules }[view.tab]();
  shell(
    h('div', { class: 'league-head' },
      h('div', {},
        h('h1', {}, league.name),
        h('p', { class: 'muted' }, headline(league))),
      !league.locked && h('div', { class: 'invite' },
        h('span', {}, 'Code ', h('strong', { class: 'code' }, league.code)),
        h('button', { onclick: copyInvite }, 'Copy invite link'))),
    league.mode === 'replay' && replayBar(league),
    h('nav', { class: 'tabs', 'aria-label': 'League' }, TABS.map(([id, label]) => h('button', {
      id: `tab-${id}`, 'aria-current': view.tab === id ? 'page' : null,
      onclick: () => { view.tab = id; view.unsavedScoring = false; view.shownUser = me.user.id; paintLeague(); },
    }, label))),
    panel);
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

function headline(league) {
  const what = `${league.season} ${league.mode === 'replay' ? 'playoffs replay' : 'playoffs'}`;
  if (league.mode === 'replay') return what;
  if (league.finished) return `${what} · Final`;
  if (league.live) return `${what} · Games on now`;
  if (league.locked) return `${what} · Lineups locked`;
  if (!league.lockAt) return `${what} · Schedule not out yet`;
  return league.estimated
    ? `${what} · Lineups lock at the first kickoff, around ${when(league.lockAt, false)}`
    : `${what} · Lineups lock ${when(league.lockAt, true)}`;
}

async function copyInvite() {
  const url = `${location.origin}/join/${view.league.code}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('Invite link copied.');
  } catch {
    prompt('Copy this invite link:', url);
  }
}

function replayBar(league) {
  if (league.finished) {
    const winners = league.entries.filter((e) => e.rank === 1);
    return h('p', { class: 'replay r4' },
      h('strong', {}, `${winners.map((w) => w.username).join(' and ')} ${winners.length > 1 ? 'tie' : 'wins'} with ${winners[0].total}`));
  }
  const next = league.revealed + 1;
  const label = `Play the ${next === 3 ? 'Conference Championships' : `${ROUND_LABELS[next - 1]}${next < 3 ? ' round' : ''}`}`;
  return h('div', { class: `replay r${next}` },
    h('span', {}, h('strong', {}, `Up next: ${multiplier(next - 1)} points`), ' ',
      !league.revealed && 'Lineups lock for everyone once this is played.'),
    isOwner()
      ? h('button', { onclick: (e) => askNextRound(e.target, league, label) }, label)
      : h('span', {}, 'The commissioner starts each round.'));
}

async function askNextRound(button, league, label) {
  if (!league.revealed) {
    // The list on screen may be a minute old, so check who is ready right now.
    const fresh = await api('GET', `/leagues/${league.id}`).catch(() => league);
    const unfinished = fresh.entries.filter((e) => e.filled < 9);
    const ok = await confirmDialog('Lock lineups and start?',
      unfinished.length
        ? `Not finished picking: ${unfinished.map((e) => `${e.username} (${e.filled}/9)`).join(', ')}. Nobody can change or join after this.`
        : 'Everyone has a full lineup. Nobody can change or join after this.', label);
    if (!ok) return;
  }
  run(button, async () => {
    view.league = await api('POST', `/leagues/${league.id}/next-round`, { from: league.revealed });
    paintLeague();
  });
}

function confirmDialog(title, message, action) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { onclose: () => { resolve(dialog.returnValue === 'yes'); dialog.remove(); } },
      h('form', { method: 'dialog' },
        h('h2', {}, title), h('p', {}, message),
        h('div', { class: 'actions' },
          h('button', { value: 'no' }, 'Cancel'),
          h('button', { value: 'yes', class: 'primary' }, action))));
    document.body.append(dialog);
    dialog.showModal();
  });
}

// ---------- players ----------

function face(player) {
  const team = view.league.teams[player.teamId];
  const src = player.headshot || team?.logo;
  const box = h('span', { class: `face${player.pos === 'DEF' ? ' logo' : ''}` });
  if (src) {
    const img = h('img', { src, alt: '', loading: 'lazy', width: 44, height: 44 });
    img.addEventListener('error', () => img.remove());
    box.append(img);
  }
  return box;
}

/** True until all 14 playoff teams and their seeds are settled. */
const fieldOpen = () => Object.values(view.league.teams).some((t) => t.status === 'alive');

function teamLine(player) {
  const team = view.league.teams[player.teamId];
  if (!team) return 'No team';
  if (fieldOpen()) return `${team.abbr} · ${ordinal(team.seed)} in ${team.conf} right now`;
  return `${team.abbr} · ${team.seed} seed${team.seed === 1 ? ', Wild Card bye' : ''}`;
}

// ---------- lineup editor ----------

const slots = () => me.rules.SLOTS;
const myLineup = () => myEntry(view.league).lineup;
const firstOpenSlot = () => slots().find((s) => !myLineup()[s.id])?.id ?? null;

function selectSlot(id) {
  view.slot = id;
  view.filter = id ? slots().find((s) => s.id === id).label : 'ALL';
  view.limit = 60;
}

function editor() {
  const lineup = myLineup();
  const filled = Object.keys(lineup).length;
  return h('div', { class: 'editor' },
    h('section', {},
      h('h2', {}, filled === 9 ? 'Your lineup is set' : `Your lineup: ${filled} of 9`),
      h('p', { class: 'muted' }, 'Saves as you go.'),
      h('ul', { class: 'slots' }, slots().map((slot) => {
        const p = lineup[slot.id];
        return h('li', { class: view.slot === slot.id ? 'active' : null },
          h('button', {
            class: 'slot', id: `slot-${slot.id}`, 'aria-pressed': view.slot === slot.id,
            onclick: () => {
              selectSlot(slot.id);
              paintLeague();
              if (matchMedia('(max-width: 860px)').matches) document.getElementById('pool').scrollIntoView({ behavior: 'smooth' });
            },
          },
            h('span', { class: 'pos' }, slot.label),
            p ? [face(p), h('span', { class: 'who-is' }, h('strong', {}, p.name),
              h('small', { class: p.missed ? 'warn' : null }, p.missed ? 'Missed the playoffs. Swap them out.' : teamLine(p)))]
              : h('span', { class: 'who-is open' }, `Choose ${slot.label === 'FLEX' ? 'an RB, WR or TE' : `your ${slot.label}`}`)),
          p && h('button', { class: 'quiet', 'aria-label': `Remove ${p.name}`, onclick: () => setSlot(slot.id, null) }, 'Remove'));
      }))),
    h('section', { id: 'pool' },
      h('h2', {}, 'Players'),
      fieldOpen() && h('p', { class: 'notice' }, "The playoff field isn't final yet. You can pick now and swap anyone whose team misses out."),
      poolControls(),
      h('div', { id: 'pool-list' }, poolList())));
}

function poolControls() {
  const repaint = () => { view.limit = 60; document.getElementById('pool-list').replaceChildren(poolList()); };
  const teams = Object.entries(view.league.teams).filter(([, t]) => t.status !== 'out').sort((a, b) => a[1].name.localeCompare(b[1].name));
  return h('div', { class: 'controls' },
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Position' },
      ['ALL', 'QB', 'RB', 'WR', 'TE', 'FLEX', 'DEF', 'K'].map((f) => h('button', {
        id: `chip-${f}`, 'aria-pressed': view.filter === f,
        onclick: () => {
          view.filter = f;
          view.limit = 60;
          const open = slots().find((s) => s.label === f && !myLineup()[s.id]);
          view.slot = open?.id ?? null;
          paintLeague();
        },
      }, f === 'ALL' ? 'All' : f))),
    h('input', {
      type: 'search', id: 'search', placeholder: 'Search by name', 'aria-label': 'Search players', value: view.search,
      oninput: (e) => { view.search = e.target.value; repaint(); },
    }),
    (() => {
      const select = h('select', { id: 'team', 'aria-label': 'Team', onchange: (e) => { view.team = e.target.value; repaint(); } },
        h('option', { value: '' }, 'All teams'), teams.map(([id, t]) => h('option', { value: id }, t.name)));
      select.value = view.team;
      return select;
    })());
}

const plain = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function poolList() {
  const eligible = view.filter === 'ALL' ? null : slots().find((s) => s.label === view.filter).eligible;
  const search = plain(view.search.trim());
  const chosen = new Set(Object.values(myLineup()).map((p) => p.id));
  const matches = view.pool.filter((p) => (!eligible || eligible.includes(p.pos))
    && (!p.out || search) // eliminated players only turn up when someone looks for them
    && (!view.team || p.teamId === view.team)
    && (!search || plain(p.name).includes(search)))
    .sort((a, b) => a.out - b.out);
  if (!matches.length) return h('p', { class: 'empty' }, 'No players match. Try another position, team or spelling.');
  return h('div', {},
    h('ul', { class: 'pool' }, matches.slice(0, view.limit).map((p) => h('li', {},
      h('button', { disabled: p.out || chosen.has(p.id), onclick: () => pick(p) },
        h('span', { class: 'pos' }, p.pos), face(p),
        h('span', { class: 'who-is' }, h('strong', {}, p.name),
          p.out ? h('small', { class: 'warn' }, `${view.league.teams[p.teamId].nickname} ${view.league.mode === 'live' ? 'are out of the playoff race' : 'missed the playoffs'}`)
            : h('small', {}, teamLine(p), p.injury && h('span', { class: 'warn' }, ` · ${p.injury}`))),
        h('span', { class: 'avg' }, chosen.has(p.id) ? 'Picked'
          : p.pos === 'DEF' ? [h('strong', {}, p.allowed ?? '–'), h('small', {}, 'allowed/gm')]
            : [h('strong', {}, (p.ppg ?? 0).toFixed(1)), h('small', {}, 'pts/gm')]))))),
    matches.length > view.limit && h('button', {
      class: 'more', onclick: () => { view.limit += 60; document.getElementById('pool-list').replaceChildren(poolList()); },
    }, 'Show more'));
}

function pick(player) {
  const fits = (s) => s.eligible.includes(player.pos);
  const active = slots().find((s) => s.id === view.slot);
  const target = active && fits(active) ? active : slots().find((s) => fits(s) && !myLineup()[s.id]);
  if (!target) return toast(`Your ${player.pos} spots are full. Tap the one you want to replace first.`);
  setSlot(target.id, player);
}

let saving = Promise.resolve();
function setSlot(slotId, player) {
  const entry = myEntry(view.league);
  const { id } = view.league;
  const current = page;
  const lineup = { ...entry.lineup };
  if (player) lineup[slotId] = player;
  else delete lineup[slotId];
  entry.lineup = lineup;
  entry.filled = Object.keys(lineup).length;
  selectSlot(player ? firstOpenSlot() : slotId);
  if (player) view.search = '';
  paintLeague();
  // Saves run one after another so the last change always wins.
  const body = { lineup: Object.fromEntries(Object.entries(lineup).map(([s, p]) => [s, p.id])) };
  saving = saving.then(async () => {
    try {
      await api('PUT', `/leagues/${id}/lineup`, body);
    } catch (err) {
      if (current !== page) return;
      toast(err.message);
      view.league = await api('GET', `/leagues/${id}`).catch(() => view.league);
      paintLeague();
    }
  });
}

// ---------- scorecard ----------

const STATUS_TEXT = { upcoming: '–', bye: 'Bye', out: 'Out', dnp: '0' };

function scorecard() {
  const { league } = view;
  const entry = league.entries.find((e) => e.userId === view.shownUser) ?? myEntry(league);
  const picker = h('select', {
    id: 'whose', 'aria-label': 'Whose lineup',
    onchange: (e) => { view.shownUser = Number(e.target.value); paintLeague(); },
  }, league.entries.map((e) => h('option', { value: e.userId }, e.userId === me.user.id ? `${e.username} (you)` : e.username)));
  picker.value = entry.userId;
  return h('section', {},
    h('div', { class: 'card-head' },
      picker,
      h('p', {}, h('strong', {}, entry.total), ` points · ${ordinal(entry.rank)} of ${league.entries.length}${league.finished ? '' : ` · ${entry.alive} still playing`}`)),
    h('div', { class: 'card', role: 'table', 'aria-label': `${entry.username}'s scorecard` },
      h('div', { class: 'row head', role: 'row' },
        h('span', { role: 'columnheader' }, 'Player'),
        ROUND_LABELS.map((name, i) => h('span', { class: `r${i + 1}`, role: 'columnheader' }, h('strong', {}, multiplier(i)), h('small', {}, name))),
        h('span', { role: 'columnheader', class: 'sum' }, 'Total')),
      slots().map((slot) => {
        const p = entry.lineup[slot.id];
        if (!p) {
          return h('div', { class: 'row', role: 'row' },
            h('span', { class: 'player', role: 'cell' }, h('span', { class: 'pos' }, slot.label), h('span', { class: 'who-is open' }, 'Left empty')),
            ROUND_LABELS.map(() => h('span', { class: 'cell', role: 'cell' }, '–')), h('span', { class: 'sum', role: 'cell' }, 0));
        }
        return h('div', { class: `row${p.alive ? '' : ' gone'}`, role: 'row' },
          h('span', { class: 'player', role: 'cell' }, h('span', { class: 'pos' }, slot.label), face(p),
            h('span', { class: 'who-is' }, h('strong', {}, p.name), h('small', {}, playerState(p)))),
          p.rounds.map((r, i) => h('span', { class: 'cell', role: 'cell' }, r.items
            ? h('button', {
              class: `score r${i + 1}${r.status === 'live' ? ' live' : ''}`,
              'aria-label': `${p.name}, ${ROUND_LABELS[i]}: ${r.points} points${r.status === 'live' ? ', in progress' : ''}. See breakdown`,
              onclick: () => showBreakdown(p, r, i),
            }, r.points)
            : h('span', { class: 'none' }, STATUS_TEXT[r.status]))),
          h('span', { class: 'sum', role: 'cell' }, p.total));
      }),
      h('div', { class: 'row foot', role: 'row' },
        h('span', { role: 'cell' }, 'Total'),
        entry.rounds.map((n) => h('span', { class: 'cell', role: 'cell' }, n)),
        h('span', { class: 'sum', role: 'cell' }, entry.total))));
}

function playerState(p) {
  const team = view.league.teams[p.teamId];
  if (!team) return 'No team';
  if (p.missed) return `${team.abbr} · Missed the playoffs`;
  if (team.lostIn) return `${team.abbr} · Lost in the ${['Wild Card round', 'Divisional round', 'Conference Championship', 'Super Bowl'][team.lostIn - 1]}`;
  const won = view.league.games.some((g) => g.round === 4 && g.winner === p.teamId);
  return `${team.abbr} · ${won ? 'Won the Super Bowl' : 'Still playing'}`;
}

function showBreakdown(player, round, index) {
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ''));
  const multiplied = Math.round(round.raw * view.league.scoring[`round${index + 1}`] * 100) / 100;
  const dialog = h('dialog', { onclose: () => dialog.remove() },
    h('form', { method: 'dialog' },
      h('h2', {}, player.name),
      h('p', { class: 'muted' }, `${ROUND_LABELS[index]}${round.status === 'live' ? ', in progress' : ''}`),
      round.items.length
        ? h('dl', { class: 'breakdown' }, round.items.map((i) => [h('dt', {}, i.label), h('dd', {}, fmt(i.pts))]),
          h('dt', { class: 'line' }, 'Game score'), h('dd', { class: 'line' }, fmt(round.raw)),
          h('dt', {}, `Times ${view.league.scoring[`round${index + 1}`]}`), h('dd', {}, fmt(multiplied)),
          h('dt', { class: 'final' }, 'Rounded down'), h('dd', { class: 'final' }, round.points))
        : h('p', {}, 'No stats yet.'),
      h('div', { class: 'actions' }, h('button', { class: 'primary' }, 'Close'))));
  document.body.append(dialog);
  dialog.showModal();
}

// ---------- standings ----------

function standings() {
  const { league } = view;
  const manage = (e) => {
    if (league.locked || e.userId === league.ownerId || !(isOwner() || e.userId === me.user.id)) return null;
    const self = e.userId === me.user.id;
    return h('button', {
      class: 'quiet',
      onclick: async (ev) => {
        const ok = await confirmDialog(self ? 'Leave this league?' : `Remove ${e.username}?`,
          `${self ? 'Your' : 'Their'} lineup in this league will be deleted.`, self ? 'Leave league' : 'Remove');
        if (!ok) return;
        run(ev.target, async () => {
          await api('DELETE', `/leagues/${league.id}/members/${e.userId}`);
          if (self) return go('/');
          view.league = await api('GET', `/leagues/${league.id}`);
          paintLeague();
        });
      },
    }, self ? 'Leave' : 'Remove');
  };
  const body = league.locked
    ? h('table', { class: 'standings' },
      h('thead', {}, h('tr', {}, h('th', {}, h('span', { class: 'sr' }, 'Rank')), h('th', {}, 'Player'),
        ROUND_LABELS.map((n, i) => h('th', { class: 'num wide' }, multiplier(i))),
        h('th', { class: 'num' }, 'Alive'), h('th', { class: 'num' }, 'Total'))),
      h('tbody', {}, league.entries.map((e) => h('tr', { class: e.userId === me.user.id ? 'mine' : null },
        h('td', { class: 'rank' }, e.rank),
        h('td', {}, h('button', {
          class: 'linkish', onclick: () => { view.shownUser = e.userId; view.tab = 'lineup'; paintLeague(); scrollTo(0, 0); },
        }, e.username)),
        e.rounds.map((n) => h('td', { class: 'num wide' }, n)),
        h('td', { class: 'num' }, e.alive), h('td', { class: 'num total' }, e.total)))))
    : h('table', { class: 'standings' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Player'), h('th', { class: 'num' }, 'Picked'), h('th', {}, h('span', { class: 'sr' }, 'Manage')))),
      h('tbody', {}, league.entries.map((e) => h('tr', { class: e.userId === me.user.id ? 'mine' : null },
        h('td', {}, e.username), h('td', { class: 'num' }, `${e.filled} of 9`), h('td', { class: 'num' }, manage(e))))));
  return h('section', {},
    !league.locked && h('p', { class: 'muted' }, 'Everyone can see each other\'s lineups once they lock.'),
    body,
    isOwner() && h('p', { class: 'danger-zone' }, h('button', {
      class: 'quiet danger',
      onclick: async (e) => {
        if (!await confirmDialog(`Delete ${league.name}?`, "Everyone's lineups and scores in it will be gone for good.", 'Delete league')) return;
        run(e.target, async () => { await api('DELETE', `/leagues/${league.id}`); go('/'); });
      },
    }, 'Delete league')));
}

// ---------- games ----------

function games() {
  const { league } = view;
  if (!league.games.length) return h('p', { class: 'empty' }, "The schedule isn't out yet.");
  const side = (g, which) => {
    const id = g[which];
    const team = league.teams[id];
    const score = g[`${which}Score`];
    return h('div', { class: `side${g.winner && g.winner !== id ? ' lost' : ''}` },
      team ? h('img', { src: team.logo, alt: '', width: 28, height: 28, loading: 'lazy' }) : h('span', { class: 'no-logo' }),
      h('span', {}, team ? team.nickname : 'TBD', team && team.status === 'in' && h('small', {}, ` ${team.seed}`)),
      score != null && h('strong', {}, score));
  };
  return h('div', { class: 'rounds' }, ROUND_LABELS.map((name, i) => {
    const list = league.games.filter((g) => g.round === i + 1);
    return list.length > 0 && h('section', {},
      h('h2', { class: `round-title r${i + 1}` }, h('span', {}, name), h('span', {}, multiplier(i))),
      h('ul', {}, list.map((g) => h('li', { class: `game${g.state === 'in' ? ' on' : ''}` },
        side(g, 'away'), side(g, 'home'),
        h('small', {}, g.state !== 'pre' ? g.detail
          : league.mode === 'replay' ? 'Not played yet' : when(g.kickoff, g.timeKnown))))));
  }));
}

// ---------- scoring rules ----------

function rules() {
  const { league } = view;
  const { SCORING, SCORING_GROUPS } = me.rules;
  const canEdit = isOwner() && !league.locked;
  const changed = SCORING_GROUPS.flatMap((g) => g.fields).filter((f) => league.scoring[f.key] !== SCORING[f.key]).length;
  const signed = (n) => (n > 0 ? `+${n}` : String(n));

  const row = (group, f) => {
    const value = league.scoring[f.key];
    const usual = group.title === 'Round multipliers' ? `${SCORING[f.key]}x` : signed(SCORING[f.key]);
    const note = value !== SCORING[f.key] && h('small', {}, ` usually ${usual}`);
    if (!canEdit) {
      return [h('dt', {}, f.label, note), h('dd', {}, group.title === 'Round multipliers' ? `${value}x` : signed(value))];
    }
    return [h('dt', {}, h('label', { for: `score-${f.key}` }, f.label), note),
      h('dd', {}, h('input', {
        id: `score-${f.key}`, name: f.key, type: 'number', step: 'any', required: true,
        min: f.min ?? -100, max: f.max ?? 100, value,
      }))];
  };
  const groups = h('div', { class: 'rule-grid' }, SCORING_GROUPS.map((group) => h('section', {},
    h('h2', {}, group.title), h('dl', { class: 'breakdown' }, group.fields.map((f) => row(group, f))))));

  const save = async (button, scoring, message) => run(button, async () => {
    view.league = await api('PUT', `/leagues/${league.id}/scoring`, { scoring });
    view.pool = await api('GET', `/leagues/${league.id}/pool`);
    view.unsavedScoring = false;
    paintLeague();
    toast(message);
  });
  const submit = h('button', { class: 'primary', type: 'submit' }, 'Save scoring');

  return h('div', { class: 'rules' },
    climb(league.scoring),
    h('p', { class: 'lead' }, `Each player's game score is multiplied by the round, then rounded down to a whole number. Once a player's team loses, that player stops scoring. A 1 seed sits out the Wild Card round and scores nothing that week, then comes in at ${multiplier(1)}.`),
    h('p', { class: 'notice' }, canEdit
      ? "You're the commissioner, so you can change any value below until lineups lock. It applies to this league only."
      : changed ? `The commissioner changed ${count(changed, 'value')} for this league.` : 'This league uses the standard scoring.'),
    canEdit
      ? h('form', {
        oninput: () => { view.unsavedScoring = true; },
        onsubmit(e) {
          e.preventDefault();
          const scoring = Object.fromEntries([...new FormData(e.target)].map(([key, value]) => [key, Number(value)]));
          save(submit, scoring, 'Scoring saved for this league.');
        },
      }, groups, h('div', { class: 'actions save-bar' },
        changed > 0 && h('button', { type: 'button', onclick: (e) => save(e.target, {}, 'Back to the standard scoring.') }, 'Reset to standard'),
        submit))
      : groups);
}

route();
