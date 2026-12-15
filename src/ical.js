'use strict';
// 📅 Reading a calendar file (iCalendar, .ics), as Outlook publishes one: its events between two dates, each one
// repeating event worked out into its occurrences. Outlook writes times in its own (Windows) time zones, described in
// the file (VTIMEZONE), so the clock time of a weekly meeting stays the same across summer time; repeats follow the
// RRULE (daily, weekly, monthly, yearly; every n; on given days, the nth weekday, the last one…), less the dates taken
// out (EXDATE), with the occurrences moved or changed (RECURRENCE-ID) put in their place. Private events become "Busy".
//
// events(text, { from, to }) → [{ uid, start, end, allDay, title, location, private }]
//   timed: start/end are ISO times (UTC); all day: start/end are dates (YYYY-MM-DD, the end not included).

const DAY = 86400000;
const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

// ---- the file: lines (folded ones joined), properties with their parameters, components -------------------------
function parse(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').reduce((a, l) => { if (/^[ \t]/.test(l) && a.length) a[a.length - 1] += l.slice(1); else if (l) a.push(l); return a; }, []);
  const root = { name: 'ROOT', props: [], subs: [] }; const stack = [root];
  for (const line of lines) {
    // NAME;PARAM=V;PARAM="a:b":value (a colon inside quotes is not the separator)
    let i = 0; let q = false; for (; i < line.length; i++) { const ch = line[i]; if (ch === '"') q = !q; else if (ch === ':' && !q) break; }
    const head = line.slice(0, i); const value = line.slice(i + 1);
    const parts = head.match(/(?:[^;"]|"[^"]*")+/g) || [head]; const name = parts[0].toUpperCase();
    const params = {}; for (const p of parts.slice(1)) { const k = p.indexOf('='); if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1).replace(/^"|"$/g, ''); }
    if (name === 'BEGIN') { const c = { name: value.toUpperCase(), props: [], subs: [] }; stack[stack.length - 1].subs.push(c); stack.push(c); continue; }
    if (name === 'END') { if (stack.length > 1) stack.pop(); continue; }
    stack[stack.length - 1].props.push({ name, params, value });
  }
  return root;
}
const prop = (c, n) => c.props.find((p) => p.name === n);
const props = (c, n) => c.props.filter((p) => p.name === n);
const text = (v) => String(v || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

// ---- clock times: a "wall" time is kept as a UTC Date holding the local clock reading -----------------------------
function wallOf(v) { // 20261214T090000(Z) or 20261214
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/); if (!m) return null;
  return { wall: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0))), utc: !!m[7], date: !m[4] };
}
const offsetMin = (s) => { const m = String(s || '').match(/^([+-])(\d{2})(\d{2})/); return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0; };

// the nth weekday of a month (n < 0: from the end), as a wall date
function nthWeekday(y, mon, wd, n) {
  if (n > 0) { const first = new Date(Date.UTC(y, mon, 1)); const d = 1 + ((wd - first.getUTCDay() + 7) % 7) + (n - 1) * 7; const r = new Date(Date.UTC(y, mon, d)); return r.getUTCMonth() === mon ? r : null; }
  const last = new Date(Date.UTC(y, mon + 1, 0)); const d = last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7) + (n + 1) * 7; const r = new Date(Date.UTC(y, mon, d)); return r.getUTCMonth() === mon ? r : null;
}

// a time zone from the file (VTIMEZONE): the offset in force at a wall time
function zoneFrom(c) {
  const rules = c.subs.filter((s) => s.name === 'STANDARD' || s.name === 'DAYLIGHT').map((s) => {
    const st = wallOf(prop(s, 'DTSTART')?.value); const rr = rrule(prop(s, 'RRULE')?.value);
    return { start: st?.wall, to: offsetMin(prop(s, 'TZOFFSETTO')?.value), from: offsetMin(prop(s, 'TZOFFSETFROM')?.value), rr, rdates: props(s, 'RDATE').flatMap((p) => p.value.split(',')).map((v) => wallOf(v)?.wall).filter(Boolean) };
  }).filter((r) => r.start);
  if (!rules.length) return null;
  // each rule's change in a year: its RRULE (yearly, a month and an nth weekday, or a day), else its start or RDATEs
  const changeIn = (r, y) => {
    if (r.rr && r.rr.FREQ === 'YEARLY') {
      if (r.rr.UNTIL && y > new Date(r.rr.UNTIL).getUTCFullYear()) return [];
      if (y < r.start.getUTCFullYear()) return [];
      const mon = r.rr.BYMONTH ? Number(r.rr.BYMONTH.split(',')[0]) - 1 : r.start.getUTCMonth();
      let d = null; const bd = r.rr.BYDAY && r.rr.BYDAY.split(',')[0].match(/^([+-]?\d+)?([A-Z]{2})$/);
      if (bd) d = nthWeekday(y, mon, WD[bd[2]], Number(bd[1] || 1)); else d = new Date(Date.UTC(y, mon, r.rr.BYMONTHDAY ? Number(r.rr.BYMONTHDAY) : r.start.getUTCDate()));
      return d ? [new Date(d.getTime() + (r.start.getUTCHours() * 60 + r.start.getUTCMinutes()) * 60000)] : [];
    }
    return [r.start, ...r.rdates].filter((x) => x.getUTCFullYear() === y);
  };
  return (wall) => {
    const y = wall.getUTCFullYear(); let best = null;
    for (const r of rules) for (const yy of [y - 1, y]) for (const t of changeIn(r, yy)) if (t <= wall && (!best || t > best.t)) best = { t, to: r.to };
    if (best) return best.to;
    // before every change: the earliest rule's offset before it
    const first = rules.slice().sort((a, b) => a.start - b.start)[0]; return first.from;
  };
}
// a zone by name, when the file doesn't describe it: an IANA name (Europe/Amsterdam), or a common Windows one
const WIN = { 'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris', 'Central Europe Standard Time': 'Europe/Budapest', 'Central European Standard Time': 'Europe/Warsaw',
  'GMT Standard Time': 'Europe/London', 'Greenwich Standard Time': 'Atlantic/Reykjavik', 'UTC': 'UTC', 'Coordinated Universal Time': 'UTC', 'E. Europe Standard Time': 'Europe/Chisinau', 'FLE Standard Time': 'Europe/Kiev',
  'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver', 'Pacific Standard Time': 'America/Los_Angeles',
  'China Standard Time': 'Asia/Shanghai', 'Tokyo Standard Time': 'Asia/Tokyo', 'India Standard Time': 'Asia/Kolkata', 'AUS Eastern Standard Time': 'Australia/Sydney', 'Singapore Standard Time': 'Asia/Singapore' };
function zoneByName(name) {
  const iana = WIN[name] || name;
  try {
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: iana, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    // the offset at a wall time: the offset at the instant read as UTC, checked once (enough away from the change itself)
    const off = (ms) => { const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms) / 60000; };
    return (wall) => { const o1 = off(wall.getTime()); const o2 = off(wall.getTime() - o1 * 60000); return o2; };
  } catch { return null; }
}
// the server's own zone, when nothing else is known (a "floating" time)
const zoneLocal = (wall) => -new Date(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes()).getTimezoneOffset();

// ---- repeats ------------------------------------------------------------------------------------------------------
function rrule(v) { if (!v) return null; const r = {}; for (const kv of String(v).split(';')) { const [k, x] = kv.split('='); if (k && x !== undefined) r[k.toUpperCase()] = x.toUpperCase(); } return r.FREQ ? r : null; }

// the wall dates (at the start's clock time) a rule gives from its start up to `until` (a wall time), at most `max`
function occurrences(start, r, untilWall, max = 3000, ruleUntil = null) {
  const out = []; const interval = Math.max(1, Number(r.INTERVAL || 1)); const count = r.COUNT ? Number(r.COUNT) : Infinity;
  const until = ruleUntil || (r.UNTIL ? (wallOf(r.UNTIL)?.wall || null) : null); const end = until && until < untilWall ? until : untilWall;
  const tod = start.getTime() - Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  const byDay = r.BYDAY ? r.BYDAY.split(',').map((x) => { const m = x.match(/^([+-]?\d+)?([A-Z]{2})$/); return m ? { n: m[1] ? Number(m[1]) : 0, wd: WD[m[2]] } : null; }).filter(Boolean) : null;
  const byMonth = r.BYMONTH ? r.BYMONTH.split(',').map((x) => Number(x) - 1) : null;
  const byMd = r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : null;
  const setPos = r.BYSETPOS ? r.BYSETPOS.split(',').map(Number) : null;
  const at = (d) => new Date(d.getTime() + tod);
  const inMonth = (y, mon) => { // the days of one month the rule picks
    let days = [];
    if (byMd) days = byMd.map((k) => (k > 0 ? new Date(Date.UTC(y, mon, k)) : new Date(Date.UTC(y, mon + 1, k + 1)))).filter((d) => d.getUTCMonth() === mon);
    else if (byDay) for (const b of byDay) { if (b.n) { const d = nthWeekday(y, mon, b.wd, b.n); if (d) days.push(d); } else for (let k = 1; k <= 31; k++) { const d = new Date(Date.UTC(y, mon, k)); if (d.getUTCMonth() !== mon) break; if (d.getUTCDay() === b.wd) days.push(d); } }
    else { const d = new Date(Date.UTC(y, mon, start.getUTCDate())); if (d.getUTCMonth() === mon) days.push(d); }
    days.sort((a, b) => a - b); return days;
  };
  const pick = (days) => { if (!setPos) return days; return setPos.map((k) => (k > 0 ? days[k - 1] : days[days.length + k])).filter(Boolean).sort((a, b) => a - b); };
  const s0 = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
  let n = 0; let guard = 0;
  for (let k = 0; guard < 20000; k++, guard++) {
    let days = [];
    if (r.FREQ === 'DAILY') { const d = new Date(s0 + k * interval * DAY); if (d > end) break; days = [d]; if (byDay && !byDay.some((b) => b.wd === d.getUTCDay())) days = []; if (byMonth && !byMonth.includes(d.getUTCMonth())) days = []; }
    else if (r.FREQ === 'WEEKLY') {
      const wkst = WD[r.WKST || 'MO']; const ws = s0 - (((new Date(s0).getUTCDay() - wkst + 7) % 7) * DAY) + k * interval * 7 * DAY; if (new Date(ws) > end) break;
      const wds = byDay ? byDay.map((b) => b.wd) : [start.getUTCDay()];
      for (let i = 0; i < 7; i++) { const d = new Date(ws + i * DAY); if (wds.includes(d.getUTCDay())) days.push(d); }
    } else if (r.FREQ === 'MONTHLY') {
      const y = start.getUTCFullYear(); const mon = start.getUTCMonth() + k * interval; const first = new Date(Date.UTC(y, mon, 1)); if (first > end) break;
      if (!byMonth || byMonth.includes(first.getUTCMonth())) days = pick(inMonth(first.getUTCFullYear(), first.getUTCMonth()));
    } else if (r.FREQ === 'YEARLY') {
      const y = start.getUTCFullYear() + k * interval; if (new Date(Date.UTC(y, 0, 1)) > end) break;
      const months = byMonth || [start.getUTCMonth()];
      if (byMonth || byDay || byMd) for (const mon of months) days.push(...pick(inMonth(y, mon)));
      else { const d = new Date(Date.UTC(y, start.getUTCMonth(), start.getUTCDate())); if (d.getUTCMonth() === start.getUTCMonth()) days.push(d); }
    } else break;
    for (const d of days) {
      const w = at(d); if (w < start) continue; if (w > end) return out;
      if (++n > count) return out; out.push(w); if (out.length >= max) return out;
    }
  }
  return out;
}

// ---- events -------------------------------------------------------------------------------------------------------
// opts: { from, to } (Dates; the events touching [from, to))
function events(icsText, { from, to }) {
  const root = parse(icsText); const cal = root.subs.find((c) => c.name === 'VCALENDAR') || root;
  const zones = {}; for (const z of cal.subs.filter((c) => c.name === 'VTIMEZONE')) { const id = prop(z, 'TZID')?.value; const f = zoneFrom(z); if (id && f) zones[id] = f; }
  const calZone = prop(cal, 'X-WR-TIMEZONE')?.value;
  const zoneFor = (tzid) => (tzid && zones[tzid]) || (tzid && zoneByName(tzid)) || (calZone && zoneByName(calZone)) || zoneLocal;
  // a date-time property → { ms (UTC) or day, wall, zone }
  const when = (p) => {
    if (!p) return null; const w = wallOf(p.value); if (!w) return null;
    if (w.date || p.params.VALUE === 'DATE') return { day: true, wall: w.wall };
    if (w.utc) return { ms: w.wall.getTime(), wall: w.wall, zone: () => 0 };
    const z = zoneFor(p.params.TZID); return { ms: w.wall.getTime() - z(w.wall) * 60000, wall: w.wall, zone: z };
  };
  const durMs = (v) => { const m = String(v || '').match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/); if (!m) return null; return (m[1] === '-' ? -1 : 1) * ((+(m[2] || 0) * 7 + +(m[3] || 0)) * DAY + (+(m[4] || 0) * 3600 + +(m[5] || 0) * 60 + +(m[6] || 0)) * 1000); };
  const fromMs = from.getTime(); const toMs = to.getTime();
  const vevents = cal.subs.filter((c) => c.name === 'VEVENT');
  // the occurrences changed or moved: by event and the start they replace
  const moved = new Map(); for (const e of vevents) { const rid = prop(e, 'RECURRENCE-ID'); if (!rid) continue; const uid = prop(e, 'UID')?.value || ''; const w = when(rid); if (!w) continue;
    if (!moved.has(uid)) moved.set(uid, new Map()); moved.get(uid).set(w.day ? ymd(w.wall) : w.ms, e); }
  const out = [];
  const add = (e, st, en, uid) => {
    if (String(prop(e, 'STATUS')?.value || '').toUpperCase() === 'CANCELLED') return;
    const cls = String(prop(e, 'CLASS')?.value || '').toUpperCase(); const priv = cls === 'PRIVATE' || cls === 'CONFIDENTIAL';
    const ev = { uid, title: priv ? 'Busy' : text(prop(e, 'SUMMARY')?.value) || '(no title)', location: priv ? '' : text(prop(e, 'LOCATION')?.value), private: priv };
    if (st.day) { const s = ymd(st.wall); const eDay = en ? ymd(en.wall) : ymd(new Date(st.wall.getTime() + DAY)); const sMs = Date.UTC(...s.split('-').map((x, i) => (i === 1 ? +x - 1 : +x))); const eMs = Date.UTC(...eDay.split('-').map((x, i) => (i === 1 ? +x - 1 : +x)));
      // all-day: by dates (compared with the window by the day, a day either side for the time zones)
      if (eMs <= fromMs - DAY || sMs >= toMs + DAY) return; out.push({ ...ev, allDay: true, start: s, end: eDay > s ? eDay : ymd(new Date(sMs + DAY)) }); return; }
    if (en.ms <= fromMs || st.ms >= toMs) return; out.push({ ...ev, allDay: false, start: new Date(st.ms).toISOString(), end: new Date(Math.max(en.ms, st.ms)).toISOString() });
  };
  for (const e of vevents) {
    if (prop(e, 'RECURRENCE-ID')) continue; // added in its series' place, below
    const uid = prop(e, 'UID')?.value || `x${out.length}`; const st = when(prop(e, 'DTSTART')); if (!st) continue;
    const en0 = when(prop(e, 'DTEND')); const dur = durMs(prop(e, 'DURATION')?.value);
    const lenMs = st.day ? (en0 ? en0.wall - st.wall : (dur ?? DAY)) : (en0 ? en0.ms - st.ms : (dur ?? 0));
    const rr = rrule(prop(e, 'RRULE')?.value);
    const mine = moved.get(uid) || new Map();
    if (!rr) { add(e, st, st.day ? { day: true, wall: new Date(st.wall.getTime() + lenMs) } : { ms: st.ms + lenMs }, uid); continue; }
    // the dates taken out
    const ex = new Set(); for (const p of props(e, 'EXDATE')) for (const v of p.value.split(',')) { const w = when({ ...p, value: v }); if (w) ex.add(w.day ? ymd(w.wall) : w.ms); }
    // the series' wall times up to the window's end (plus a day for the time zones), each made a real time in its zone
    // UNTIL in UTC (as Outlook writes it): the clock time it is in the event's zone
    const u = rr.UNTIL ? wallOf(rr.UNTIL) : null; const untilWall = u && u.utc && st.zone ? new Date(u.wall.getTime() + st.zone(u.wall) * 60000) : u?.wall || null;
    const walls = occurrences(st.wall, rr, new Date(toMs + 2 * DAY), 3000, untilWall);
    for (const w of walls) {
      let key; let s;
      if (st.day) { key = ymd(w); s = { day: true, wall: w }; } else { const ms = w.getTime() - (st.zone ? st.zone(w) : 0) * 60000; key = ms; s = { ms }; }
      if (ex.has(key) || (st.day ? false : ex.has(ymd(w)))) continue;
      const ch = mine.get(key);
      if (ch) { const cs = when(prop(ch, 'DTSTART')) || s; const ce = when(prop(ch, 'DTEND')); const cd = durMs(prop(ch, 'DURATION')?.value);
        add(ch, cs, ce || (cs.day ? { day: true, wall: new Date(cs.wall.getTime() + (cd ?? lenMs)) } : { ms: cs.ms + (cd ?? lenMs) }), uid); mine.delete(key); continue; }
      add(e, s, st.day ? { day: true, wall: new Date(w.getTime() + lenMs) } : { ms: s.ms + lenMs }, uid);
    }
    // a changed occurrence whose start no longer matches one of the series (moved to another day): added as it is
    for (const ch of mine.values()) { const cs = when(prop(ch, 'DTSTART')); if (!cs) continue; const ce = when(prop(ch, 'DTEND')); add(ch, cs, ce || (cs.day ? { day: true, wall: new Date(cs.wall.getTime() + DAY) } : { ms: cs.ms + lenMs }), uid); }
  }
  return out.sort((a, b) => String(a.start).localeCompare(String(b.start)));
}

module.exports = { events, parse, occurrences, rrule };
