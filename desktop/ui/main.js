// Everything from the server or a friend is written with textContent.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const appWindow = window.__TAURI__.window.getCurrentWindow();

const $ = (id) => document.getElementById(id);
const tabs = [...document.querySelectorAll('[data-period]')];

let view = null;
let board = null;
let period = 'today';
let settingsOpen = false;
// Tools switched off on this screen. New tools start switched on.
let hidden = new Set(JSON.parse(localStorage.getItem('hiddenTools') ?? '[]'));

const count = (n) => Math.round(n).toLocaleString('en-US');
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function ago(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// One member's figures for the chosen period, counting only the switched-on tools.
function counted(member) {
  const sum = { tokens: 0, costUSD: 0 };
  for (const [id, t] of Object.entries(member[period]?.tools ?? {})) {
    if (hidden.has(id)) continue;
    sum.tokens += t.tokens;
    sum.costUSD += t.costUSD;
  }
  return sum;
}

// The switches list every tool the group has ever used, so none vanishes when
// the chosen period has nothing for it.
function renderTools() {
  const all = new Map();
  for (const member of board?.members ?? []) {
    for (const [id, t] of Object.entries(member.total?.tools ?? {})) {
      if (t.tokens > 0) all.set(id, 0);
    }
  }
  for (const member of board?.members ?? []) {
    for (const [id, t] of Object.entries(member[period]?.tools ?? {})) {
      if (all.has(id)) all.set(id, all.get(id) + t.tokens);
    }
  }
  const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  const focused = document.activeElement?.dataset?.tool;
  $('tools').replaceChildren(
    ...[...all]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id, tokens]) => {
        const chip = el('button', 'chip', board.labels?.[id] ?? id);
        chip.type = 'button';
        chip.dataset.tool = id;
        chip.setAttribute('aria-pressed', String(!hidden.has(id)));
        chip.append(el('span', '', short.format(tokens)));
        chip.addEventListener('click', () => {
          if (!hidden.delete(id)) hidden.add(id);
          localStorage.setItem('hiddenTools', JSON.stringify([...hidden]));
          render();
        });
        return chip;
      }),
  );
  if (focused) $('tools').querySelector(`[data-tool="${CSS.escape(focused)}"]`)?.focus();
}

function renderBoard() {
  renderTools();
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.period === period));
  $('group').textContent = `${view.groupName.toUpperCase()} · TOKENS`;
  const members = (board?.members ?? [])
    .map((m) => ({ ...m, shown: counted(m) }))
    .sort((a, b) => b.shown.tokens - a.shown.tokens || a.name.localeCompare(b.name));
  const sum = (key) => members.reduce((total, m) => total + m.shown[key], 0);
  $('total').textContent = count(sum('tokens'));
  $('cost').textContent = usd.format(sum('costUSD'));
  const top = members[0]?.shown.tokens || 0;
  $('members').replaceChildren(
    ...members.map((member, i) => {
      const row = el('li', member.name === view.name ? 'me' : '');
      const who = el('div', 'who', member.name);
      const synced = Date.parse(member.syncedAt);
      who.append(el('small', '', synced ? `synced ${ago(synced)}` : 'not synced yet'));
      const figures = el('div', 'figures', count(member.shown.tokens));
      figures.append(el('small', '', usd.format(member.shown.costUSD)));
      const bar = el('div', 'bar');
      const fill = el('i');
      fill.style.setProperty('--share', `${top ? (member.shown.tokens / top) * 100 : 0}%`);
      bar.append(fill);
      row.append(el('span', 'rank', String(i + 1)), who, figures, bar);
      return row;
    }),
  );
  $('empty').hidden = !board || sum('tokens') > 0;
}

// Screen readers hear a change of state once, not the "3 min ago" updates.
let announced = '';

function announceSync() {
  let message = '';
  if (view.syncing) message = 'Syncing';
  else if (view.lastError) message = `Sync failed: ${view.lastError}`;
  else if (view.lastSync) message = 'Sync finished';
  const key = `${message}|${view.lastSync ?? ''}`;
  if (key === announced) return;
  announced = key;
  $('announce').textContent = message;
}

function render() {
  if (!view) return;
  $('join').hidden = view.joined;
  $('board').hidden = !view.joined || settingsOpen;
  $('settings').hidden = !view.joined || !settingsOpen;
  $('tabs').hidden = !view.joined || settingsOpen;
  $('footer').hidden = !view.joined;
  if (!view.joined) return;

  $('sync').disabled = view.syncing;
  const status = $('status');
  status.classList.toggle('error', !view.syncing && !!view.lastError);
  status.textContent = view.syncing
    ? 'syncing...'
    : view.lastError || (view.lastSync ? `synced ${ago(view.lastSync)}` : 'not synced yet');
  announceSync();
  $('invite').hidden = !view.canInvite;
  $('autostart').checked = view.autostart;
  $('who').textContent = `You are ${view.name} in ${view.groupName}.`;
  $('gear').textContent = settingsOpen ? '←' : '⚙';
  $('gear').setAttribute('aria-label', settingsOpen ? 'Back to the board' : 'Settings');
  renderBoard();
}

async function refresh() {
  try {
    view = await invoke('state');
  } catch (error) {
    // An unreadable config file. Without this the window stays blank.
    view = null;
    for (const id of ['join', 'board', 'settings', 'tabs', 'footer']) $(id).hidden = true;
    $('broken-error').textContent = String(error);
    $('broken').hidden = false;
    return;
  }
  $('broken').hidden = true;
  render();
}

// The board is only fetched while someone can see it.
async function loadBoard() {
  if (!view?.joined || !(await appWindow.isVisible())) return;
  try {
    board = await invoke('board');
    $('board-error').textContent = '';
  } catch (error) {
    $('board-error').textContent = String(error);
  }
  render();
}

async function attempt(target, action) {
  $(target).textContent = '';
  try {
    await action();
  } catch (error) {
    $(target).textContent = String(error);
  }
}

$('join-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('join-button').disabled = true;
  await attempt('join-error', async () => {
    view = await invoke('join', {
      link: $('link').value,
      name: $('name').value,
      autostart: $('join-autostart').checked,
    });
    $('link').value = '';
    render();
    await loadBoard();
  });
  $('join-button').disabled = false;
});

for (const tab of tabs) {
  tab.addEventListener('click', () => {
    period = tab.dataset.period;
    render();
  });
}

$('sync').addEventListener('click', async () => {
  $('sync').disabled = true;
  view = await invoke('sync_now');
  render();
});

$('gear').addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  render();
});

$('invite').addEventListener('click', () =>
  attempt('settings-error', async () => {
    await invoke('copy_invite');
    $('invite-state').textContent = 'copied';
    $('announce').textContent = 'Invite link copied';
    setTimeout(() => ($('invite-state').textContent = 'for friends'), 2000);
  }),
);

$('web').addEventListener('click', () => attempt('settings-error', () => invoke('open_board')));

$('show-payload').addEventListener('click', () =>
  attempt('settings-error', async () => {
    const open = $('payload').hidden;
    $('payload').hidden = !open;
    $('show-payload').setAttribute('aria-expanded', String(open));
    if (open) {
      $('payload').textContent = 'reading local usage...';
      $('payload').textContent = await invoke('preview');
    }
  }),
);

$('autostart').addEventListener('change', (event) =>
  attempt('settings-error', async () => {
    await invoke('set_autostart', { enabled: event.target.checked });
    await refresh();
  }),
);

$('retry').addEventListener('click', () => refresh().then(loadBoard));

$('minimize').addEventListener('click', () => appWindow.minimize());
$('close').addEventListener('click', () => appWindow.hide());

listen('sync', async () => {
  await refresh();
  if (view && !view.syncing) await loadBoard();
});
listen('shown', loadBoard);
setInterval(render, 30_000);
refresh().then(loadBoard);
