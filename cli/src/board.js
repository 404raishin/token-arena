// The board as text.
export const RANKINGS = {
  tokens: { key: 'tokens', label: 'all tokens' },
  'no-cache': { key: 'fresh', label: 'tokens without cache' },
  cost: { key: 'costUSD', label: 'cost' },
};

const RANGES = [['today', 'Today'], ['week', 'Last 7 days'], ['month', 'Last 30 days'], ['total', 'All time']];
// The history lists 30 days, the last one is today.
const YESTERDAY = 28;

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const dollars = (n) => `$${n.toFixed(2)}`;
const number = (value) => Number(value) || 0;
// Names as the server compares them: it tidies what people type.
const plain = (name) => name.normalize('NFKC').replace(/ +/g, ' ').trim().toLowerCase();

// Highest first, equal figures by name, like the web page and the app.
const ranked = (members, figure) =>
  members
    .map((m) => ({ m, value: number(figure(m)) }))
    .sort((a, b) => b.value - a.value || (a.m.name < b.m.name ? -1 : 1));

export function boardText(data, { by = 'tokens', me = '' } = {}) {
  if (!Array.isArray(data.members)) throw new Error('unexpected server reply: no members');
  const { key, label } = RANKINGS[by];
  // Servers before 0.3.0 send no `fresh`, `streak` or `history`.
  if (data.members.some((m) => m.total?.[key] === undefined)) {
    throw new Error(`this server is too old to rank by ${label}`);
  }
  const lines = [`${data.groupName}  ${data.today} (${data.timezone}), ranked by ${label}`];

  const [first] = ranked(data.members, (m) =>
    Object.values(m.history ?? {}).reduce((sum, tool) => sum + number(tool[key]?.[YESTERDAY]), 0),
  );
  if (first?.value) {
    const won = key === 'costUSD' ? dollars(first.value) : `${compact.format(first.value)} tokens`;
    lines.push(`Yesterday's winner: ${first.m.name}, ${won}`);
  }

  const shown = key === 'costUSD' ? 'tokens' : key;
  for (const [range, title] of RANGES) {
    lines.push('', title);
    ranked(data.members, (m) => m[range]?.[key]).forEach(({ m }, i) => {
      const tokens = compact.format(number(m[range]?.[shown])).padStart(8);
      const cost = dollars(number(m[range]?.costUSD)).padStart(10);
      const you = plain(m.name) === plain(me) ? ' (you)' : '';
      const streak = range === 'today' && number(m.streak) > 1 ? `  ${number(m.streak)} days in a row` : '';
      // Name goes last: wide characters would break column padding.
      lines.push(`  ${String(i + 1).padStart(2)}. ${tokens} ${cost}  ${m.name}${you}${streak}`);
      // Servers before the per-computer view send none.
      for (const { m: c } of ranked(m.computers ?? [], (c) => c[range]?.[key])) {
        const own = compact.format(number(c[range]?.[shown])).padStart(8);
        lines.push(`      ${own} ${dollars(number(c[range]?.costUSD)).padStart(10)}    - ${c.name}`);
      }
    });
  }
  return lines.join('\n');
}
