// Разбор времени напоминаний без ИИ.
// Понимает: "8:00 8:30 9:00", "завтра 9:00", "послезавтра", "в пятницу 18:00",
// "05.12 10:00", "через 30 мин", "через 2ч", "через полчаса", "утром/днём/вечером",
// "каждый день 9:00", "каждое утро", "по будням 8:00", "каждый понедельник 10:00",
// "каждые 15 мин" / "пока не сделаю" (пинать, пока не отметишь).
import { TZ, partsIn, localToUtc, addDays, weekday, isWeekend } from './time.js';

const WD = {
  'понедельник': 1, 'пн': 1, 'вторник': 2, 'вт': 2, 'среду': 3, 'среда': 3, 'ср': 3,
  'четверг': 4, 'чт': 4, 'пятницу': 5, 'пятница': 5, 'пт': 5, 'субботу': 6, 'суббота': 6,
  'сб': 6, 'воскресенье': 0, 'вс': 0,
};
const WD_RE = Object.keys(WD).sort((a, b) => b.length - a.length).join('|');
const END = '(?=\\s)';
const PART = { 'утром': [9, 0], 'днем': [13, 0], 'вечером': [19, 0], 'ночью': [23, 0] };

/**
 * @returns {null | {times: {ms:number, repeat:string}[], nagMin: number|null, text: string}}
 * strict=true: голое "в 5" считается временем только с "утра/вечера/ч" или в конце строки
 */
export function parseWhen(input, { tz = TZ, now = Date.now(), strict = false } = {}) {
  let o = ' ' + String(input || '').replace(/[,;!?]/g, ' ').replace(/\s+/g, ' ') + ' ';
  let s = o.toLowerCase().replace(/ё/g, 'е');
  if (s.length !== o.length) { o = s; } // защита от редких символов, меняющих длину

  const cut = (re) => {
    const m = s.match(re);
    if (m) {
      s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
      o = o.slice(0, m.index) + ' ' + o.slice(m.index + m[0].length);
    }
    return m;
  };
  const cutAll = (re) => { const out = []; let m; while ((m = cut(re))) out.push(m); return out; };

  let repeat = 'none', weeklyDay = null, nagMin = null, defaultTime = null, m;

  // --- повторы
  if ((m = cut(new RegExp(`\\s(?:каждое|каждый)\\s(утро|вечер|день)${END}`)))) {
    repeat = 'daily';
    if (m[1] === 'утро') defaultTime = [9, 0];
    if (m[1] === 'вечер') defaultTime = [19, 0];
  } else if (cut(new RegExp(`\\sежедневно${END}`))) repeat = 'daily';
  if (cut(new RegExp(`\\s(?:по|в)\\sбудн(?:ям|и)${END}`))) repeat = 'weekdays';
  if ((m = cut(new RegExp(`\\s(?:каждый|каждую|каждое)\\s(${WD_RE})${END}`)))) { repeat = 'weekly'; weeklyDay = WD[m[1]]; }
  if (cut(new RegExp(`\\s(?:каждую\\sнеделю|еженедельно)${END}`))) repeat = 'weekly';

  // --- "пинать"
  if ((m = cut(new RegExp(`\\sкаждые\\s(\\d+)\\s?(минут[ыу]?|мин|м|час(?:а|ов)?|ч)${END}`)))) {
    nagMin = /^(ч|час)/.test(m[2]) ? +m[1] * 60 : +m[1];
  } else if (cut(new RegExp(`\\sкаждые\\sполчаса${END}`))) nagMin = 30;
  else if (cut(new RegExp(`\\sкаждый\\sчас${END}`))) nagMin = 60;
  if (cut(new RegExp(`\\s(?:пока\\sне\\s(?:сделаю|выполню|отмечу|сделает|выполнит|отметит)|до\\sвыполнения)${END}`))) {
    nagMin = nagMin || 15;
  }
  if (nagMin != null) nagMin = Math.max(1, Math.min(nagMin, 24 * 60));

  // --- относительное время
  let rel = null;
  if ((m = cut(new RegExp(`\\sчерез\\s(?:(\\d+(?:\\.\\d+)?)\\s?)?(полчаса|минут[ыу]?|мин|м|час(?:а|ов)?|ч|дн(?:я|ей)|день|д)${END}`)))) {
    const n = m[1] ? parseFloat(m[1]) : 1;
    const u = m[2];
    rel = u === 'полчаса' ? 30 : /^м/.test(u) ? n : /^(ч|час)/.test(u) ? n * 60 : n * 1440;
  }

  // --- дата
  const today = partsIn(now, tz);
  let date = null, wdTarget = null;
  if (cut(new RegExp(`\\sпослезавтра${END}`))) date = addDays(today, 2);
  else if (cut(new RegExp(`\\sзавтра${END}`))) date = addDays(today, 1);
  else if (cut(new RegExp(`\\sсегодня${END}`))) date = { y: today.y, mo: today.mo, d: today.d };
  if (!date && (m = cut(new RegExp(`\\s(?:в|во)\\s(${WD_RE})${END}`)))) wdTarget = WD[m[1]];
  if (!date && (m = cut(new RegExp(`\\s(\\d{1,2})\\.(\\d{1,2})(?:\\.(\\d{2,4}))?${END}`)))) {
    let y = m[3] ? +m[3] : today.y;
    if (y < 100) y += 2000;
    const mo = +m[2], d = +m[1];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      date = { y, mo, d };
      if (!m[3] && localToUtc(y, mo, d, 23, 59, tz) < now) date.y++;
    }
  }
  if ((m = cut(new RegExp(`\\s(утром|днем|вечером|ночью)${END}`)))) defaultTime = defaultTime || PART[m[1]];

  // --- время
  const times = [];
  for (const t of cutAll(new RegExp(`\\s(?:в\\s|к\\s|и\\s)?(\\d{1,2}):(\\d{2})${END}`))) times.push([+t[1], +t[2]]);
  const bareRe = strict
    ? new RegExp(`\\s(?:в|к)\\s(\\d{1,2})(?:\\s?(утра|дня|вечера|ночи|ч|час(?:а|ов)?)${END}|\\s$)`)
    : new RegExp(`\\s(?:в|к|и)\\s(\\d{1,2})(?:\\s?(утра|дня|вечера|ночи|ч|час(?:а|ов)?))?${END}`);
  for (const t of cutAll(bareRe)) {
    let h = +t[1];
    if ((t[2] === 'вечера' || t[2] === 'дня') && h < 12) h += 12;
    if (t[2] === 'ночи' && h === 12) h = 0;
    times.push([h, 0]);
  }
  const valid = times.filter(([h, mi]) => h < 24 && mi < 60);

  // --- сборка
  const out = [];
  if (rel != null) {
    out.push({ ms: now + Math.round(rel * 60000), repeat: 'none' });
  } else {
    let list = valid.length ? valid : (defaultTime ? [defaultTime] : null);
    if (!list && (date || wdTarget != null || weeklyDay != null || repeat !== 'none')) list = [[9, 0]];
    if (list) {
      const wanted = wdTarget ?? weeklyDay;
      for (const [h, mi] of list) {
        let d = date ? { ...date } : { y: today.y, mo: today.mo, d: today.d };
        if (!date && wanted != null) while (weekday(d) !== wanted) d = addDays(d, 1);
        let ms = localToUtc(d.y, d.mo, d.d, h, mi, tz);
        if (!date) {
          let guard = 0;
          while ((ms <= now || (repeat === 'weekdays' && isWeekend(d))) && guard++ < 20) {
            d = addDays(d, wanted != null ? 7 : 1);
            ms = localToUtc(d.y, d.mo, d.d, h, mi, tz);
          }
        }
        out.push({ ms, repeat });
      }
    } else if (nagMin) {
      out.push({ ms: now + nagMin * 60000, repeat: 'none' });
    }
  }
  if (!out.length) return null;

  out.sort((a, b) => a.ms - b.ms);
  let text = o.replace(/\s+/g, ' ').trim()
    .replace(/^(?:напомни(?:ть)?|напоминай)\s*/i, '')
    .replace(/^(?:мне|нам|пожалуйста)\s+/i, '')
    .replace(/^(?:о\s+том\s*,?\s*что|что(?:бы)?|про|о)\s+/i, '')
    .trim();
  return { times: out, nagMin, text };
}
