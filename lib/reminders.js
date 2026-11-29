// Создание и отправка напоминаний
import * as db from './db.js';
import { send } from './tg.js';
import { esc, mention, reminderKeyboard, taskList } from './format.js';
import { fmtWhen, nextRepeat, REPEAT_LABEL, TZ } from './time.js';

export const NAG_MAX = 40; // сколько раз максимум «пинать» подряд

/**
 * Создать напоминания.
 * forUser — кому напоминать, task — задача (или null), text — текст для напоминания без задачи
 * homeChat — чат, откуда пришла команда (для запасной доставки в группу)
 */
export async function createReminders({ forUser, task = null, text = '', times = [], nagMin = null, homeChat, now = Date.now() }) {
  let future = times.filter((x) => x.ms > now + 5000);
  if (!future.length && nagMin) future = [{ ms: now + nagMin * 60000, repeat: 'none' }];
  if (!future.length) return { ok: false, text: '⚠️ Это время уже прошло — укажите другое.' };

  const taskChat = task ? task.chatId : homeChat;
  const target = forUser.dm || Number(taskChat) > 0 ? 'dm' : 'group';
  for (const x of future) {
    await db.addReminder({
      at: x.ms, base: x.ms, repeat: x.repeat || 'none',
      nagMin: nagMin || null, nagLeft: NAG_MAX,
      userId: forUser.id, userName: forUser.name,
      taskChat, taskNo: task ? task.no : null,
      text: task ? task.title : text,
      target, kind: task ? 'task' : 'note',
    });
  }
  const when = future.map((x) => fmtWhen(x.ms) + REPEAT_LABEL[x.repeat || 'none']).join(', ');
  let msg = `⏰ Напомню${forUser.name ? ' ' + esc(forUser.name) : ''}: ${when}`;
  if (nagMin) msg += `\n🔁 Потом каждые ${nagMin} мин, пока не нажмёте «Готово»`;
  if (target === 'group') msg += '\n<i>Чтобы напоминания приходили в личку — напишите боту /start в личные сообщения.</i>';
  return { ok: true, text: msg };
}

async function sendDigest(rem) {
  const chat = rem.taskChat;
  let tasks;
  if (Number(chat) < 0) {
    tasks = (await db.listTasks(chat)).filter((t) => t.status !== 'done');
  } else {
    tasks = await myTasks(rem.userId);
  }
  const { text, keyboard } = taskList(tasks, { title: '☀️ <b>Сводка задач на сегодня</b>', showChat: Number(chat) > 0 });
  await send(Number(chat) < 0 ? chat : rem.userId, text, keyboard ? { reply_markup: keyboard } : {});
}

export async function myTasks(userId) {
  const chats = await db.userChats(userId);
  const all = [];
  for (const c of chats) {
    for (const t of await db.listTasks(c)) {
      if (t.status === 'done') continue;
      if (String(t.chatId) === String(userId) || String(t.assignee?.id) === String(userId)) all.push(t);
    }
  }
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function fire(rem, now = Date.now()) {
  let task = null;
  if (rem.kind === 'task' && rem.taskNo) {
    task = await db.getTask(rem.taskChat, rem.taskNo);
    if (!task || task.status === 'done') { await db.removeReminder(rem.id, rem); return 'skipped'; }
  }

  if (rem.kind === 'digest') {
    await sendDigest(rem);
  } else {
    const user = (await db.getUser(rem.userId)) || { id: rem.userId, name: rem.userName || 'вы' };
    let text = `⏰ <b>Напоминание</b>\n${task ? `<b>#${task.no}</b> ` : ''}${esc(rem.text)}`;
    if (task?.chatTitle && rem.target === 'dm') text += `\n<i>${esc(task.chatTitle)}</i>`;
    if (rem.nagMin) text += `\n<i>🔁 каждые ${rem.nagMin} мин, пока не нажмёте «Готово»</i>`;
    const kb = { reply_markup: reminderKeyboard(rem, task) };
    let sent;
    if (rem.target === 'dm') {
      try {
        sent = await send(rem.userId, text, kb);
      } catch (e) {
        if (Number(rem.taskChat) < 0) sent = await send(rem.taskChat, `${text}\n${mention(user)}`, kb);
        else throw e;
      }
    } else {
      sent = await send(rem.taskChat, `${text}\n${mention(user)}`, kb);
    }
    if (sent && task) await db.setCardRef(sent.chat.id, sent.message_id, task.chatId, task.no);
  }

  // что дальше
  const left = rem.nagLeft ?? NAG_MAX;
  if (rem.nagMin && left > 0) {
    rem.nagLeft = left - 1;
    rem.at = now + rem.nagMin * 60000;
    if (rem.repeat !== 'none') {
      const nr = nextRepeat(rem.base, rem.repeat, TZ, now);
      if (rem.at >= nr) { rem.at = nr; rem.base = nr; rem.nagLeft = NAG_MAX; }
    }
    await db.reschedule(rem);
  } else if (rem.repeat && rem.repeat !== 'none') {
    rem.base = nextRepeat(rem.base, rem.repeat, TZ, now);
    rem.at = rem.base;
    rem.nagLeft = NAG_MAX;
    await db.reschedule(rem);
  } else {
    await db.expireReminder(rem);
  }
  return 'sent';
}

// Вызывается раз в минуту (cron-job.org)
export async function tick(now = Date.now()) {
  const ids = await db.dueReminders(now, 50);
  let sent = 0, failed = 0;
  for (const id of ids) {
    if (!(await db.claim(id))) continue;
    const rem = await db.getReminder(id);
    if (!rem) continue;
    try {
      if ((await fire(rem, now)) === 'sent') sent++;
    } catch (e) {
      failed++;
      console.error('reminder failed', id, e.message);
      rem.fails = (rem.fails || 0) + 1;
      if (rem.fails <= 3) { rem.at = now + 2 * 60000; await db.reschedule(rem); }
      else await db.removeReminder(id, rem);
    }
  }
  return { due: ids.length, sent, failed };
}
