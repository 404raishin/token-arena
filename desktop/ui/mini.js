// The small board on top of other windows: today's first three, and you.
import { ago, counted, dayName, isPartial, isStale, ranked, sameName, savedTools, usableMetric } from './logic.js';

const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

// Friends' figures arrive after this computer's own uploads, so they can be up
// to an hour old. Said from this age on.
const OLD = 5 * 60_000;

let board = null;
let loadedAt = 0;
let me = '';

function line(rank, name, figure) {
  const row = document.createElement('li');
  row.classList.toggle('me', sameName(me, name));
  [rank, name, figure].forEach((text) => {
    const part = document.createElement('span');
    part.textContent = text;
    row.append(part);
  });
  // The whole window can be dragged.
  for (const node of [row, ...row.children]) node.setAttribute('data-tauri-drag-region', '');
  return row;
}

function render() {
  if (!board) return;
  // The same tools and ranking as on the large board. Both windows share the storage.
  const hidden = savedTools(localStorage.getItem('hiddenTools'));
  const by = usableMetric(localStorage.getItem('rankBy'), board);
  const amount = (n) => (by !== 'costUSD' ? compact.format(n) : n < 1000 ? usd.format(n) : `$${compact.format(n)}`);
  const show = (sum) => `${amount(sum[by])}${by === 'costUSD' && isPartial(sum) ? '+' : ''}`;
  const members = ranked(board.members.map((m) => ({ name: m.name, sum: counted(m, 'today', hidden) })), (m) => m.sum[by]);
  const total = { tokens: 0, fresh: 0, costUSD: 0, unpriced: 0 };
  for (const m of members) for (const key of Object.keys(total)) total[key] += m.sum[key];
  const mine = members.findIndex((m) => sameName(me, m.name));
  $('when').textContent = isStale(board) ? dayName(board.today).toUpperCase() : 'TODAY';
  $('group-total').textContent = show(total);
  $('age').textContent = Date.now() - loadedAt >= OLD ? ago(loadedAt) : '';
  const places = [0, 1, 2, ...(mine > 2 ? [mine] : [])].filter((i) => i < members.length);
  $('top').replaceChildren(...places.map((i) => line(i + 1, members[i].name, show(members[i].sum))));
}

$('open').addEventListener('click', () => invoke('open_main'));
$('off').addEventListener('click', () => invoke('set_mini', { enabled: false }));
window.addEventListener('storage', render);
setInterval(render, 60_000);

async function loadState() {
  me = (await invoke('state').catch(() => null))?.name ?? '';
  render();
}

await window.__TAURI__.event.listen('board', ({ payload }) => {
  board = payload;
  loadedAt = Date.now();
  render();
});
await window.__TAURI__.event.listen('sync', loadState);
await window.__TAURI__.event.listen('state', loadState);
await loadState();
// Fetching it also sends the event above.
if (!board) await invoke('board').catch(() => {});
