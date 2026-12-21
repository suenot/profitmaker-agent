/** The one line about the owner's screen that goes in front of a prompt. */

/** Text of a title for a prompt: one line, no control or bidi characters, limited length. */
export function clean(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

type Part = Record<string, unknown> | null | undefined;

/** `data` is what the terminal's ui.getFocus answers. */
export function screenLine(data: { dashboard?: Part; widget?: Part; group?: Part; chart?: Part } | null | undefined): string | null {
  if (!data?.dashboard && !data?.widget) return null;
  const quoted = (v: unknown, max: number) => JSON.stringify(clean(v, max));
  const parts: string[] = [];
  if (data.dashboard) parts.push(`dashboard ${quoted(data.dashboard.title, 60)} (${clean(data.dashboard.id, 64)})`);
  if (data.widget) parts.push(`widget ${quoted(data.widget.title, 60)} (${clean(data.widget.type, 40)}, ${clean(data.widget.id, 64)})`);
  const g = data.group;
  if (g) {
    const market = [g.exchange, g.market, g.symbol].filter(Boolean).map((v) => clean(v, 40)).join(' ');
    parts.push(`group ${quoted(g.name, 40)}${market ? `: ${market}` : ''}`);
  }
  if (data.chart?.timeframe) parts.push(`chart ${clean(data.chart.timeframe, 10)}`);
  return `[Profitmaker screen] ${parts.join(', ')}.`;
}
