import { getLockin, attendanceSummary, allActiveLockins, openAttendanceForLockin } from './db.js';

export function formatDuration(ms) {
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return '<1m';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

const slackTime = (ms) =>
  `<!date^${Math.floor(ms / 1000)}^{time}|${new Date(ms).toISOString()}>`;

export function summaryText(lockinId, now = Date.now()) {
  const lockin = getLockin(lockinId);
  const rows = attendanceSummary(lockinId, now);
  const running = lockin.ended_at == null;
  const length = formatDuration((lockin.ended_at ?? now) - lockin.started_at);

  const header = running
    ? `:lock: *Lock-in running* for ${length}`
    : `:checkered_flag: *Lock-in ended*. Lasted ${length}`;

  const lines = rows.map((r, i) => {
    const rejoins = r.joins > 1 ? `, joined ${r.joins}x` : '';
    const here = running && r.still_here ? ' :large_green_circle:' : '';
    return `${i + 1}. <@${r.user_id}> *${formatDuration(r.ms)}* (from ${slackTime(r.first_joined)}${rejoins})${here}`;
  });

  return [
    header,
    `Started by <@${lockin.started_by}> at ${slackTime(lockin.started_at)}`,
    `*${rows.length} ${rows.length === 1 ? 'person' : 'people'} locked in:*`,
    ...lines,
  ].join('\n');
}

export function trackText(now = Date.now()) {
  const lockins = allActiveLockins();
  if (!lockins.length) return 'No lock-ins running right now.';
  const lines = lockins.map((l) => {
    const inNow = openAttendanceForLockin(l.id).length;
    return `• <#${l.channel_id}> started by <@${l.started_by}>, running ${formatDuration(now - l.started_at)}, ${inNow} in now`;
  });
  const n = lockins.length;
  return `:lock: *${n} lock-in${n === 1 ? '' : 's'} running*\n${lines.join('\n')}`;
}

export async function postSummary(client, lockinId, logger) {
  const lockin = getLockin(lockinId);
  const text = summaryText(lockinId);
  try {
    await client.chat.postMessage({ channel: lockin.channel_id, text });
  } catch (err) {
    logger.warn(`could not post to ${lockin.channel_id} (${err.data?.error ?? err.message}), DMing starter`);
    await client.chat.postMessage({ channel: lockin.started_by, text });
  }
}



