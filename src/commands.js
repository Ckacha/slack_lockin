import { totalSince, leaderboardSince, getOpenSession } from './db.js';

export function formatDuration(ms) {
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfWeek() {
  const d = new Date(startOfToday());
  const daysSinceMonday = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - daysSinceMonday);
  return d.getTime();
}

function personalStats(userId) {
  const open = getOpenSession(userId);
  const lines = [
    open
      ? `:large_green_circle: *Locked in right now* for ${formatDuration(Date.now() - open.started_at)}`
      : ':white_circle: Not in a huddle',
    `*Today:* ${formatDuration(totalSince(userId, startOfToday()))}`,
    `*This week:* ${formatDuration(totalSince(userId, startOfWeek()))}`,
    `*All time:* ${formatDuration(totalSince(userId, 0))}`,
  ];
  return lines.join('\n');
}

function leaderboard() {
  const rows = leaderboardSince(startOfWeek());
  if (!rows.length) return 'Nobody has locked in this week yet.';
  const medals = [':first_place_medal:', ':second_place_medal:', ':third_place_medal:'];
  const lines = rows.map(
    (r, i) => `${medals[i] ?? `${i + 1}.`} <@${r.user_id}> ${formatDuration(r.ms)}`,
  );
  return `*Lock-in leaderboard (this week)*\n${lines.join('\n')}`;
}

export function registerCommands(app) {
  app.command('/lockin', async ({ command, ack, respond }) => {
    await ack();
    const arg = command.text.trim().toLowerCase();
    if (arg === 'top') {
      await respond({ response_type: 'in_channel', text: leaderboard() });
    } else {
      await respond({ response_type: 'ephemeral', text: personalStats(command.user_id) });
    }
  });
}
