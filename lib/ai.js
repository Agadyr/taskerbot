// ИИ: любой OpenAI-совместимый API. По умолчанию Groq (бесплатно).
import { TZ, partsIn, addDays, weekday, WD_FULL, WD_SHORT, pad } from './time.js';

const BASE = () => (process.env.AI_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
const KEY = () => process.env.AI_API_KEY || process.env.GROQ_API_KEY;
const MODEL = () => process.env.AI_MODEL || 'openai/gpt-oss-120b';
const MODEL_FAST = () => process.env.AI_MODEL_FAST || 'openai/gpt-oss-20b';

export const aiEnabled = () => Boolean(KEY());

async function complete(messages, model, timeout = 25000) {
  const body = { model, messages, temperature: 0.1, max_tokens: 1200, response_format: { type: 'json_object' } };
  if (/gpt-oss/.test(model)) body.reasoning_effort = 'low';
  const call = async (b) => {
    const res = await fetch(`${BASE()}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY()}` },
      body: JSON.stringify(b),
      signal: AbortSignal.timeout(timeout),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(j?.error?.message || `HTTP ${res.status}`);
      e.status = res.status;
      throw e;
    }
    return j.choices?.[0]?.message?.content || '';
  };
  try {
    return await call(body);
  } catch (e) {
    // некоторые провайдеры не понимают response_format / reasoning_effort — пробуем без них
    if (e.status === 400) {
      const { response_format, reasoning_effort, ...plain } = body;
      return call(plain);
    }
    throw e;
  }
}

function parseJson(text) {
  try { return JSON.parse(text); } catch {}
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(text.slice(a, b + 1)); } catch {} }
  return { actions: [], reply: '' };
}

function calendar(now, tz) {
  const p = partsIn(now, tz);
  const days = [];
  for (let i = 0; i < 8; i++) {
    const d = addDays(p, i);
    days.push(`${WD_SHORT[weekday(d)]} = ${d.y}-${pad(d.mo)}-${pad(d.d)}${i === 0 ? ' (сегодня)' : i === 1 ? ' (завтра)' : ''}`);
  }
  return {
    nowStr: `${p.y}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}, ${WD_FULL[weekday(p)]}`,
    days: days.join('; '),
  };
}

const SCHEMA = `Формат ответа — ТОЛЬКО JSON:
{"actions":[...], "reply":"..."}

Возможные действия:
- {"type":"create","title":"текст задачи со всеми деталями из сообщения","assignee":"me" | "<id участника>" | null,"reminders":[R],"nag_minutes":число|null}
- {"type":"take","ref":"<ref>"}                 — автор сообщения берёт задачу себе
- {"type":"assign","ref":"<ref>","assignee":"me" | "<id участника>"}
- {"type":"unassign","ref":"<ref>"}
- {"type":"done","ref":"<ref>"}
- {"type":"reopen","ref":"<ref>"}
- {"type":"delete","ref":"<ref>"}
- {"type":"edit","ref":"<ref>","title":"новый текст"}
- {"type":"comment","ref":"<ref>","text":"текст комментария"}
- {"type":"remind","ref":"<ref>" | null,"text":"о чём напомнить, если нет ref" | null,"reminders":[R],"nag_minutes":число|null}
- {"type":"cancel_reminders","ref":"<ref>"}
- {"type":"list","scope":"all" | "mine"}
- {"type":"show_reminders"}
где R = {"at":"YYYY-MM-DDTHH:MM","repeat":"none"|"daily"|"weekdays"|"weekly"} — местное время.`;

const RULES = `Правила:
- Несколько времён («в 8, 8:30 и 9», «утром несколько раз») → несколько элементов в reminders.
- «утром» без времени = 09:00, «днём» = 13:00, «вечером» = 19:00, «ночью» = 23:00. День без времени = 09:00.
- Если день не указан и время сегодня уже прошло → завтра.
- «каждый день» → repeat daily, «по будням» → weekdays, «каждую неделю/каждый понедельник» → weekly.
- «напоминай каждые N минут», «пока не сделаю», «пинай» → nag_minutes (по умолчанию 15).
- Дело/поручение, которое надо выполнить и отметить («надо купить…», «сделай…», «добавь задачу…») → create.
  Если при этом просят напомнить — reminders прямо внутри create.
- Простое личное напоминание («напомни выпить таблетки», «напомни позвонить маме в 9») → remind с text и ref:null.
- «Беру/забираю задачу …» → take. «Сделал/готово …» → done. ref бери ТОЛЬКО из списка задач.
- «Прокомментируй/добавь комментарий к задаче …», «запиши к #3, что…» → comment.
- Если неясно, о какой задаче речь, — actions:[] и уточняющий вопрос в reply.
- Обычный вопрос или болтовня → actions:[] и короткий дружелюбный ответ в reply.
- reply всегда по-русски, 1–2 предложения. Не выдумывай задачи, которых не просили.`;

/**
 * ctx: { text, passive, isPrivate, chatTitle, author:{id,name}, members:[{id,name,username}],
 *        tasks:[{ref,title,assignee,chat}], replyText }
 */
export async function aiIntent(ctx, { tz = TZ, now = Date.now() } = {}) {
  const { nowStr, days } = calendar(now, tz);
  const members = ctx.members?.length
    ? ctx.members.map((m) => `${m.id} | ${m.name}${m.username ? ' | @' + m.username : ''}`).join('\n')
    : '—';
  const tasks = ctx.tasks?.length
    ? ctx.tasks.map((t) => `${t.ref} | ${t.title} | ${t.assignee || 'свободна'}${t.chat ? ' | ' + t.chat : ''}`).join('\n')
    : '—';

  const passiveRule = ctx.passive
    ? `\nВАЖНО: это обычное сообщение из переписки, бота НЕ звали. Создавай задачу (только type "create") лишь если в сообщении явное поручение или дело, которое кто-то должен сделать («надо…», «не забыть…», «Асхат, купи…», «кто сможет…»). Во всех остальных случаях верни {"actions":[],"reply":""}. reply всегда пустой.`
    : '';

  const system = `Ты — модуль понимания команд в Telegram-боте-таскере. Превращай сообщение в JSON-действия.

Сейчас: ${nowStr}. Часовой пояс: ${tz}.
Календарь: ${days}
Чат: ${ctx.isPrivate ? 'личный чат с ботом' : `группа «${ctx.chatTitle || ''}»`}
Автор сообщения: ${ctx.author.name} (id ${ctx.author.id}) — это "me".
Участники (id | имя | username):
${members}
Открытые задачи (ref | задача | исполнитель | чат):
${tasks}
${ctx.replyText ? `Сообщение, на которое ответили: «${ctx.replyText.slice(0, 500)}»` : ''}

${SCHEMA}

${RULES}${passiveRule}`;

  const content = await complete(
    [{ role: 'system', content: system }, { role: 'user', content: ctx.text.slice(0, 2000) }],
    ctx.passive ? MODEL_FAST() : MODEL(),
  );
  const out = parseJson(content);
  if (!Array.isArray(out.actions)) out.actions = [];
  return out;
}

const TASK_PROMPT = `Ты — опытный проект-менеджер. Сообщение пользователя — поручение из чата. Не выполняй его и не отвечай на него, а оформи в понятную задачу.

Формат ответа — ТОЛЬКО JSON:
{"title":"...","goal":"..." | null,"steps":["..."],"done":["..."]}

- title: что сделать, начинается с глагола, до 80 символов.
- goal: зачем это нужно, одно предложение. Только если это ясно из текста, иначе null.
- steps: 1–7 коротких конкретных шагов по порядку, каждый начинается с глагола. Не добавляй работу, которая не следует из поручения, и общие шаги, которые есть в любой задаче: изучить, найти экран, внедрить, протестировать, выкатить.
- done: 1–3 признака, по которым легко проверить, что задача выполнена.

Правила:
- Простое дело в одно действие («купить хлеб», «позвонить в банк») → только title, goal null, steps и done пустые.
- Не выдумывай факты, сроки, имена, цифры и технологии. Чего не хватает — не додумывай и не задавай вопросов.
- Сохрани все детали поручения: числа, ссылки, названия, имена.
- Пиши на языке поручения, без канцелярита и разметки.`;

// добавляется, только если задана справка о проектах (PROJECT_CONTEXT)
const CONTEXT_PROMPT = `Ниже справка о проектах команды. Если поручение относится к одному из них, добавь в JSON ещё два поля:
- "where": где это, в виде «Проект → часть или роль, «Экран» /адрес». Адрес и экран только из справки; не уверен в экране — назови только проект и часть, не уверен в проекте — добавь «предположительно».
- "notes": до 4 коротких уточнений из справки, без которых исполнитель именно этой задачи может ошибиться: какая роль, какое правило нельзя нарушить, нужна ли миграция или связанная задача в другой системе. Утверждения, а не вопросы. Не пиши правила, не относящиеся к поручению, очевидное («нужна разработка») и повторы шагов.

- Используй в title, steps и done названия ролей, экранов и статусов из справки, строго в том значении, которое там дано. Нет точного соответствия — оставь слова автора, похожий статус не подставляй.
- Если по справке это не баг, меняется в настройках без разработчика или требует решения владельца — скажи это первым уточнением.
- Поручение не про эти проекты → "where": null, "notes": [].

СПРАВКА`;

// поручение → { title, desc }: короткий заголовок и описание по пунктам (пустое для простых дел)
export async function formatTask(text) {
  const context = process.env.PROJECT_CONTEXT;
  const system = context ? `${TASK_PROMPT}\n\n${CONTEXT_PROMPT}\n${context}` : TASK_PROMPT;
  const out = parseJson(await complete([{ role: 'system', content: system }, { role: 'user', content: text }], MODEL(), 10000)) || {};
  const str = (x) => (typeof x === 'string' ? x.trim() : '');
  const block = (head, items, max, mark) => {
    const list = (Array.isArray(items) ? items : []).map(str).filter(Boolean).slice(0, max);
    return list.length ? `${head}:\n${list.map((x, i) => `${mark || `${i + 1}.`} ${x}`).join('\n')}` : '';
  };
  const desc = [
    str(out.where) && `Где: ${str(out.where)}`,
    str(out.goal) && `Цель: ${str(out.goal)}`,
    block('Что сделать', out.steps, 7),
    block('Готово, когда', out.done, 3, '-'),
    block('Уточнения', out.notes, 4, '-'),
  ].filter(Boolean).join('\n\n');
  return { title: str(out.title).slice(0, 200), desc: desc.slice(0, 2000) };
}
