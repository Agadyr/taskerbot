// Webhook: сюда Telegram присылает все сообщения
import { handleUpdate } from '../lib/handlers.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(200).send('Бот работает ✅');
  const secret = process.env.SECRET;
  if (secret && req.headers['x-telegram-bot-api-secret-token'] !== secret) {
    return res.status(401).send('unauthorized');
  }
  try {
    await handleUpdate(req.body || {});
  } catch (e) {
    console.error('update error', e);
  }
  // Всегда 200, иначе Telegram будет слать то же сообщение снова
  res.status(200).send('ok');
}
