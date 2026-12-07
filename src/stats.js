import { allUserStats, recentCheckins } from './db.js';
import { formatDuration } from './summary.js';

const RECENT = 10;
export const checkinLabel = (c) => `lock-in #${c.lockin_id}${c.hour > 1 ? `, part ${c.hour}` : ''}`;
export const isScreenshot = (c) => Boolean(c.file_type?.startsWith('image/'));
export const proofKind = (c) => (isScreenshot(c) ? 'screenshot' : 'video');
export const escapeText =(s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function statsText(now = Date.now()) {
  const rows = allUserStats(now);
  if (!rows.length) return 'No lock-ins recorded yet.';
  return [
    '*Stats*',
    ...rows.map((r) => `• <@${r.user_id}> *${formatDuration(r.ms)}* locked in, ${r.submitted}/${r.prompted} check-ins done`),
    'DM me `stats @someone` to see their check-ins.',
  ].join('\n');
}

export function userStatsText(userId, now = Date.now()) {
  const stats = allUserStats(now).find((r) => r.user_id === userId);
  if (!stats) return `<@${userId}> hasn't been in a lock-in yet.`;
  const lines = recentCheckins(userId, RECENT).map((c) => {
    const when = `<!date^${Math.floor(c.prompted_at / 1000)}^{date_short} {time}|${new Date(c.prompted_at).toISOString()}>`;
    const video = c.video_deleted_at ? 'video deleted' : `video: \`video ${c.id}\``;
    const what = c.submitted_at ? `${escapeText(c.description)} (${video})` : '_not filled out_';
    return `• ${when}, ${checkinLabel(c)}: ${what}`;
  });
  return [
    `<@${userId}> *${formatDuration(stats.ms)}* locked in, ${stats.submitted}/${stats.prompted} check-ins done`,
    ...(lines.length ? [`*Last ${lines.length}:*`, ...lines, 'DM me `video <number>` to watch one.'] : []),
  ].join('\n');
}
