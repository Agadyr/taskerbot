// Открыть один раз после деплоя: https://ВАШ-ПРОЕКТ.vercel.app/api/setup?key=SECRET
import { tg } from '../lib/tg.js';
import { COMMANDS } from '../lib/handlers.js';
import { r } from '../lib/db.js';
import { trelloEnabled, checkList } from '../lib/trello.js';

export default async function handler(req, res) {
  const secret = process.env.SECRET;
  const out = { ok: false, checks: {} };
  try {
    if (!secret || !/^[A-Za-z0-9_-]{8,256}$/.test(secret)) {
      throw new Error('Переменная SECRET не задана или содержит недопустимые символы (только латиница, цифры, _ и -, от 8 символов)');
    }
    if (req.query?.key !== secret) return res.status(401).json({ ok: false, error: 'Неверный ключ: добавьте ?key=ВАШ_SECRET' });
    if (!process.env.BOT_TOKEN) throw new Error('Нет BOT_TOKEN');

    await r().set('healthcheck', Date.now());
    out.checks.redis = 'ok';
    out.checks.ai = process.env.AI_API_KEY || process.env.GROQ_API_KEY ? 'ключ задан' : 'нет ключа — ИИ выключен, команды работают';

    out.checks.trello = !trelloEnabled() ? 'выключен (нужны TRELLO_KEY, TRELLO_TOKEN и TRELLO_LIST_ID)'
      : (await checkList()) ? 'ok' : 'ошибка — проверьте ключ, токен и ID списка (подробности в Logs)';

    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const url = `https://${host}/api/bot`;
    await tg('setWebhook', {
      url, secret_token: secret, drop_pending_updates: true,
      allowed_updates: ['message', 'callback_query', 'my_chat_member'],
    });
    await tg('setMyCommands', { commands: COMMANDS });
    const me = await tg('getMe');
    const info = await tg('getWebhookInfo');
    Object.assign(out, {
      ok: true,
      bot: '@' + me.username,
      webhook: info.url,
      next_step: `Создайте задачу на cron-job.org: каждую минуту открывать https://${host}/api/cron?key=ВАШ_SECRET`,
    });
    res.status(200).json(out);
  } catch (e) {
    out.error = e.message;
    res.status(500).json(out);
  }
}
