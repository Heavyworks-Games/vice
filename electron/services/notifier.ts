export async function sendWebhookNotification(
  webhookUrl: string,
  payload: { title: string; body: string; kind: 'waiting' | 'done' | 'test' }
): Promise<{ ok: boolean; error?: string }> {
  const url = (webhookUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    return { ok: false, error: 'Invalid webhook URL (must start with https:// or http://).' };
  }

  const emoji = payload.kind === 'waiting' ? '⏳' : payload.kind === 'done' ? '✅' : '🔔';
  const text = `${emoji} **${payload.title}**\n${payload.body}`;

  try {
    let bodyObj: Record<string, unknown>;
    if (/discord(app)?\.com\/api\/webhooks/i.test(url)) {
      bodyObj = { username: 'Vice Terminal', content: text };
    } else if (/api\.telegram\.org\/bot/i.test(url)) {
      // Supports Telegram sendMessage webhook URL with ?chat_id=... already included
      bodyObj = { text: `${emoji} ${payload.title}\n${payload.body}` };
    } else if (/hooks\.slack\.com/i.test(url)) {
      bodyObj = { text };
    } else {
      bodyObj = {
        app: 'Vice Terminal',
        kind: payload.kind,
        title: payload.title,
        body: payload.body,
        text,
        timestamp: new Date().toISOString(),
      };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Vice-Terminal' },
      body: JSON.stringify(bodyObj),
    });

    if (!res.ok) {
      return { ok: false, error: `Webhook returned HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
