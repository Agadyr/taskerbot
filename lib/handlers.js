// Логика бота: команды, кнопки, ИИ
import { tg, send, edit, editMarkup, answerCb, getMe } from './tg.js';
import * as db from './db.js';
import { parseWhen } from './parse.js';
import { aiIntent, aiEnabled, formatTask } from './ai.js';
import { createReminders, myTasks, NAG_MAX } from './reminders.js';
import { createCard, updateCard, addComment, assignPatch, donePatch, listFor } from './trello.js';
import { esc, mention, strip, taskCard, taskKeyboard, remindMenu, taskList } from './format.js';
import { fmtWhen, nextAt, nextRepeat, parseIsoLocal, partsIn, addDays, localToUtc, REPEAT_LABEL, TZ } from './time.js';

const ALLOWED = (process.env.ALLOWED_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);

export const COMMANDS = [
  { command: 'task', description: 'Новая задача: /task купить хлеб' },
  { command: 'list', description: 'Открытые задачи' },
  { command: 'my', description: 'Мои задачи' },
  { command: 'take', description: 'Забрать задачу: /take 3' },
  { command: 'done', description: 'Выполнено: /done 3' },
  { command: 'remind', description: 'Напомнить: /remind 3 завтра 9:00 9:30' },
  { command: 'nag', description: 'Пинать, пока не сделаю: /nag 3 15' },
  { command: 'reminders', description: 'Мои напоминания' },
  { command: 'digest', description: 'Утренняя сводка: /digest 08:00' },
  { command: 'give', description: 'Отдать задачу: /give 3 @user' },
  { command: 'comment', description: 'Комментарий: /comment 3 текст' },
  { command: 'edit', description: 'Изменить: /edit 3 новый текст' },
  { command: 'del', description: 'Удалить задачу' },
  { command: 'clearall', description: 'Удалить ВСЕ задачи' },
  { command: 'help', description: 'Справка' },
];

const HELP = `🤖 <b>Бот-таскер</b>

<b>Задачи</b>
/task купить хлеб — новая задача (просто /task — бот спросит текст). Сложную ИИ разложит по пунктам
Ответьте /task на сообщение друга — оно станет задачей
/task @username купить хлеб завтра 9:00 — сразу назначить и напомнить
/list — открытые задачи · /my — мои
/take 3 — забрать #3 себе · /drop 3 — отказаться
/give 3 @user — отдать задачу (или /give 3 в ответ на сообщение человека)
/done 3 — выполнено · /undo 3 — вернуть в работу
/comment 3 текст — комментарий к задаче
/edit 3 текст — новый заголовок (со второй строки — новое описание)
/del 3 · /clear — убрать выполненные
/clearall — удалить все задачи (с подтверждением)

<b>Напоминания</b>
/remind 3 8:00 8:30 9:00 — несколько раз
/remind 3 завтра 9:00 · /remind 3 через 30 мин
/remind выпить таблетки каждый день 9:00 21:00
/remind 3 по будням 8:00 · /remind 3 в пятницу 18:00 · 05.12 10:00
/nag 3 15 — пинать каждые 15 мин, пока не нажмёте «Готово»
/reminders — список и удаление
/digest 08:00 — утренняя сводка задач · /digest off

<b>ИИ</b>
В личке пишите как человеку: «напомни завтра в 8, 8:30 и 9 позвонить в банк».
В группе — упомяните бота или ответьте на его сообщение:
«@бот Асхат, купи хлеб до вечера, напомни ему в 18:00».
/autodetect on — бот сам ловит задачи из переписки группы.

Кнопки под задачами: 🙋 Забрать · ✅ Готово · ⏰ Напомнить · 💬 Комментарий`;

// ---------- вход ----------
export async function handleUpdate(u) {
  if (u.update_id != null && !(await db.firstTime(u.update_id))) return;
  if (u.callback_query) return onCallback(u.callback_query);
  if (u.my_chat_member) return onMember(u.my_chat_member);
  if (u.message) return onMessage(u.message);
}

async function onMember(m) {
  const added = ['member', 'administrator'].includes(m.new_chat_member?.status) &&
    ['left', 'kicked'].includes(m.old_chat_member?.status);
  if (added && m.chat.type !== 'private') {
    await send(m.chat.id, `👋 Привет! Я буду вести задачи этой группы.\n\nНачните с /task купить хлеб или /help.\nЧтобы я присылал напоминания в личку, каждому нужно один раз написать мне /start в личные сообщения.`);
  }
}

async function onMessage(msg) {
  if (!msg.from || msg.from.is_bot) return;
  const text = (msg.text || msg.caption || '').trim();
  if (!text) return;
  const isPrivate = msg.chat.type === 'private';
  if (isPrivate && ALLOWED.length && !ALLOWED.includes(String(msg.from.id))) {
    return send(msg.chat.id, `Это личный бот 🙂\nВаш id: <code>${msg.from.id}</code>`);
  }
  const me = await getMe();
  const user = await db.saveUser(msg.from, isPrivate);
  await db.track(user.id, msg.chat.id);
  const ctx = { msg, chatId: msg.chat.id, isPrivate, user, me, chatTitle: msg.chat.title || null };

  const cmd = text.match(/^\/([a-zA-Z_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/);
  if (cmd) {
    if (cmd[2] && cmd[2].toLowerCase() !== me.username.toLowerCase()) return;
    return runCommand(ctx, cmd[1].toLowerCase(), (cmd[3] || '').trim());
  }
  // ждём текст задачи после голого /task или текст комментария
  const pending = await db.getPending(ctx.chatId, user.id);
  if (pending) {
    await db.delPending(ctx.chatId, user.id);
    try {
      if (pending.comment) return await announce(ctx, await opComment(ctx, pending.comment, text));
      const { user: assignee, text: t2 } = await extractAssignee(ctx, text);
      const p = parseWhen(t2, { strict: true });
      if (p && p.text) return await opCreate(ctx, { title: p.text, assignee, times: p.times, nagMin: p.nagMin });
      return await opCreate(ctx, { title: t2, assignee });
    } catch (e) {
      if (e instanceof UserError) return reply(ctx, '⚠️ ' + e.message);
      throw e;
    }
  }

  const tag = '@' + me.username.toLowerCase();
  const mentioned = text.toLowerCase().includes(tag);
  const replyToBot = msg.reply_to_message?.from?.id === me.id;
  if (isPrivate || mentioned || replyToBot) {
    const clean = text.replace(new RegExp('@' + me.username, 'ig'), '').trim();
    return runAI(ctx, clean || text, false);
  }
  const settings = await db.getChat(ctx.chatId);
  if (settings.autodetect) return runAI(ctx, text, true);
}

// ---------- общие операции ----------
const reply = (ctx, text, extra = {}) => send(ctx.chatId, text, extra);

async function refreshCard(t) {
  if (t?.card) await edit(t.card.chat, t.card.id, taskCard(t), { reply_markup: taskKeyboard(t) });
}

// отправить результат в текущий чат и, если задача из другого чата, — туда тоже
async function announce(ctx, res, { viaButton = false } = {}) {
  if (!res) return;
  if (viaButton) {
    await answerCb(ctx.cq.id, strip(res.text));
    if (res.t && res.notify !== false) await send(res.t.chatId, res.text);
    return;
  }
  await reply(ctx, res.text);
  if (res.t && String(res.t.chatId) !== String(ctx.chatId) && res.notify !== false) await send(res.t.chatId, res.text);
}

async function loadTask(ref) {
  const t = await db.getTask(ref.chatId, ref.no);
  if (!t) throw new UserError(`Задача #${ref.no} не найдена`);
  return t;
}
class UserError extends Error {}

async function opCreate(ctx, { title, assignee = null, times = [], nagMin = null }) {
  title = String(title || '').trim();
  if (!title) throw new UserError('Пустая задача. Пример: /task купить хлеб');
  const raw = title.slice(0, 2000);
  let desc = '';
  if (aiEnabled()) {
    tg('sendChatAction', { chat_id: ctx.chatId, action: 'typing' }).catch(() => {});
    try {
      const f = await formatTask(raw);
      if (f.title) ({ title, desc } = f);
    } catch (e) {
      console.error('AI error', e.message); // задача создаётся как написана
    }
  }
  title = title.slice(0, 500);
  // ИИ мог исказить смысл, поэтому исходный текст остаётся в карточке Trello
  const cardDesc = [desc, title !== raw && `Исходный текст: ${raw}`].filter(Boolean).join('\n\n');
  const t = await db.createTask(ctx.chatId, {
    title, desc,
    trelloId: await createCard(ctx.chatId, title, assignee, cardDesc),
    createdBy: { id: ctx.user.id, name: ctx.user.name },
    assignee: assignee ? { id: assignee.id, name: assignee.name } : null,
    chatTitle: ctx.chatTitle,
  });
  let extra = '';
  if (times.length || nagMin) {
    const forUser = assignee || ctx.user;
    const r = await createReminders({ forUser, task: t, times, nagMin, homeChat: ctx.chatId });
    extra = '\n\n' + r.text;
  }
  const note = assignee && assignee.id !== ctx.user.id ? `\n\n${mention(assignee)}, это тебе 👆` : '';
  const sent = await reply(ctx, taskCard(t) + extra + note, { reply_markup: taskKeyboard(t) });
  t.card = { chat: sent.chat.id, id: sent.message_id };
  await db.saveTask(t);
  await db.setCardRef(sent.chat.id, sent.message_id, t.chatId, t.no);
  return t;
}

async function opAssign(ctx, ref, who) {
  const t = await loadTask(ref);
  if (t.status === 'done') throw new UserError(`#${t.no} уже выполнена. Верните её: /undo ${t.no}`);
  const prev = t.assignee;
  if (prev && prev.id === who.id) return { t, text: `👌 #${t.no} уже у ${esc(who.name)}`, notify: false };
  t.assignee = { id: who.id, name: who.name };
  t.status = 'taken';
  await db.saveTask(t);
  await updateCard(t, assignPatch(who));
  await refreshCard(t);
  const self = who.id === ctx.user.id;
  const text = self
    ? `🙋 ${mention(who)} взял(а) задачу <b>#${t.no}</b>: ${esc(t.title)}${prev ? ` (была у ${esc(prev.name)})` : ''}`
    : `👉 ${esc(ctx.user.name)} передал(а) <b>#${t.no}</b> ${mention(who)}: ${esc(t.title)}`;
  return { t, text };
}

async function opDrop(ctx, ref) {
  const t = await loadTask(ref);
  if (!t.assignee) return { t, text: `#${t.no} и так свободна`, notify: false };
  const was = t.assignee;
  t.assignee = null;
  t.status = 'open';
  await db.saveTask(t);
  await updateCard(t, assignPatch(null));
  await refreshCard(t);
  return { t, text: `🙅 ${esc(was.name)} больше не делает <b>#${t.no}</b>: ${esc(t.title)} — задача свободна` };
}

async function opDone(ctx, ref) {
  const t = await loadTask(ref);
  if (t.status === 'done') return { t, text: `✅ #${t.no} уже выполнена`, notify: false };
  t.status = 'done';
  t.doneBy = { id: ctx.user.id, name: ctx.user.name };
  t.doneAt = Date.now();
  await db.saveTask(t);
  await updateCard(t, donePatch());
  const n = await db.cancelTaskReminders(t.chatId, t.no);
  await refreshCard(t);
  return { t, text: `✅ ${mention(ctx.user)} выполнил(а) <b>#${t.no}</b>: <s>${esc(t.title)}</s>${n ? `\n🔕 Напоминания сняты (${n})` : ''}` };
}

async function opReopen(ctx, ref) {
  const t = await loadTask(ref);
  if (t.status !== 'done') return { t, text: `#${t.no} и так в работе`, notify: false };
  t.status = t.assignee ? 'taken' : 'open';
  delete t.doneBy; delete t.doneAt;
  await db.saveTask(t);
  await updateCard(t, { closed: false, idList: listFor(t.assignee) });
  await refreshCard(t);
  return { t, text: `↩️ <b>#${t.no}</b> снова в работе: ${esc(t.title)}` };
}

async function opDelete(ctx, ref) {
  const t = await loadTask(ref);
  await db.deleteTask(t.chatId, t.no);
  await updateCard(t, { closed: true });
  if (t.card) await edit(t.card.chat, t.card.id, `🗑 <s>Задача #${t.no}: ${esc(t.title)}</s>`);
  return { t, text: `🗑 Задача <b>#${t.no}</b> удалена`, notify: false };
}

async function opEdit(ctx, ref, title) {
  const t = await loadTask(ref);
  if (!title?.trim()) throw new UserError('Пример: /edit 3 новый текст');
  // первая строка — заголовок, остальные (если есть) заменяют описание
  const [first, ...more] = title.trim().split('\n');
  t.title = first.slice(0, 500);
  if (more.length) t.desc = more.join('\n').trim().slice(0, 1500);
  await db.saveTask(t);
  await updateCard(t, more.length ? { name: t.title, desc: t.desc } : { name: t.title });
  await refreshCard(t);
  return { t, text: `✏️ <b>#${t.no}</b> теперь: ${esc(t.title)}`, notify: false };
}

async function opComment(ctx, ref, text) {
  text = String(text || '').trim().slice(0, 1000);
  if (!text) throw new UserError('Пустой комментарий. Пример: /comment 3 уже заказал');
  const t = await loadTask(ref);
  t.comments = [...(t.comments || []), { by: ctx.user.name, text }];
  await db.saveTask(t);
  await addComment(t, ctx.user.name, text);
  await refreshCard(t);
  return { t, text: `💬 ${esc(ctx.user.name)} о задаче <b>#${t.no}</b> (${esc(t.title)}): ${esc(text)}` };
}

async function askComment(ctx, ref) {
  const t = await loadTask(ref);
  await db.setPending(ctx.chatId, ctx.user.id, { comment: { chatId: t.chatId, no: t.no } });
  return reply(ctx, `💬 ${mention(ctx.user)}, комментарий к <b>#${t.no}</b> (${esc(t.title)})? Напишите следующим сообщением.`, {
    reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Комментарий…' },
  });
}

async function opList(ctx, scope = 'all', editMsg = null) {
  let tasks, title, showChat = false;
  if (ctx.isPrivate) {
    tasks = await myTasks(ctx.user.id);
    title = '📋 <b>Мои задачи</b>';
    showChat = true;
  } else {
    tasks = (await db.listTasks(ctx.chatId)).filter((t) => t.status !== 'done');
    if (scope === 'mine') {
      tasks = tasks.filter((t) => String(t.assignee?.id) === String(ctx.user.id));
      title = `📋 <b>Задачи ${esc(ctx.user.name)}</b>`;
    } else title = '📋 <b>Открытые задачи</b>';
  }
  const { text, keyboard } = taskList(tasks, { title, showChat });
  const extra = { reply_markup: keyboard || { inline_keyboard: [] } };
  if (editMsg) return edit(editMsg.chat.id, editMsg.message_id, text, extra);
  return reply(ctx, text, keyboard ? { reply_markup: keyboard } : {});
}

async function opReminders(ctx, editMsg = null) {
  const rems = await db.userReminders(ctx.user.id);
  let text, keyboard;
  if (!rems.length) {
    text = '🔕 Активных напоминаний нет';
  } else {
    const shown = rems.slice(0, 24);
    text = '⏰ <b>Мои напоминания</b>\n\n' + shown.map((x, i) => {
      const what = x.kind === 'digest' ? '☀️ сводка задач' : `${x.taskNo ? `#${x.taskNo} ` : ''}${esc(x.text)}`;
      const nag = x.nagMin ? ` 🔁${x.nagMin}м` : '';
      return `${i + 1}. ${fmtWhen(x.at)}${REPEAT_LABEL[x.repeat || 'none']} — ${what}${nag}`;
    }).join('\n') + '\n\nНажмите ❌, чтобы удалить:';
    const btns = shown.map((x, i) => ({ text: `❌ ${i + 1}`, callback_data: `rdel:${x.id}` }));
    const rows = [];
    for (let i = 0; i < btns.length; i += 4) rows.push(btns.slice(i, i + 4));
    keyboard = { inline_keyboard: rows };
  }
  const extra = { reply_markup: keyboard || { inline_keyboard: [] } };
  if (editMsg) return edit(editMsg.chat.id, editMsg.message_id, text, extra);
  return reply(ctx, text, keyboard ? { reply_markup: keyboard } : {});
}

// ---------- разбор аргументов ----------
async function resolveRef(ctx, arg) {
  const m = arg.match(/^#?(\d{1,6})(?:\s+([\s\S]*))?$/);
  if (m) {
    const ref = { chatId: ctx.chatId, no: +m[1], rest: (m[2] || '').trim() };
    if (await db.getTask(ref.chatId, ref.no)) return ref;
  }
  const rt = ctx.msg?.reply_to_message;
  if (rt) {
    const ref = await db.getCardRef(ctx.chatId, rt.message_id);
    if (ref) return { ...ref, rest: arg };
  }
  if (m) return { chatId: ctx.chatId, no: +m[1], rest: (m[2] || '').trim(), missing: true };
  return null;
}

async function extractAssignee(ctx, text) {
  const m = text.match(/(^|\s)@(\w{3,})/);
  if (!m || m[2].toLowerCase() === ctx.me.username.toLowerCase()) return { user: null, text };
  const user = await db.findUser(m[2]);
  if (!user) throw new UserError(`@${esc(m[2])} ещё не писал(а) в этом чате — пусть напишет любое сообщение, тогда смогу назначить.`);
  return { user, text: text.replace(m[0], ' ').replace(/\s+/g, ' ').trim() };
}

// ---------- команды ----------
async function runCommand(ctx, cmd, arg) {
  try {
    switch (cmd) {
      case 'start':
      case 'help':
        return reply(ctx, (cmd === 'start' && ctx.isPrivate ? '👋 Готово, теперь напоминания будут приходить сюда в личку.\n\n' : '') + HELP);
      case 'id':
      case 'whoami':
        return reply(ctx, `Ваш id: <code>${ctx.user.id}</code>\nЧат: <code>${ctx.chatId}</code>`);

      case 'task': case 't': case 'add': {
        const rt = ctx.msg.reply_to_message;
        const fromOther = rt && rt.from?.id !== ctx.me.id; // сообщения самого бота задачей не делаем
        let title = arg || (fromOther ? rt.text || rt.caption : '') || '';
        if (!title) {
          await db.setPending(ctx.chatId, ctx.user.id, 'task');
          return reply(ctx, `✍️ ${mention(ctx.user)}, что за задача? Напишите следующим сообщением.\n<i>Можно сразу со временем: «купить хлеб завтра 9:00»</i>`, {
            reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Текст задачи…' },
            reply_parameters: { message_id: ctx.msg.message_id, allow_sending_without_reply: true },
          });
        }
        const { user: assignee, text } = await extractAssignee(ctx, title);
        const p = arg ? parseWhen(text, { strict: true }) : null;
        if (p && p.text) return opCreate(ctx, { title: p.text, assignee, times: p.times, nagMin: p.nagMin });
        return opCreate(ctx, { title: text, assignee });
      }

      case 'list': case 'l': case 'tasks':
        return opList(ctx, 'all');
      case 'my': case 'mine':
        return opList(ctx, 'mine');

      case 'take': case 'drop': case 'done': case 'undo': case 'reopen': case 'del': case 'delete': case 'edit': {
        const ref = await resolveRef(ctx, arg);
        if (!ref) return reply(ctx, `Укажите номер задачи: /${cmd} 3 (или ответьте командой на карточку задачи)`);
        const ops = {
          take: () => opAssign(ctx, ref, ctx.user), drop: () => opDrop(ctx, ref),
          done: () => opDone(ctx, ref), undo: () => opReopen(ctx, ref), reopen: () => opReopen(ctx, ref),
          del: () => opDelete(ctx, ref), delete: () => opDelete(ctx, ref), edit: () => opEdit(ctx, ref, ref.rest),
        };
        return announce(ctx, await ops[cmd]());
      }

      case 'comment': {
        const ref = await resolveRef(ctx, arg);
        if (!ref) return reply(ctx, 'Пример: /comment 3 уже заказал (или ответьте /comment на карточку задачи)');
        if (!ref.rest) return await askComment(ctx, ref);
        return announce(ctx, await opComment(ctx, ref, ref.rest));
      }

      case 'give': case 'assign': {
        const ref = await resolveRef(ctx, arg);
        if (!ref) return reply(ctx, 'Пример: /give 3 @username');
        let who = null;
        const um = (ref.rest || '').match(/@?(\w{3,})/);
        if (um) who = await db.findUser(um[1]);
        if (!who && ctx.msg.reply_to_message?.from && !ctx.msg.reply_to_message.from.is_bot) {
          who = await db.saveUser(ctx.msg.reply_to_message.from, false);
        }
        if (!who) return reply(ctx, 'Не знаю такого человека 🤷 Он должен хоть раз написать в группе. Или ответьте /give 3 на его сообщение.');
        return announce(ctx, await opAssign(ctx, ref, who));
      }

      case 'remind': case 'r':
        return cmdRemind(ctx, arg);

      case 'nag': {
        const m = arg.match(/^#?(\d+)(?:\s+(\d+))?/);
        const ref = m ? { chatId: ctx.chatId, no: +m[1] } : await resolveRef(ctx, arg);
        if (!ref) return reply(ctx, 'Пример: /nag 3 15 — напоминать про #3 каждые 15 минут, пока не нажмёте «Готово»');
        const t = await loadTask(ref);
        const min = Math.max(1, Math.min(+(m?.[2] || 15), 1440));
        const r = await createReminders({ forUser: ctx.user, task: t, nagMin: min, homeChat: ctx.chatId });
        return reply(ctx, `<b>#${t.no}</b> ${esc(t.title)}\n${r.text}`);
      }

      case 'reminders': case 'rems':
        return opReminders(ctx);

      case 'digest':
        return cmdDigest(ctx, arg);

      case 'autodetect': case 'auto': {
        if (ctx.isPrivate) return reply(ctx, 'Это для групп.');
        const on = !/^(off|выкл|нет|0)$/i.test(arg.trim());
        await db.setChat(ctx.chatId, { autodetect: on });
        return reply(ctx, on
          ? '👀 Автопоиск включён: если в переписке появится поручение («надо купить…», «Асхат, сделай…») — сам создам задачу.\n\n<i>Важно: у бота должен быть выключен Privacy Mode (@BotFather → /setprivacy → Disable), после этого удалите и заново добавьте бота в группу.</i>'
          : '🙈 Автопоиск выключен. Задачи — через /task или упоминание бота.');
      }

      case 'clearall': case 'wipe': case 'deleteall': {
        const n = (await db.listTasks(ctx.chatId)).length;
        if (!n) return reply(ctx, 'Задач и так нет 🙂');
        return reply(ctx, `🗑 Удалить <b>все задачи</b> (${n}) в этом чате вместе с их напоминаниями? Нумерация начнётся заново с #1.`, {
          reply_markup: { inline_keyboard: [[
            { text: '🗑 Да, удалить всё', callback_data: `wipe:${ctx.chatId}:${ctx.user.id}` },
            { text: 'Отмена', callback_data: `wipeno:${ctx.chatId}` },
          ]] },
        });
      }

      case 'clear': {
        const tasks = (await db.listTasks(ctx.chatId)).filter((t) => t.status === 'done');
        for (const t of tasks) await db.deleteTask(t.chatId, t.no);
        return reply(ctx, `🧹 Убрал выполненные задачи: ${tasks.length}`);
      }

      default:
        return; // неизвестные команды молча игнорируем (могут быть для других ботов)
    }
  } catch (e) {
    if (e instanceof UserError) return reply(ctx, '⚠️ ' + e.message);
    throw e;
  }
}

async function cmdRemind(ctx, arg) {
  if (!arg) {
    return reply(ctx, 'Примеры:\n/remind 3 8:00 8:30 9:00\n/remind 3 завтра 9:00\n/remind 3 через 30 мин\n/remind позвонить маме вечером\n/remind выпить таблетки каждый день 9:00 21:00');
  }
  const ref = await resolveRef(ctx, arg);
  let task = null, whenStr = arg;
  if (ref && !ref.missing) { task = await loadTask(ref); whenStr = ref.rest; }
  if (task && !whenStr) {
    return reply(ctx, `Когда напомнить про <b>#${task.no}</b>?`, { reply_markup: remindMenu(task) });
  }
  const p = parseWhen(whenStr);
  if (p && p.times.length) {
    if (!task && !p.text) return reply(ctx, 'О чём напомнить? Пример: /remind позвонить маме завтра 9:00');
    const r = await createReminders({ forUser: ctx.user, task, text: p.text, times: p.times, nagMin: p.nagMin, homeChat: ctx.chatId });
    return reply(ctx, (task ? `<b>#${task.no}</b> ${esc(task.title)}\n` : `📝 ${esc(p.text)}\n`) + r.text);
  }
  if (aiEnabled()) return runAI(ctx, `Напомни ${task ? `про задачу ref ${task.no} ` : ''}${whenStr}`, false);
  return reply(ctx, '🤔 Не понял время. Примеры: 9:00, завтра 9:00, через 30 мин, в пятницу 18:00, каждый день 8:00');
}

async function cmdDigest(ctx, arg) {
  const old = await db.getDigest(ctx.chatId);
  if (old) await db.removeReminder(String(old));
  if (/^(off|выкл|нет|стоп|0)$/i.test(arg.trim())) {
    await db.setDigest(ctx.chatId, null);
    return reply(ctx, '☀️ Утренняя сводка выключена');
  }
  const m = arg.match(/(\d{1,2})(?::(\d{2}))?/);
  const h = m ? Math.min(+m[1], 23) : 9, mi = m && m[2] ? Math.min(+m[2], 59) : 0;
  const at = nextAt(h, mi);
  const rem = await db.addReminder({
    at, base: at, repeat: 'daily', nagMin: null, kind: 'digest',
    userId: ctx.user.id, userName: ctx.user.name, taskChat: ctx.chatId, taskNo: null,
    text: 'Сводка задач', target: ctx.isPrivate ? 'dm' : 'group',
  });
  await db.setDigest(ctx.chatId, rem.id);
  return reply(ctx, `☀️ Каждый день в ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')} пришлю ${ctx.isPrivate ? 'ваши задачи' : 'список открытых задач группы'}. Первый раз — ${fmtWhen(at)}.\nВыключить: /digest off`);
}

// ---------- ИИ ----------
async function aiTasks(ctx) {
  if (ctx.isPrivate) {
    return (await myTasks(ctx.user.id)).map((t) => ({
      ref: String(t.chatId) === String(ctx.chatId) ? String(t.no) : `${t.chatId}:${t.no}`,
      title: t.title, assignee: t.assignee?.name, chat: t.chatTitle || (String(t.chatId) === String(ctx.chatId) ? 'личные' : ''),
    }));
  }
  return (await db.listTasks(ctx.chatId)).filter((t) => t.status !== 'done')
    .map((t) => ({ ref: String(t.no), title: t.title, assignee: t.assignee?.name }));
}

function refFromAi(ctx, ref) {
  const s = String(ref ?? '').replace(/^#/, '').trim();
  let m = s.match(/^(-?\d+):(\d+)$/);
  if (m) return { chatId: +m[1], no: +m[2] };
  m = s.match(/^(\d+)$/);
  if (m) return { chatId: ctx.chatId, no: +m[1] };
  throw new UserError('Не понял, о какой задаче речь. Укажите номер, например #3.');
}

async function userFromAi(ctx, a) {
  if (a == null || a === '' || a === 'null') return null;
  if (a === 'me') return ctx.user;
  const u = await db.findUser(a);
  if (!u) throw new UserError('Не знаю этого человека — пусть напишет что-нибудь в группе.');
  return u;
}

function timesFromAi(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => ({ ms: parseIsoLocal(x?.at, TZ), repeat: ['daily', 'weekdays', 'weekly'].includes(x?.repeat) ? x.repeat : 'none' }))
    .filter((x) => x.ms);
}
const nagFromAi = (n) => (Number(n) > 0 ? Math.min(Math.round(Number(n)), 1440) : null);

async function runAI(ctx, text, passive) {
  if (!aiEnabled()) {
    if (!passive) await reply(ctx, '🤖 ИИ не подключён (нет AI_API_KEY). Пользуйтесь командами — /help');
    return;
  }
  if (!passive) tg('sendChatAction', { chat_id: ctx.chatId, action: 'typing' }).catch(() => {});
  let res;
  try {
    res = await aiIntent({
      text, passive, isPrivate: ctx.isPrivate, chatTitle: ctx.chatTitle,
      author: { id: ctx.user.id, name: ctx.user.name },
      members: ctx.isPrivate ? [] : await db.chatMembers(ctx.chatId),
      tasks: await aiTasks(ctx),
      replyText: ctx.msg?.reply_to_message?.text || ctx.msg?.reply_to_message?.caption,
    });
  } catch (e) {
    console.error('AI error', e.message);
    if (!passive) await reply(ctx, `🤖 ИИ сейчас недоступен (${esc(e.message).slice(0, 120)}).\nКоманды работают всегда — /help`);
    return;
  }

  let actions = res.actions.slice(0, 8);
  if (passive) actions = actions.filter((a) => a?.type === 'create').slice(0, 2);
  const outs = [];
  for (const a of actions) {
    try {
      const out = await execAction(ctx, a);
      if (out) outs.push(out);
    } catch (e) {
      if (e instanceof UserError) { if (!passive) outs.push('⚠️ ' + e.message); }
      else { console.error('action error', a, e); if (!passive) outs.push('⚠️ Ошибка: ' + esc(e.message)); }
    }
  }
  if (outs.length) await reply(ctx, outs.join('\n\n'));
  else if (!passive && !actions.length) await reply(ctx, esc(res.reply || 'Не совсем понял 🤔 Попробуйте сформулировать иначе или гляньте /help'));
}

async function execAction(ctx, a) {
  switch (a?.type) {
    case 'create': {
      const assignee = await userFromAi(ctx, a.assignee);
      await opCreate(ctx, { title: a.title, assignee, times: timesFromAi(a.reminders), nagMin: nagFromAi(a.nag_minutes) });
      return null;
    }
    case 'take': return fromOp(ctx, await opAssign(ctx, refFromAi(ctx, a.ref), ctx.user));
    case 'assign': {
      const who = await userFromAi(ctx, a.assignee);
      if (!who) throw new UserError('Кому отдать задачу?');
      return fromOp(ctx, await opAssign(ctx, refFromAi(ctx, a.ref), who));
    }
    case 'unassign': return fromOp(ctx, await opDrop(ctx, refFromAi(ctx, a.ref)));
    case 'done': return fromOp(ctx, await opDone(ctx, refFromAi(ctx, a.ref)));
    case 'reopen': return fromOp(ctx, await opReopen(ctx, refFromAi(ctx, a.ref)));
    case 'delete': return fromOp(ctx, await opDelete(ctx, refFromAi(ctx, a.ref)));
    case 'edit': return fromOp(ctx, await opEdit(ctx, refFromAi(ctx, a.ref), a.title));
    case 'comment': return fromOp(ctx, await opComment(ctx, refFromAi(ctx, a.ref), a.text));
    case 'remind': {
      const task = a.ref != null && a.ref !== '' ? await loadTask(refFromAi(ctx, a.ref)) : null;
      const text = task ? task.title : String(a.text || '').trim();
      if (!task && !text) throw new UserError('О чём напомнить?');
      const times = timesFromAi(a.reminders);
      const nagMin = nagFromAi(a.nag_minutes);
      if (!times.length && !nagMin) throw new UserError('Не понял, когда напомнить.');
      const r = await createReminders({ forUser: ctx.user, task, text, times, nagMin, homeChat: ctx.chatId });
      return (task ? `<b>#${task.no}</b> ${esc(task.title)}\n` : `📝 ${esc(text)}\n`) + r.text;
    }
    case 'cancel_reminders': {
      const ref = refFromAi(ctx, a.ref);
      const n = await db.cancelTaskReminders(ref.chatId, ref.no);
      return `🔕 Снял напоминания по #${ref.no}: ${n}`;
    }
    case 'list': await opList(ctx, a.scope === 'mine' ? 'mine' : 'all'); return null;
    case 'show_reminders': await opReminders(ctx); return null;
    default: return null;
  }
}

// результат операции из ИИ: текст для текущего чата + уведомление в чат задачи
async function fromOp(ctx, res) {
  if (res.t && String(res.t.chatId) !== String(ctx.chatId) && res.notify !== false) await send(res.t.chatId, res.text);
  return res.text;
}

// ---------- кнопки ----------
async function onCallback(cq) {
  const data = cq.data || '';
  const [kind, a, b, c] = data.split(':');
  const msg = cq.message;
  const isPrivate = msg?.chat?.type === 'private';
  if (isPrivate && ALLOWED.length && !ALLOWED.includes(String(cq.from.id))) return answerCb(cq.id, 'Это личный бот');
  const user = await db.saveUser(cq.from, isPrivate);
  const me = await getMe();
  const ctx = { cq, msg, chatId: msg?.chat?.id, isPrivate, user, me, chatTitle: msg?.chat?.title || null };
  const ref = { chatId: +a, no: +b };

  try {
    switch (kind) {
      case 'take': return afterButton(ctx, await opAssign(ctx, ref, user), ref);
      case 'drop': {
        const t = await loadTask(ref);
        if (t.assignee && t.assignee.id !== user.id) return answerCb(cq.id, `Задачу делает ${t.assignee.name}`, true);
        return afterButton(ctx, await opDrop(ctx, ref), ref);
      }
      case 'done': return afterButton(ctx, await opDone(ctx, ref), ref);
      case 'reopen': return afterButton(ctx, await opReopen(ctx, ref), ref);

      case 'cmt':
        await askComment(ctx, ref);
        return answerCb(cq.id);
      case 'rmenu': {
        const t = await loadTask(ref);
        await editMarkup(msg.chat.id, msg.message_id, remindMenu(t));
        return answerCb(cq.id, 'Когда напомнить?');
      }
      case 'rback': {
        const t = await loadTask(ref);
        await editMarkup(msg.chat.id, msg.message_id, taskKeyboard(t));
        return answerCb(cq.id);
      }
      case 'rq': {
        const t = await loadTask(ref);
        const now = Date.now();
        let times = [], nagMin = null;
        if (c === '30m') times = [{ ms: now + 30 * 60000 }];
        else if (c === '1h') times = [{ ms: now + 60 * 60000 }];
        else if (c === '3h') times = [{ ms: now + 180 * 60000 }];
        else if (c === 'eve') times = [{ ms: nextAt(19, 0) }];
        else if (c === 'tom') { const d = addDays(partsIn(now), 1); times = [{ ms: localToUtc(d.y, d.mo, d.d, 9, 0) }]; }
        else if (c === 'nag') nagMin = 15;
        times = times.map((x) => ({ ...x, repeat: 'none' }));
        const r = await createReminders({ forUser: user, task: t, times, nagMin, homeChat: ctx.chatId });
        if (/^📌/.test(msg.text || '')) await editMarkup(msg.chat.id, msg.message_id, taskKeyboard(t));
        else await editMarkup(msg.chat.id, msg.message_id, { inline_keyboard: [] });
        return answerCb(cq.id, strip(r.text).split('\n')[0], false);
      }

      case 'snz': {
        const rem = await db.getReminder(a);
        if (!rem) return answerCb(cq.id, 'Напоминание устарело', true);
        const min = Math.max(1, +b || 10);
        const at = Date.now() + min * 60000;
        if (await db.isScheduled(rem.id)) {
          rem.at = at;
          await db.reschedule(rem);
        } else {
          const { id, ...copy } = rem;
          await db.addReminder({ ...copy, at, base: at, repeat: 'none', nagLeft: NAG_MAX });
        }
        await editMarkup(msg.chat.id, msg.message_id, { inline_keyboard: [] });
        return answerCb(cq.id, `😴 Напомню через ${min >= 60 ? min / 60 + ' ч' : min + ' мин'}`);
      }
      case 'ack': {
        const rem = await db.getReminder(a);
        if (rem && rem.repeat && rem.repeat !== 'none') {
          rem.base = nextRepeat(rem.base, rem.repeat);
          rem.at = rem.base;
          rem.nagLeft = NAG_MAX;
          await db.reschedule(rem);
        } else if (rem) {
          await db.removeReminder(rem.id, rem);
        }
        await edit(msg.chat.id, msg.message_id, (msg.text ? esc(msg.text.split('\n').slice(0, 2).join('\n')) : '⏰') + '\n\n✅ Готово', { reply_markup: { inline_keyboard: [] } });
        return answerCb(cq.id, rem?.repeat && rem.repeat !== 'none' ? `👍 Следующее: ${fmtWhen(rem.at)}` : '👍');
      }
      case 'stop': {
        await db.removeReminder(a);
        await editMarkup(msg.chat.id, msg.message_id, { inline_keyboard: [] });
        return answerCb(cq.id, '🔕 Напоминание выключено');
      }
      case 'wipe': {
        if (String(user.id) !== String(b)) return answerCb(cq.id, 'Подтвердить может только тот, кто запросил удаление', true);
        const open = (await db.listTasks(+a)).filter((t) => t.status !== 'done');
        const n = await db.wipeChat(+a);
        // shortcut: все карточки одним залпом, при 100+ открытых задачах упрёмся в лимит Trello (100 запросов / 10 с)
        await Promise.all(open.map((t) => updateCard(t, { closed: true })));
        await edit(msg.chat.id, msg.message_id, `🗑 Удалено задач: ${n}. Начинаем с чистого листа — следующая будет #1.`, { reply_markup: { inline_keyboard: [] } });
        return answerCb(cq.id, 'Готово');
      }
      case 'wipeno': {
        await edit(msg.chat.id, msg.message_id, 'Отменено 👌', { reply_markup: { inline_keyboard: [] } });
        return answerCb(cq.id);
      }
      case 'rdel': {
        await db.removeReminder(a);
        await opReminders(ctx, msg);
        return answerCb(cq.id, '🗑 Удалено');
      }
      default:
        return answerCb(cq.id);
    }
  } catch (e) {
    if (e instanceof UserError) return answerCb(cq.id, e.message, true);
    console.error('callback error', e);
    return answerCb(cq.id, 'Ошибка: ' + e.message, true);
  }
}

// после нажатия кнопки: ответ во всплывашке, уведомление в группу, обновить сообщение
async function afterButton(ctx, res, ref) {
  await answerCb(ctx.cq.id, strip(res.text).split('\n')[0]);
  const msg = ctx.msg;
  const isCard = res.t?.card && res.t.card.chat === msg.chat.id && res.t.card.id === msg.message_id;
  // в чат задачи — короткое уведомление (чтобы друг увидел)
  if (res.notify !== false) await send(res.t.chatId, res.text);
  if (isCard) return;
  const text = msg.text || '';
  if (/^(📋|☀️)/.test(text)) {
    if (/^☀️/.test(text) || ctx.isPrivate) {
      const tasks = Number(msg.chat.id) < 0
        ? (await db.listTasks(msg.chat.id)).filter((t) => t.status !== 'done')
        : await myTasks(ctx.user.id);
      const { text: t2, keyboard } = taskList(tasks, { title: text.split('\n')[0].includes('Сводка') ? '☀️ <b>Сводка задач на сегодня</b>' : '📋 <b>Мои задачи</b>', showChat: Number(msg.chat.id) > 0 });
      return edit(msg.chat.id, msg.message_id, t2, { reply_markup: keyboard || { inline_keyboard: [] } });
    }
    return opList(ctx, /Задачи /.test(text) ? 'mine' : 'all', msg);
  }
  if (/^⏰/.test(text)) {
    const status = res.t.status === 'done' ? '✅ Выполнено' : res.t.status === 'taken' ? `🔄 Делает ${res.t.assignee.name}` : '🆕 Свободна';
    return edit(msg.chat.id, msg.message_id, `${esc(text.split('\n').slice(0, 2).join('\n'))}\n\n${status}`, {
      reply_markup: res.t.status === 'done' ? { inline_keyboard: [] } : msg.reply_markup,
    });
  }
  if (/^📌/.test(text) && res.t) return edit(msg.chat.id, msg.message_id, taskCard(res.t), { reply_markup: taskKeyboard(res.t) });
}
