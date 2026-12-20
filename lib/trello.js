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

// личные задачи (chatId > 0) на общую доску не отправляем
export async function createCard(chatId, name) {
  if (chatId > 0) return null;
  return (await trello('POST', '/cards', { idList: process.env.TRELLO_LIST_ID, name }))?.id || null;
}

export const updateCard = (t, patch) => (t.trelloId ? trello('PUT', `/cards/${t.trelloId}`, patch) : null);
