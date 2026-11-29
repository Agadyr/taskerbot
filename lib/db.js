// Хранилище: Upstash Redis
import { Redis } from '@upstash/redis';

let client = null;
export function r() {
  if (!client) {
    client = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN,
    });
  }
  return client;
}
export function setRedis(c) { client = c; } // для тестов

const K = {
  task: (c, n) => `t:${c}:${n}`,
  seq: (c) => `seq:${c}`,
  idx: (c) => `ti:${c}`,
  user: (id) => `u:${id}`,
  uname: (u) => `un:${u.toLowerCase()}`,
  userChats: (id) => `uc:${id}`,
  chatUsers: (c) => `cu:${c}`,
  chatSet: (c) => `cs:${c}`,
  card: (c, m) => `cm:${c}:${m}`,
  rem: (id) => `r:${id}`,
  queue: 'rq',
  taskRems: (c, n) => `tr:${c}:${n}`,
  userRems: (id) => `ur:${id}`,
  digest: (c) => `dg:${c}`,
  upd: (id) => `upd:${id}`,
};

// --- защита от повторной доставки одного апдейта
export async function firstTime(updateId) {
  const ok = await r().set(K.upd(updateId), 1, { nx: true, ex: 3600 });
  return ok === 'OK' || ok === true;
}

// --- пользователи
export async function saveUser(from, isPrivate) {
  const old = (await r().get(K.user(from.id))) || {};
  const u = {
    id: from.id,
    name: [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || String(from.id),
    username: from.username || null,
    dm: Boolean(old.dm || isPrivate),
  };
  if (JSON.stringify(u) !== JSON.stringify(old)) {
    await r().set(K.user(u.id), u);
    if (u.username) await r().set(K.uname(u.username), u.id);
  }
  return u;
}
export const getUser = (id) => r().get(K.user(id));
export async function findUser(ref) {
  if (ref == null) return null;
  const s = String(ref).trim().replace(/^@/, '');
  if (/^\d+$/.test(s)) return getUser(s);
  const id = await r().get(K.uname(s));
  return id ? getUser(id) : null;
}
export async function track(userId, chatId) {
  await Promise.all([r().sadd(K.userChats(userId), String(chatId)), r().sadd(K.chatUsers(chatId), String(userId))]);
}
export async function chatMembers(chatId) {
  const ids = await r().smembers(K.chatUsers(chatId));
  if (!ids.length) return [];
  return (await r().mget(...ids.map((id) => K.user(id)))).filter(Boolean);
}
export const userChats = (id) => r().smembers(K.userChats(id));

// --- настройки чата
export async function getChat(c) { return (await r().get(K.chatSet(c))) || {}; }
export async function setChat(c, patch) { const cur = await getChat(c); await r().set(K.chatSet(c), { ...cur, ...patch }); }

// --- задачи
export async function createTask(chatId, data) {
  const no = await r().incr(K.seq(chatId));
  const t = { no, chatId, status: data.assignee ? 'taken' : 'open', createdAt: Date.now(), ...data };
  await r().set(K.task(chatId, no), t);
  await r().zadd(K.idx(chatId), { score: t.createdAt, member: String(no) });
  return t;
}
export const getTask = (c, n) => r().get(K.task(c, n));
export const saveTask = (t) => r().set(K.task(t.chatId, t.no), t);
export async function deleteTask(c, n) {
  await cancelTaskReminders(c, n);
  await r().del(K.task(c, n));
  await r().zrem(K.idx(c), String(n));
}
export async function listTasks(c) {
  const nos = await r().zrange(K.idx(c), 0, -1);
  if (!nos.length) return [];
  return (await r().mget(...nos.map((n) => K.task(c, n)))).filter(Boolean);
}

// сообщение-карточка -> задача (чтобы работали ответы reply на карточку)
export const setCardRef = (chat, msgId, taskChat, no) =>
  r().set(K.card(chat, msgId), { chatId: taskChat, no }, { ex: 60 * 60 * 24 * 60 });
export const getCardRef = (chat, msgId) => r().get(K.card(chat, msgId));

// --- напоминания
const newId = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export async function addReminder(rem) {
  rem.id = rem.id || newId();
  await r().set(K.rem(rem.id), rem);
  await r().zadd(K.queue, { score: rem.at, member: rem.id });
  await r().sadd(K.userRems(rem.userId), rem.id);
  if (rem.taskNo) await r().sadd(K.taskRems(rem.taskChat, rem.taskNo), rem.id);
  return rem;
}
export const getReminder = (id) => r().get(K.rem(id));
export async function reschedule(rem) {
  await r().set(K.rem(rem.id), rem);
  await r().zadd(K.queue, { score: rem.at, member: rem.id });
}
export async function isScheduled(id) { return (await r().zscore(K.queue, id)) != null; }
async function unindex(rem) {
  await r().srem(K.userRems(rem.userId), rem.id);
  if (rem.taskNo) await r().srem(K.taskRems(rem.taskChat, rem.taskNo), rem.id);
}
export async function removeReminder(id, rem) {
  rem = rem || (await getReminder(id));
  await r().zrem(K.queue, id);
  await r().del(K.rem(id));
  if (rem) await unindex(rem);
}
// одноразовое отработало: держим 2 дня, чтобы работала кнопка «отложить»
export async function expireReminder(rem) {
  await r().zrem(K.queue, rem.id);
  await r().set(K.rem(rem.id), rem, { ex: 60 * 60 * 48 });
  await unindex(rem);
}
export async function cancelTaskReminders(c, n) {
  const ids = await r().smembers(K.taskRems(c, n));
  for (const id of ids) await removeReminder(String(id));
  await r().del(K.taskRems(c, n));
  return ids.length;
}
export async function userReminders(userId) {
  const ids = (await r().smembers(K.userRems(userId))).map(String);
  if (!ids.length) return [];
  const rems = await r().mget(...ids.map((id) => K.rem(id)));
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    if (rems[i] && (await isScheduled(ids[i]))) out.push(rems[i]);
    else if (!rems[i]) await r().srem(K.userRems(userId), ids[i]);
  }
  return out.sort((a, b) => a.at - b.at);
}
export async function dueReminders(now, count = 50) {
  return (await r().zrange(K.queue, 0, now, { byScore: true, offset: 0, count })).map(String);
}
// забрать напоминание (атомарно, чтобы не отправить дважды)
export async function claim(id) { return (await r().zrem(K.queue, id)) === 1; }

// «жду текст задачи» после голого /task
export const setPending = (c, u, what) => r().set(`pend:${c}:${u}`, what, { ex: 600 });
export const getPending = (c, u) => r().get(`pend:${c}:${u}`);
export const delPending = (c, u) => r().del(`pend:${c}:${u}`);

// удалить все задачи чата и начать нумерацию заново
export async function wipeChat(c) {
  const tasks = await listTasks(c);
  for (const t of tasks) await deleteTask(c, t.no);
  await r().del(K.seq(c));
  await r().del(K.idx(c));
  return tasks.length;
}

export const getDigest = (c) => r().get(K.digest(c));
export const setDigest = (c, id) => (id ? r().set(K.digest(c), id) : r().del(K.digest(c)));
