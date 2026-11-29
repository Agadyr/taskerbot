// Минимальный клиент Telegram Bot API
const api = () => `https://api.telegram.org/bot${process.env.BOT_TOKEN}`;

export async function tg(method, params = {}) {
  const r = await fetch(`${api()}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  const j = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
  if (!j.ok) {
    const e = new Error(`${method}: ${j.description}`);
    e.code = j.error_code;
    throw e;
  }
  return j.result;
}

export function send(chatId, text, extra = {}) {
  return tg('sendMessage', {
    chat_id: chatId, text, parse_mode: 'HTML',
    link_preview_options: { is_disabled: true }, ...extra,
  });
}

export async function edit(chatId, messageId, text, extra = {}) {
  try {
    return await tg('editMessageText', {
      chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML',
      link_preview_options: { is_disabled: true }, ...extra,
    });
  } catch (e) {
    if (!/not modified/i.test(e.message)) console.warn(e.message);
  }
}

export async function editMarkup(chatId, messageId, reply_markup) {
  try {
    return await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup });
  } catch (e) {
    if (!/not modified/i.test(e.message)) console.warn(e.message);
  }
}

export function answerCb(id, text = '', show_alert = false) {
  return tg('answerCallbackQuery', { callback_query_id: id, text: String(text).slice(0, 190), show_alert })
    .catch(() => {});
}

let me = null;
export async function getMe() {
  if (!me) me = await tg('getMe');
  return me;
}
