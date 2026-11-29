// Раз в минуту дёргается с cron-job.org и рассылает напоминания
import { tick } from '../lib/reminders.js';

export default async function handler(req, res) {
  const key = req.query?.key || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!process.env.SECRET || key !== process.env.SECRET) {
    return res.status(401).json({ ok: false, error: 'bad key' });
  }
  try {
    const result = await tick();
    res.status(200).json({ ok: true, ...result });
  } catch (e) {
    console.error('cron error', e);
    res.status(500).json({ ok: false, error: e.message });
  }
}
