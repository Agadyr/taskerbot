// Карточки Trello для задач из групп. Сбой Trello не должен мешать боту: ошибка идёт в лог, ответ — null
export const trelloEnabled = () =>
  Boolean(process.env.TRELLO_KEY && process.env.TRELLO_TOKEN && process.env.TRELLO_LIST_ID);

async function trello(method, path, body) {
  if (!trelloEnabled()) return null;
  try {
    const res = await fetch(`https://api.trello.com/1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `OAuth oauth_consumer_key="${process.env.TRELLO_KEY}", oauth_token="${process.env.TRELLO_TOKEN}"`,
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return await res.json();
  } catch (e) {
    console.warn('Trello error', method, path, e.message);
    return null;
  }
}

export const checkList = () => trello('GET', `/lists/${process.env.TRELLO_LIST_ID}`);

// TRELLO_MEMBERS: «ник_в_telegram:id_участника_trello» через запятую
const memberIds = (user) => {
  const map = new Map((process.env.TRELLO_MEMBERS || '').toLowerCase().split(',').map((p) => p.trim().replace(/^@/, '').split(':')));
  return [map.get(user?.username?.toLowerCase())].filter(Boolean);
};

// колонка и исполнитель карточки; без дополнительных переменных колонка не меняется, а «Готово» архивирует
export const listFor = (assignee) => (assignee && process.env.TRELLO_DOING_LIST_ID) || process.env.TRELLO_LIST_ID;
export const assignPatch = (user) => ({ idList: listFor(user), idMembers: memberIds(user) });
export const donePatch = () => (process.env.TRELLO_DONE_LIST_ID ? { idList: process.env.TRELLO_DONE_LIST_ID } : { closed: true });

// личные задачи (chatId > 0) на общую доску не отправляем
export async function createCard(chatId, name, assignee, desc) {
  if (chatId > 0) return null;
  return (await trello('POST', '/cards', { name, desc, ...assignPatch(assignee) }))?.id || null;
}

export const updateCard = (t, patch) => (t.trelloId ? trello('PUT', `/cards/${t.trelloId}`, patch) : null);

// все запросы идут от владельца токена, поэтому автора пишем в тексте
export const addComment = (t, author, text) =>
  (t.trelloId ? trello('POST', `/cards/${t.trelloId}/actions/comments`, { text: `${author} (Telegram): ${text}` }) : null);
