import { draftKey } from '../invoice-state.ts';
import type { Snapshot } from '../provider-costs.ts';

interface Env {
  VESUNA_COSTS: { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void>; delete(key: string): Promise<void> };
  MAIL: { send(message: { from: string; to: string; subject: string; text: string }): Promise<{ messageId: string }> };
  ALERT_TO: string;
}
interface Health {
  status: string;
  checkedAt: number;
  expiresAt?: number;
}
interface Notice {
  reason: string;
  at: number;
}

export function issue(now: number, health: Health | null, costs: Snapshot | null) {
  if (!health || !(health.checkedAt >= now - 80 * 60000)) return 'Invoice checks are overdue. Check the invoice Worker schedule.';
  if (health.status === 'no-new-period') return 'No new monthly invoice has appeared for 40 days. Check Replicate Billing for new usage.';
  if (health.status === 'login-required') return 'Replicate requires sign-in. Start a new Cloudflare Browser Run session for Vesuna.';
  if (!['draft', 'draft-initial', 'final', 'current'].includes(health.status))
    return 'Replicate invoice sync failed. Check the invoice Worker status and the billing page.';
  if (!costs || !(costs.checkedAt >= now - 30 * 60000)) return 'Provider usage checks are overdue. Check the cost sync Worker.';
  if (!costs.records || Object.keys(costs.records).length < 5 || Object.values(costs.records).some((r) => r.cost == null))
    return 'Provider usage data is incomplete. Check Deepgram and Replicate access.';
  if (health.expiresAt && health.expiresAt < now + 48 * 3600000)
    return 'The Replicate session may expire within 48 hours. Check whether sign-in needs renewal.';
  return '';
}
export function shouldSend(last: Notice | null, reason: string, now: number) {
  if (!last) return Boolean(reason);
  return last.reason !== reason || Boolean(reason && now - last.at >= 86400000);
}
export default {
  async scheduled(_event: unknown, env: Env) {
    if (!env.ALERT_TO) return;
    const kv = env.VESUNA_COSTS;
    const now = Date.now();
    const last: Notice | null = JSON.parse((await kv.get('sync-notice')) ?? 'null');
    let reason: string;
    try {
      let health: Health | null = JSON.parse((await kv.get('invoice-health')) ?? 'null');
      if (!health) {
        const draft = JSON.parse((await kv.get(draftKey)) ?? 'null');
        if (draft) health = { status: 'draft', checkedAt: draft.downloadedAt };
      }
      reason = issue(now, health, JSON.parse((await kv.get('cloud-v1')) ?? 'null'));
      const models = JSON.parse((await kv.get('model-health')) ?? 'null');
      if (!models?.ok || !(models.checkedAt >= now - 30 * 60000)) {
        reason = [reason, 'Replicate model usage sync is incomplete or overdue. Check the cost sync Worker.'].filter(Boolean).join(' ');
      }
    } catch {
      reason = 'Sync status could not be read. Check Cloudflare KV.';
    }
    const test = (await kv.get('monitor-test')) === 'once';
    if (!shouldSend(last, reason, now) && !test) return;
    const testing = test && !reason && !last?.reason;
    const subject = testing ? 'Vesuna sync alert test' : reason ? 'Vesuna sync needs attention' : 'Vesuna sync recovered';
    const text = testing
      ? 'Cloudflare can send you alerts if invoice or usage checks fail. No action is needed.'
      : reason || 'Invoice and usage checks are healthy again.';
    try {
      const sent = await env.MAIL.send({
        from: 'sync@alerts.vesuna.app',
        to: env.ALERT_TO,
        subject,
        text: `${text}\n\n${new Date(now).toISOString()}\nhttps://vesuna.app/proof`,
      });
      if (!sent.messageId) throw Error();
    } catch {
      await kv.put('mail-error', String(now));
      throw Error('Cloudflare email delivery request failed');
    }
    if (test) await kv.delete('monitor-test');
    await kv.put('sync-notice', JSON.stringify({ reason, at: now, testing }));
    await kv.delete('mail-error');
  },
};
