import { DateTime } from 'luxon';
import type { GoogleRow } from './google.js';

type Part = { mimeType?: string; filename?: string; body?: { data?: string }; parts?: Part[] };
export function messageText(payload: Part) {
  const plain: string[] = [],
    html: string[] = [];
  function visit(p: Part) {
    if (p.filename) return;
    if (p.body?.data && ['text/plain', 'text/html'].includes(p.mimeType ?? '')) {
      const value = Buffer.from(p.body.data.slice(0, 64000), 'base64url').toString('utf8');
      if (p.mimeType === 'text/plain') plain.push(value);
      else
        html.push(
          value
            .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&'),
        );
    }
    p.parts?.forEach(visit);
  }
  visit(payload);
  return (plain.length ? plain : html).join('\n').replace(/\s+/g, ' ').trim().slice(0, 8000);
}

export function period(text: string, now: Date, tz: string, offset?: number) {
  const day = DateTime.fromJSDate(now, { zone: tz }).startOf('day');
  const t = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  let start = day.plus({ days: offset ?? 0 }),
    end = start.plus({ days: 1 });
  const last = t.match(/ultimos (\d{1,2}) dias/);
  const iso = t.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (iso?.[0]) {
    start = DateTime.fromISO(iso[0], { zone: tz });
    end = DateTime.fromISO(iso[1] ?? iso[0], { zone: tz }).plus({ days: 1 });
  } else if (last) {
    start = day.minus({ days: Number(last[1]) - 1 });
    end = day.plus({ days: 1 });
  } else if (t.includes('semana')) {
    start = day.startOf('week').plus({ weeks: t.includes('pasada') ? -1 : /proxima|que viene/.test(t) ? 1 : 0 });
    end = start.plus({ weeks: 1 });
  } else if (/\bmes\b/.test(t)) {
    start = day.startOf('month').plus({ months: t.includes('pasado') ? -1 : 0 });
    end = start.plus({ months: 1 });
  } else if (offset === undefined) return;
  if (!start.isValid || !end.isValid || end <= start || end.diff(start, 'days').days > 93) return;
  return { start: start.toISO()!, end: end.toISO()! };
}

export function calendarInsights(rows: GoogleRow[], range: { start: string; end: string }, tz: string) {
  const asTime = (s: string) => DateTime.fromISO(s, { zone: tz });
  const busy = rows
    .filter((r) => r.date && r.end && !r.free)
    .map((r) => ({ start: asTime(r.date!), end: asTime(r.end!), title: r.title }))
    .sort((a, b) => +a.start - +b.start);
  const conflicts: string[] = [],
    slots: string[] = [];
  for (let i = 0; i < busy.length; i++) {
    const a = busy[i]!;
    for (const b of busy.slice(i + 1)) {
      if (b.start >= a.end) break;
      conflicts.push(b.start.toFormat('dd/LL HH:mm') + ' · ' + a.title + ' / ' + b.title);
    }
  }
  for (
    let day = asTime(range.start).startOf('day');
    day < asTime(range.end) && slots.length < 15;
    day = day.plus({ days: 1 })
  ) {
    let cursor = day.set({ hour: 9 });
    const until = day.set({ hour: 18 });
    const gap = (end: DateTime) => {
      if (end.diff(cursor, 'minutes').minutes >= 30)
        slots.push(cursor.toFormat('dd/LL HH:mm') + '–' + end.toFormat('HH:mm'));
    };
    for (const e of busy) {
      if (e.end <= cursor || e.start >= until) continue;
      gap(e.start);
      cursor = e.end;
    }
    gap(until);
  }
  return { conflicts: conflicts.slice(0, 15), slots };
}
