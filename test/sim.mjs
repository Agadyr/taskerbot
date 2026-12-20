// Симуляция без интернета: фейковые Redis, Telegram и ИИ.  Запуск: npm test
process.env.BOT_TOKEN = 'TEST';
process.env.SECRET = 'testsecret123';
process.env.AI_API_KEY = 'fake';
process.env.TRELLO_KEY = 'k';
process.env.TRELLO_TOKEN = 't';
process.env.TRELLO_LIST_ID = 'list1';
process.env.TRELLO_DOING_LIST_ID = 'doing';
process.env.TRELLO_DONE_LIST_ID = 'done';
process.env.TRELLO_MEMBERS = '@Daniyal:m1, askhat:m2';

const { setRedis } = await import('../lib/db.js');
const { handleUpdate } = await import('../lib/handlers.js');
const { tick } = await import('../lib/reminders.js');
const { isoLocal } = await import('../lib/time.js');

// ---------- мини-Redis в памяти ----------
class MemRedis {
  kv = new Map(); exp = new Map();
  _live(k) { const e = this.exp.get(k); if (e && e < Date.now()) { this.kv.delete(k); this.exp.delete(k); } return this.kv.get(k); }
  async get(k) { const v = this._live(k); return v === undefined ? null : structuredClone(v); }
  async set(k, v, o = {}) { if (o.nx && this._live(k) !== undefined) return null; this.kv.set(k, structuredClone(v)); if (o.ex) this.exp.set(k, Date.now() + o.ex * 1000); else this.exp.delete(k); return 'OK'; }
  async del(k) { return this.kv.delete(k) ? 1 : 0; }
  async incr(k) { const v = (this._live(k) || 0) + 1; this.kv.set(k, v); return v; }
  _z(k) { if (!this.kv.has(k)) this.kv.set(k, new Map()); return this.kv.get(k); }
  async zadd(k, { score, member }) { this._z(k).set(String(member), score); return 1; }
  async zrem(k, m) { return this._z(k).delete(String(m)) ? 1 : 0; }
  async zscore(k, m) { return this._z(k).get(String(m)) ?? null; }
  async zrange(k, a, b, o = {}) {
    const arr = [...this._z(k).entries()].sort((x, y) => x[1] - y[1]);
    if (o.byScore) { const f = arr.filter(([, s]) => s >= a && s <= b).map(([m]) => m); return f.slice(o.offset || 0, (o.offset || 0) + (o.count || 1e9)); }
    return arr.map(([m]) => m).slice(a, b === -1 ? undefined : b + 1);
  }
  _s(k) { if (!this.kv.has(k)) this.kv.set(k, new Set()); return this.kv.get(k); }
  async sadd(k, m) { this._s(k).add(String(m)); return 1; }
  async srem(k, m) { return this._s(k).delete(String(m)) ? 1 : 0; }
  async smembers(k) { return [...this._s(k)]; }
  async mget(...ks) { return Promise.all(ks.map((k) => this.get(k))); }
}
setRedis(new MemRedis());

// ---------- фейковый Telegram + ИИ ----------
const sent = [];
let msgId = 1000;
let aiNext = null;
let taskPrompt = '';
let taskNext = {}; // ответ ИИ на оформление задачи
let aiLastPrompt = '';
const blockedDm = new Set();
const cards = new Map();
const trelloComments = [];
let trelloDown = false;
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  if (url.startsWith('https://api.trello.com/1/cards')) {
    if (trelloDown) return { ok: false, status: 401, text: async () => 'invalid token' };
    if (url.endsWith('/actions/comments')) { trelloComments.push({ card: url.split('/').at(-3), text: body.text }); return { ok: true, json: async () => ({ id: 'a1' }) }; }
    const id = opts.method === 'POST' ? `c${cards.size + 1}` : url.split('/').pop();
    cards.set(id, { ...cards.get(id), ...body });
    return { ok: true, json: async () => ({ id }) };
  }
  if (url.includes('api.telegram.org')) {
    const method = url.split('/').pop();
    if (method === 'getMe') return ok({ id: 999, username: 'TaskerTestBot', is_bot: true });
    if (method === 'sendMessage' && blockedDm.has(body.chat_id)) return { json: async () => ({ ok: false, error_code: 403, description: 'Forbidden: bot can\'t initiate conversation' }) };
    sent.push({ method, ...body });
    if (method === 'sendMessage') return ok({ message_id: ++msgId, chat: { id: body.chat_id } });
    return ok(true);
  }
  if (body.messages[0].content.includes('проект-менеджер')) {
    taskPrompt = body.messages[0].content;
    const out = typeof taskNext === 'function' ? taskNext(body.messages[1].content) : taskNext;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(out) } }] }) };
  }
  aiLastPrompt = body.messages[0].content;
  const content = JSON.stringify(typeof aiNext === 'function' ? aiNext(body) : aiNext);
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
};
const ok = (result) => ({ ok: true, json: async () => ({ ok: true, result }) });

// ---------- помощники ----------
const GROUP = { id: -100500, type: 'supergroup', title: 'Мы с другом' };
const ME = { id: 1, first_name: 'Даниял', username: 'daniyal' };
const FRIEND = { id: 2, first_name: 'Асхат', username: 'askhat' };
let upd = 1;
const say = (from, text, chat = GROUP, extra = {}) =>
  handleUpdate({ update_id: upd++, message: { message_id: ++msgId, from, chat, text, date: 0, ...extra } });
const dm = (from) => ({ id: from.id, type: 'private' });
const click = (from, data, message) =>
  handleUpdate({ update_id: upd++, callback_query: { id: 'cb' + upd, from, data, message } });
const last = () => sent.filter((s) => s.method === 'sendMessage').at(-1);
const plain = (s) => (s?.text || '').replace(/<[^>]+>/g, '');
let fails = 0;
const check = (name, cond, info = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : '  → ' + info}`); if (!cond) fails++; };

// Время: «сейчас» = 29.11.2026 20:30 Алматы
const T0 = Date.parse('2026-11-29T15:30:00Z');
let clock = T0;
const realNow = Date.now;
Date.now = () => clock;

// ===== Сценарии =====
await say(ME, '/start', dm(ME));
check('/start в личке', plain(last()).includes('напоминания будут приходить'));

await say(FRIEND, 'привет всем'); // друг «засветился» в группе
await say(ME, '/task купить хлеб');
const card1 = last();
check('создана задача #1', plain(card1).includes('Задача #1') && plain(card1).includes('купить хлеб'), plain(card1));
check('у карточки кнопки', card1.reply_markup?.inline_keyboard?.[0]?.[0]?.text === '🙋 Забрать');

await click(FRIEND, `take:${GROUP.id}:1`, { message_id: card1 && msgId, chat: GROUP, text: card1.text });
check('друг забрал кнопкой', plain(last()).includes('Асхат взял(а) задачу #1'), plain(last()));
check('карточка обновлена', sent.some((s) => s.method === 'editMessageText' && plain(s).includes('Делает: Асхат')));

await say(ME, '/task @askhat вынести мусор завтра 9:00 9:30');
check('/task с @ и временем', plain(last()).includes('#2') && plain(last()).includes('вынести мусор') && plain(last()).includes('завтра в 09:00, завтра в 09:30'), plain(last()));
check('напоминание другу в группу (он не писал боту в личку)', plain(last()).includes('напишите боту /start'), plain(last()));

await say(ME, '/remind 1 8:00 8:30 9:00');
check('/remind несколько раз', plain(last()).includes('завтра в 08:00, завтра в 08:30, завтра в 09:00'), plain(last()));

await say(ME, '/remind выпить витамины каждый день 9:00', dm(ME));
check('/remind ежедневно в личке', plain(last()).includes('(каждый день)') && plain(last()).includes('выпить витамины'), plain(last()));

await say(ME, '/list');
check('/list', plain(last()).includes('#1') && plain(last()).includes('#2'), plain(last()));

await say(ME, '/reminders', dm(ME));
check('/reminders показывает 4', (plain(last()).match(/^\d+\./gm) || []).length === 4, plain(last()));

// --- время идёт: 30.11 08:00
sent.length = 0;
clock = Date.parse('2026-11-30T03:00:00Z');
let res = await tick();
check('в 08:00 сработало 1 напоминание', res.sent === 1, JSON.stringify(res));
check('пришло в личку мне', last()?.chat_id === ME.id && plain(last()).includes('купить хлеб'), JSON.stringify(last()));

clock = Date.parse('2026-11-30T04:00:00Z'); // 09:00
sent.length = 0;
res = await tick();
check('в 09:00: 8:30 + 9:00 + мусор + витамины', res.sent === 4, JSON.stringify(res));
const toGroup = sent.find((s) => s.chat_id === GROUP.id && plain(s).includes('вынести мусор'));
check('другу напоминание в группе с упоминанием', toGroup && toGroup.text.includes('tg://user?id=2'));

// витамины — повтор на завтра
const { r: rr } = await import('../lib/db.js');
const q = await rr().zrange('rq', 0, Infinity, { byScore: true });
const vit = (await Promise.all(q.map((id) => rr().get('r:' + id)))).find((x) => x?.text === 'выпить витамины');
check('ежедневное перенесено на 01.12 09:00', vit && isoLocal(vit.at) === '2026-12-01T09:00', vit && isoLocal(vit.at));

// друг отмечает «Готово» из напоминания
const remMsg = sent.find((s) => plain(s).includes('купить хлеб'));
sent.length = 0;
await click(FRIEND, `done:${GROUP.id}:1`, { message_id: 1, chat: GROUP, text: plain(remMsg) });
check('Готово → уведомление в группу', sent.some((s) => s.chat_id === GROUP.id && plain(s).includes('выполнил(а) #1')));

// --- пинание
await say(ME, '/task сдать отчёт');
await say(ME, '/nag 3 10');
check('/nag', plain(last()).includes('каждые 10 мин'), plain(last()));
sent.length = 0;
clock += 10 * 60000 + 1000; await tick();
clock += 10 * 60000 + 1000; await tick();
check('пинает дважды', sent.filter((s) => plain(s).includes('сдать отчёт')).length === 2);
await say(ME, '/done 3');
sent.length = 0;
clock += 10 * 60000 + 1000; await tick();
check('после /done пинать перестал', !sent.some((s) => plain(s).includes('сдать отчёт')));

// --- отложить
await say(ME, '/remind позвонить в банк через 5 мин', dm(ME));
clock += 5 * 60000 + 1000; sent.length = 0; await tick();
const bankMsg = last();
const snz = bankMsg.reply_markup.inline_keyboard[1][0].callback_data;
await click(ME, snz, { message_id: 5, chat: dm(ME), text: plain(bankMsg) });
clock += 10 * 60000 + 1000; sent.length = 0; await tick();
check('отложить на 10 мин работает', sent.some((s) => plain(s).includes('позвонить в банк')));

// --- ИИ: личка, несколько времён утром
aiNext = { actions: [{ type: 'remind', ref: null, text: 'позвонить маме', reminders: [{ at: '2026-12-01T08:00', repeat: 'none' }, { at: '2026-12-01T08:30', repeat: 'none' }, { at: '2026-12-01T09:00', repeat: 'none' }] }], reply: '' };
await say(ME, 'напомни завтра утром в 8, 8:30 и 9 позвонить маме', dm(ME));
check('ИИ: 3 напоминания', plain(last()).includes('08:00') && plain(last()).includes('08:30') && plain(last()).includes('09:00'), plain(last()));
check('ИИ получил календарь', aiLastPrompt.includes('Календарь:') && aiLastPrompt.includes('(завтра)'));

// --- ИИ в группе: упоминание, поручение другу
aiNext = { actions: [{ type: 'create', title: 'купить молоко', assignee: '2', reminders: [{ at: '2026-12-01T18:00', repeat: 'none' }] }], reply: '' };
await say(ME, '@TaskerTestBot Асхат, купи молоко, напомни ему завтра в 18');
check('ИИ: задача другу', plain(last()).includes('купить молоко') && plain(last()).includes('Делает: Асхат'), plain(last()));
check('ИИ видел участников', aiLastPrompt.includes('2 | Асхат | @askhat'));

// --- ИИ: «беру задачу»
aiNext = { actions: [{ type: 'take', ref: '2' }], reply: '' };
await say(ME, '@TaskerTestBot беру мусор на себя');
check('ИИ: take', plain(last()).includes('взял(а) задачу #2') && plain(last()).includes('была у Асхат'), plain(last()));
aiNext = { actions: [{ type: 'comment', ref: '2', text: 'мешки кончились' }], reply: '' };
await say(ME, '@TaskerTestBot запиши к #2, что мешки кончились');
check('ИИ: комментарий', plain(last()).includes('#2') && plain(last()).includes('мешки кончились') && trelloComments.length === 1, plain(last()));
trelloComments.length = 0;

// --- ИИ оформляет новую задачу по пунктам
let formatInput = '';
taskNext = (text) => { formatInput = text; return { title: 'Сделать страницу входа', goal: 'Пускать агентов по паролю', steps: ['Сверстать <форму>', '', 42, 'Подключить API'], done: ['Агент входит'] }; };
await say(ME, '/task @askhat надо страницу входа для агентов завтра 9:00');
const fCard = [...cards.values()].at(-1);
check('оформление: ИИ получил текст без @ и времени', formatInput === 'надо страницу входа для агентов', formatInput);
check('оформление: пункты на карточке', ['Сделать страницу входа', 'Цель: Пускать', '1. Сверстать', '2. Подключить API', 'Готово, когда:\n- Агент входит', 'завтра в 09:00'].every((x) => last().text.includes(x)) && last().text.includes('&lt;форму&gt;'), last().text);
check('оформление: описание и исходный текст в Trello', fCard.name === 'Сделать страницу входа' && fCard.desc.includes('1. Сверстать <форму>') && fCard.desc.endsWith('Исходный текст: надо страницу входа для агентов'), fCard.desc);
const fNo = plain(last()).match(/Задача #(\d+)/)[1];
await say(ME, `/edit ${fNo} Страница входа`);
check('/edit одной строкой сохраняет пункты', fCard.name !== [...cards.values()].at(-1).name && [...cards.values()].at(-1).desc === fCard.desc);
await say(ME, `/edit ${fNo} Страница входа\nтолько форма`);
check('/edit со второй строки меняет описание', [...cards.values()].at(-1).desc === 'только форма' && [...cards.values()].at(-1).name === 'Страница входа');
check('без справки ИИ о проектах не знает', !taskPrompt.includes('СПРАВКА'));
process.env.PROJECT_CONTEXT = 'Проект Альфа: экран /alpha';
taskNext = { title: 'Починить экран', where: 'Альфа → Клиент, /alpha', steps: ['Исправить'], notes: ['Клиент не видит чужое'] };
await say(ME, '/task не работает экран клиента');
check('справка: ИИ получил контекст проектов', taskPrompt.includes('Проект Альфа: экран /alpha'));
check('справка: «Где» и «Уточнения» в задаче', last().text.includes('Где: Альфа → Клиент, /alpha') && last().text.includes('Уточнения:\n- Клиент не видит чужое') && [...cards.values()].at(-1).desc.startsWith('Где: Альфа'), last().text);
delete process.env.PROJECT_CONTEXT;
taskNext = null;
await say(ME, '/task странный ответ ИИ');
check('оформление: пустой ответ ИИ → текст как есть', plain(last()).includes('странный ответ ИИ') && [...cards.values()].at(-1).desc === '', plain(last()));
taskNext = {};

// --- автопоиск: обычная болтовня не создаёт задач
await say(ME, '/autodetect on');
aiNext = { actions: [], reply: '' };
const before = sent.length;
await say(FRIEND, 'как дела?');
check('автопоиск: болтовня игнорируется', sent.length === before);
aiNext = { actions: [{ type: 'create', title: 'заплатить за интернет', assignee: null, reminders: [] }], reply: '' };
await say(FRIEND, 'не забыть заплатить за интернет');
check('автопоиск: поймал задачу', plain(last()).includes('заплатить за интернет'));

// --- ИИ упал → бот не ломается
aiNext = () => { throw new Error('boom'); };
globalThis.fetch = ((orig) => async (url, opts) => !url.includes('chat/completions') ? orig(url, opts) : ({ ok: false, status: 429, json: async () => ({ error: { message: 'Rate limit' } }) }))(globalThis.fetch);
await say(ME, 'что у меня на завтра?', dm(ME));
check('ИИ недоступен → вежливое сообщение', plain(last()).includes('ИИ сейчас недоступен'), plain(last()));

// --- дубль апдейта не создаёт вторую задачу
const dup = { update_id: 777777, message: { message_id: 1, from: ME, chat: GROUP, text: '/task дубль' } };
await handleUpdate(dup); await handleUpdate(dup);
check('повторный апдейт игнорируется', sent.filter((s) => plain(s).includes('дубль')).length === 1);

// --- ошибки пользователя
await say(ME, '/done 99');
check('несуществующая задача', plain(last()).includes('не найдена'), plain(last()));
await say(ME, '/remind 2 вчера когда-то');
check('непонятное время → ИИ/подсказка', !!last());

// --- личка, доставка, когда юзер заблокировал бота → в группу
blockedDm.add(ME.id);
await say(ME, '/remind 2 через 1 мин');
clock += 61000; sent.length = 0; await tick();
check('если личка закрыта — шлёт в группу', sent.some((s) => s.chat_id === GROUP.id && plain(s).includes('Напоминание')));
blockedDm.clear();

// --- сводка
await say(ME, '/digest 08:00');
check('/digest', plain(last()).includes('Каждый день в 08:00'), plain(last()));

// --- голый /task → спрашивает → следующее сообщение = задача
await say(ME, '/task');
check('голый /task спрашивает текст', plain(last()).includes('что за задача') && last().reply_markup?.force_reply, plain(last()));
await say(ME, 'помыть машину завтра 10:00');
check('следующее сообщение стало задачей', plain(last()).includes('помыть машину') && plain(last()).includes('завтра в 10:00'), plain(last()));
// ответ /task на сообщение бота не делает задачей текст бота
const botMsgId = msgId;
await say(ME, '/task', GROUP, { reply_to_message: { message_id: botMsgId, from: { id: 999, is_bot: true }, text: '📌 Задача #9 ...' } });
check('reply /task на бота → спрашивает, а не копирует', plain(last()).includes('что за задача'), plain(last()));
await say(ME, '/list'); // сбросим ожидание командой? нет — ожидание живо, отменим текстом
await say(ME, 'выгулять собаку');
check('после /list ожидание всё ещё работает', plain(last()).includes('выгулять собаку'));

// --- удалить все
await say(ME, '/clearall');
const wipeMsg = last();
check('/clearall просит подтверждение', plain(wipeMsg).includes('Удалить все задачи'), plain(wipeMsg));
await click(FRIEND, wipeMsg.reply_markup.inline_keyboard[0][0].callback_data, { message_id: 7, chat: GROUP, text: plain(wipeMsg) });
check('чужой не может подтвердить', (await rr().get(`t:${GROUP.id}:1`)) !== null);
await click(ME, wipeMsg.reply_markup.inline_keyboard[0][0].callback_data, { message_id: 7, chat: GROUP, text: plain(wipeMsg) });
const { listTasks } = await import('../lib/db.js');
check('все задачи удалены', (await listTasks(GROUP.id)).length === 0);
await say(ME, '/task первая после очистки');
check('нумерация с #1', plain(last()).includes('Задача #1'), plain(last()));

// --- Trello
const card = (name) => [...cards.values()].find((c) => c.name === name);
check('Trello: карточка создана в нужном списке', card('первая после очистки')?.idList === 'list1');
check('Trello: /clearall архивирует открытые', card('выгулять собаку')?.closed === true);
const at = (name, list, members) => card(name)?.idList === list && card(name).idMembers.join() === members;
await click(FRIEND, `take:${GROUP.id}:1`, { message_id: 8, chat: GROUP, text: '' });
check('Trello: взял → «В работе» с исполнителем', at('первая после очистки', 'doing', 'm2'));
await say(ME, '/give 1 @daniyal');
check('Trello: /give меняет исполнителя', at('первая после очистки', 'doing', 'm1'));
await say(ME, '/done 1');
check('Trello: /done → «Готово», исполнитель остаётся', at('первая после очистки', 'done', 'm1') && !card('первая после очистки').closed);
await say(ME, '/undo 1');
check('Trello: /undo → снова «В работе»', at('первая после очистки', 'doing', 'm1'));
await say(ME, '/drop 1');
check('Trello: /drop → в бэклог без исполнителя', at('первая после очистки', 'list1', ''));
await say(ME, '/task @askhat сразу назначена');
check('Trello: назначенная задача сразу «В работе»', at('сразу назначена', 'doing', 'm2'));
delete process.env.TRELLO_DONE_LIST_ID;
await say(ME, '/done 2');
check('Trello: без колонки «Готово» карточка архивируется', card('сразу назначена').closed === true);
// --- комментарии
const cardId = (name) => [...cards].find(([, c]) => c.name === name)?.[0];
const lastEdit = () => plain(sent.filter((s) => s.method === 'editMessageText').at(-1));
await say(FRIEND, '/comment 1 взял <белый>');
check('/comment: ответ в чат и на карточке', plain(last()).includes('#1') && last().text.includes('взял &lt;белый&gt;') && lastEdit().includes('💬 Асхат: взял &lt;белый&gt;'), lastEdit());
check('Trello: комментарий с именем автора', trelloComments.at(-1)?.card === cardId('первая после очистки') && trelloComments.at(-1).text === 'Асхат (Telegram): взял <белый>', JSON.stringify(trelloComments));
await click(ME, `cmt:${GROUP.id}:1`, { message_id: 8, chat: GROUP, text: '' });
check('кнопка 💬 спрашивает текст', plain(last()).includes('комментарий к #1') && last().reply_markup?.force_reply, plain(last()));
await say(FRIEND, 'постороннее сообщение');
check('чужое сообщение не становится комментарием', trelloComments.length === 1);
await say(ME, 'второй');
check('следующее сообщение стало комментарием', lastEdit().includes('💬 Даниял: второй') && trelloComments.length === 2, lastEdit());
await say(ME, 'просто болтовня');
check('ожидание комментария одноразовое', trelloComments.length === 2);
await say(ME, '/comment 1 третий'); await say(ME, '/comment 1 четвёртый');
check('на карточке последние 3 комментария', !lastEdit().includes('белый') && ['второй', 'третий', 'четвёртый'].every((x) => lastEdit().includes(x)), lastEdit());
await say(ME, '/comment 99 привет');
check('/comment к несуществующей задаче', plain(last()).includes('не найдена') && trelloComments.length === 4, plain(last()));
await say(ME, '/edit 1 новое имя');
check('Trello: /edit переименовывает', Boolean(card('новое имя')));
await say(ME, '/del 1');
check('Trello: /del архивирует', card('новое имя').closed === true);
const cardCount = cards.size;
await say(ME, '/task личное дело', dm(ME));
check('Trello: задача из лички не уходит на доску', plain(last()).includes('личное дело') && cards.size === cardCount);
trelloDown = true;
await say(ME, '/task без трелло');
check('Trello недоступен → задача всё равно создана', plain(last()).includes('без трелло') && cards.size === cardCount, plain(last()));
await say(ME, '/done 3');
check('Trello недоступен → /done работает', plain(last()).includes('выполнил(а) #3'), plain(last()));

Date.now = realNow;
console.log(fails ? `\n❌ Провалено: ${fails}` : '\n🎉 Все проверки пройдены');
process.exit(fails ? 1 : 0);
