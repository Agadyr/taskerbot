// Работа со временем в часовом поясе пользователя (по умолчанию Алматы).
export const TZ = process.env.TZ_NAME || 'Asia/Almaty';

const cache = new Map();
function dtf(tz) {
  if (!cache.has(tz)) {
    cache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return cache.get(tz);
}

export function partsIn(ms, tz = TZ) {
  const o = {};
  for (const p of dtf(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, s: +o.second };
}

function offsetMs(ms, tz) {
  const p = partsIn(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

// Местные дата/время -> UTC миллисекунды
export function localToUtc(y, mo, d, h, mi, tz = TZ) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  return t;
}

export function addDays(p, n) {
  const x = new Date(Date.UTC(p.y, p.mo - 1, p.d + n));
  return { y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate() };
}

export function weekday(p) {
  return new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay(); // 0 = вс
}

export const isWeekend = (p) => [0, 6].includes(weekday(p));
export const WD_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const WD_FULL = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
export const pad = (n) => String(n).padStart(2, '0');
const sameDay = (a, b) => a.y === b.y && a.mo === b.mo && a.d === b.d;

export function fmtWhen(ms, tz = TZ, now = Date.now()) {
  const p = partsIn(ms, tz);
  const today = partsIn(now, tz);
  let day;
  if (sameDay(p, today)) day = 'сегодня';
  else if (sameDay(p, addDays(today, 1))) day = 'завтра';
  else day = `${WD_SHORT[weekday(p)]} ${pad(p.d)}.${pad(p.mo)}`;
  return `${day} в ${pad(p.h)}:${pad(p.mi)}`;
}

export function isoLocal(ms, tz = TZ) {
  const p = partsIn(ms, tz);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

export function parseIsoLocal(str, tz = TZ) {
  const m = String(str || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})/);
  if (!m) return null;
  return localToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], tz);
}

// Ближайшее время ЧЧ:ММ (сегодня, а если прошло — завтра)
export function nextAt(h, mi, tz = TZ, now = Date.now()) {
  let d = partsIn(now, tz);
  let ms = localToUtc(d.y, d.mo, d.d, h, mi, tz);
  if (ms <= now) { d = addDays(d, 1); ms = localToUtc(d.y, d.mo, d.d, h, mi, tz); }
  return ms;
}

// Следующий повтор после base (сохраняя местное время)
export function nextRepeat(baseMs, repeat, tz = TZ, now = Date.now()) {
  const b = partsIn(baseMs, tz);
  let d = { y: b.y, mo: b.mo, d: b.d };
  let ms;
  do {
    d = addDays(d, repeat === 'weekly' ? 7 : 1);
    if (repeat === 'weekdays') while (isWeekend(d)) d = addDays(d, 1);
    ms = localToUtc(d.y, d.mo, d.d, b.h, b.mi, tz);
  } while (ms <= now);
  return ms;
}

export const REPEAT_LABEL = {
  none: '', daily: ' (каждый день)', weekdays: ' (по будням)', weekly: ' (каждую неделю)',
};
