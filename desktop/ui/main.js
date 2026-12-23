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

const count = (n) => Math.round(n).toLocaleString('en-US');
const money = (n) => `$${n.toFixed(2)}`;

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

function renderBoard() {
  for (const tab of tabs) tab.setAttribute('aria-selected', String(tab.dataset.period === period));
  $('group').textContent = `${view.groupName.toUpperCase()} · TOTAL TOKENS`;
  const members = [...(board?.members ?? [])].sort(
    (a, b) => b[period].tokens - a[period].tokens || a.name.localeCompare(b.name),
  );
  const sum = (key) => members.reduce((total, m) => total + m[period][key], 0);
  $('total').textContent = count(sum('tokens'));
  $('cost').textContent = money(sum('costUSD'));
  const top = members[0]?.[period].tokens || 0;
  $('members').replaceChildren(
    ...members.map((member, i) => {
      const row = el('li', member.name === view.name ? 'me' : '');
      const who = el('div', 'who', member.name);
      const synced = Date.parse(member.syncedAt);
      who.append(el('small', '', synced ? `synced ${ago(synced)}` : 'not synced yet'));
      const figures = el('div', 'figures', count(member[period].tokens));
      figures.append(el('small', '', money(member[period].costUSD)));
      const bar = el('div', 'bar');
      const fill = el('i');
      fill.style.setProperty('--share', `${top ? (member[period].tokens / top) * 100 : 0}%`);
      bar.append(fill);
      row.append(el('span', 'rank', String(i + 1)), who, figures, bar);
      return row;
    }),
  );
  $('empty').hidden = !board || sum('tokens') > 0;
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
  status.title = view.lastError || '';
  $('invite').hidden = !view.canInvite;
  $('autostart').checked = view.autostart;
  $('who').textContent = `You are ${view.name} in ${view.groupName}.`;
  $('gear').textContent = settingsOpen ? '←' : '⚙';
  $('gear').setAttribute('aria-label', settingsOpen ? 'Back to the board' : 'Settings');
  renderBoard();
}

async function refresh() {
  view = await invoke('state');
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

$('minimize').addEventListener('click', () => appWindow.minimize());
$('close').addEventListener('click', () => appWindow.hide());

listen('sync', async () => {
  await refresh();
  if (!view.syncing) await loadBoard();
});
listen('shown', loadBoard);
setInterval(loadBoard, 60_000);
setInterval(render, 30_000);
refresh().then(loadBoard);
