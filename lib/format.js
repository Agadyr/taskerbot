// Тексты и кнопки
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const mention = (u) => `<a href="tg://user?id=${u.id}">${esc(u.name)}</a>`;
export const strip = (s) => String(s).replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const ICON = { open: '🆕', taken: '🔄', done: '✅' };
const ref = (t) => `${t.chatId}:${t.no}`;

export function taskLine(t, { showChat = false } = {}) {
  const title = t.status === 'done' ? `<s>${esc(t.title)}</s>` : esc(t.title);
  const who = t.assignee ? ` — <i>${esc(t.assignee.name)}</i>` : '';
  const chat = showChat && t.chatTitle ? ` · <i>${esc(t.chatTitle)}</i>` : '';
  return `${ICON[t.status] || '•'} <b>#${t.no}</b> ${title}${who}${chat}`;
}

export function taskCard(t) {
  const lines = [`📌 <b>Задача #${t.no}</b>`, t.status === 'done' ? `<s>${esc(t.title)}</s>` : esc(t.title), ''];
  if (t.desc) lines.push(esc(t.desc), '');
  if (t.status === 'open') lines.push('🆕 Свободна — кто возьмётся?');
  if (t.status === 'taken') lines.push(`🔄 Делает: ${mention(t.assignee)}`);
  if (t.status === 'done') lines.push(`✅ Выполнено${t.doneBy ? `: ${esc(t.doneBy.name)}` : ''}`);
  if (t.createdBy) lines.push(`<i>Создал(а): ${esc(t.createdBy.name)}</i>`);
  if (t.comments?.length) {
    lines.push('', ...t.comments.slice(-3).map((c) => `💬 <b>${esc(c.by)}:</b> ${esc(c.text.length > 200 ? c.text.slice(0, 200) + '…' : c.text)}`));
  }
  return lines.join('\n');
}

export function taskKeyboard(t) {
  if (t.status === 'done') {
    return { inline_keyboard: [[{ text: '↩️ Вернуть в работу', callback_data: `reopen:${ref(t)}` }]] };
  }
  const first = t.assignee
    ? { text: '🙅 Отказаться', callback_data: `drop:${ref(t)}` }
    : { text: '🙋 Забрать', callback_data: `take:${ref(t)}` };
  return {
    inline_keyboard: [
      [first, { text: '✅ Готово', callback_data: `done:${ref(t)}` }],
      [{ text: '⏰ Напомнить', callback_data: `rmenu:${ref(t)}` }, { text: '💬 Комментарий', callback_data: `cmt:${ref(t)}` }],
    ],
  };
}

export function remindMenu(t) {
  const c = (code) => `rq:${ref(t)}:${code}`;
  return {
    inline_keyboard: [
      [{ text: '30 мин', callback_data: c('30m') }, { text: '1 час', callback_data: c('1h') }, { text: '3 часа', callback_data: c('3h') }],
      [{ text: 'Вечером 19:00', callback_data: c('eve') }, { text: 'Завтра 9:00', callback_data: c('tom') }],
      [{ text: '🔁 Пинать каждые 15 мин', callback_data: c('nag') }],
      [{ text: '« Назад', callback_data: `rback:${ref(t)}` }],
    ],
  };
}

export function reminderKeyboard(rem, t) {
  const done = t
    ? { text: '✅ Готово', callback_data: `done:${ref(t)}` }
    : { text: '✅ Готово', callback_data: `ack:${rem.id}` };
  return {
    inline_keyboard: [
      [done],
      [
        { text: '😴 10 мин', callback_data: `snz:${rem.id}:10` },
        { text: '😴 1 час', callback_data: `snz:${rem.id}:60` },
        { text: '🔕 Выключить', callback_data: `stop:${rem.id}` },
      ],
    ],
  };
}

// Список задач с кнопками
export function taskList(tasks, { title = '📋 <b>Задачи</b>', showChat = false, empty = 'Открытых задач нет 🎉' } = {}) {
  if (!tasks.length) return { text: `${title}\n\n${empty}`, keyboard: undefined };
  const shown = tasks.slice(0, 30);
  const text = `${title}\n\n${shown.map((t) => taskLine(t, { showChat })).join('\n')}` +
    (tasks.length > shown.length ? `\n…и ещё ${tasks.length - shown.length}` : '');
  const rows = shown.slice(0, 15).map((t) => {
    const row = [];
    if (!t.assignee) row.push({ text: `🙋 #${t.no}`, callback_data: `take:${ref(t)}` });
    row.push({ text: `✅ #${t.no}`, callback_data: `done:${ref(t)}` });
    return row;
  });
  return { text, keyboard: { inline_keyboard: rows } };
}
