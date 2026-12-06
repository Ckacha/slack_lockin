import { applyHuddleState, huddleOf, markJoined, stopLockin } from './lockins.js';
import { allActiveLockins, openAttendanceForLockin } from './db.js';
import { postSummary } from './summary.js';

const RULES_URL = 'https://lockin.ckacha.dev';

const RULES = [
  'Stay in the huddle while you work. I count how long each person is in.',
  "When the lock-in ends, or after you've been out of the huddle for 30 minutes, I'll DM you. Send a short video or a screenshot and a few lines about what you got done.",
  'Commit and push to your GitHub repo at every check-in.',
  'When the huddle ends, I post how long the lock-in lasted and how long each person stayed.',
];

export async function postRules(client, logger, lockin) {
  if (!lockin.thread_ts) return;
  try {
    await client.chat.postMessage({
      channel: lockin.channel_id,
      thread_ts: lockin.thread_ts,
      text: [
        ':lock: *This is a lock-in huddle.* Here are the rules:',
        ...RULES.map((rule, i) => `${i + 1}. ${rule}`),
        `More on how it works: <${RULES_URL}|lockin.ckacha.dev>`,
      ].join('\n'),
      unfurl_links: false,
    });
  } catch (err) {
    logger.warn(`could not post rules for lock-in ${lockin.id}: ${err.data?.error ?? err.message}`);
  }
}

async function whisper(client, logger, lockin, userId, text) {
  if (!lockin.thread_ts) return;
  try {
    await client.chat.postEphemeral({ channel: lockin.channel_id, thread_ts: lockin.thread_ts, user: userId, text });
  } catch (err) {
    logger.warn(`could not message ${userId} in lock-in ${lockin.id}: ${err.data?.error ?? err.message}`);
  }
}

const greeting = (userId) =>
  `Hi <@${userId}>! This huddle is a lock-in, so I'm tracking how long you're here. The rules are at the top of this thread and at <${RULES_URL}|lockin.ckacha.dev>.`;

const comeBack = (userId) =>
  `Hey <@${userId}>, you left the lock-in huddle! Make sure to join back :D If you're not back within 30 minutes, I'll DM you to send proof of what you got done.`;

async function handleState(client, logger, userId, profile) {
  const { firstJoin, left, emptied } = applyHuddleState(userId, profile);
  if (emptied) await endIfHuddleOver(client, logger, emptied);
  if (left) await whisper(client, logger, left, userId, comeBack(userId));
  if (firstJoin) await whisper(client, logger, firstJoin, userId, greeting(userId));
}

export async function endLockin(client, logger, lockinId, at = Date.now()) {
  if (stopLockin(lockinId, at)) await postSummary(client, lockinId, logger);
}

async function huddleEndedAt(client, lockin) {
  const res = await client.conversations.history({
    channel: lockin.channel_id,
    latest: lockin.thread_ts,
    inclusive: true,
    limit: 1,
  });
  const msg = res.messages?.find((m) => m.ts === lockin.thread_ts);
  if (!msg) throw new Error('huddle message not found');
  const { room } = msg;
  if (!room?.has_ended && !room?.date_end) return null;
  return room.date_end ? Math.max(room.date_end * 1000, lockin.started_at) : Date.now();
}

async function endIfHuddleOver(client, logger, lockin) {
  let endedAt;
  try {
    if (!lockin.thread_ts) throw new Error('no huddle message saved');
    endedAt = await huddleEndedAt(client, lockin);
  } catch (err) {
    logger.warn(`could not check the huddle for lock-in ${lockin.id}: ${err.data?.error ?? err.message}`);
    if (openAttendanceForLockin(lockin.id).length === 0) endedAt = Date.now();
  }
  if (endedAt) await endLockin(client, logger, lockin.id, Math.min(endedAt, Date.now()));
}

const HUDDLE_CHECK_MS = 60 * 1000;

export function startHuddleWatcher(client, logger) {
  const check = async () => {
    for (const lockin of allActiveLockins()) await endIfHuddleOver(client, logger, lockin);
  };
  const tick = () => check().catch((err) => logger.error(`huddle check failed: ${err.message}`));
  setInterval(tick, HUDDLE_CHECK_MS);
  return tick();
}

const MAX_HISTORY_PAGES = 5;
export async function findChannelHuddle(client, channelId) {
  let cursor;
  for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
    const res = await client.conversations.history({ channel: channelId, limit: 200, cursor });
    const msg = res.messages.find(
      (m) => m.subtype === 'huddle_thread' && m.room?.id && !m.room.has_ended && !m.room.date_end,
    );
    if (msg) return { callId: msg.room.id, threadTs: msg.ts, participants: msg.room.participants ?? [] };
    cursor = res.response_metadata?.next_cursor;
    if (!cursor) break;
  }
  return null;
}

export function registerHuddleTracking(app) {
  app.event('user_huddle_changed', async ({ event, client, logger }) => {
    const { id, profile } = event.user;
    logger.debug(`huddle change: ${id} -> ${profile?.huddle_state} (${profile?.huddle_state_call_id})`);
    await handleState(client, logger, id, profile);
  });
}

const MAX_CHANNEL_SCAN = 150;

export async function addCurrentParticipants(client, lockin, participants = [], at = Date.now()) {
  // Known participants go first so the scan limit can't cut them off.
  const members = [...participants];
  let cursor;
  do {
    const res = await client.conversations.members({ channel: lockin.channel_id, limit: 200, cursor });
    members.push(...res.members);
    cursor = res.response_metadata?.next_cursor;
  } while (cursor && members.length < MAX_CHANNEL_SCAN);

  let added = 0;
  for (const userId of [...new Set(members)].slice(0, MAX_CHANNEL_SCAN)) {
    if (userId === lockin.started_by) continue;
    const { profile } = await client.users.profile.get({ user: userId });
    const { inHuddle, callId } = huddleOf(profile);
    if (inHuddle && callId === lockin.call_id) {
      markJoined(lockin.id, userId, at);
      added++;
    }
  }
  return added;
}

export async function reconcileActiveLockins(client, logger) {
  for (const lockin of allActiveLockins()) {
    for (const a of openAttendanceForLockin(lockin.id)) {
      try {
        const { profile } = await client.users.profile.get({ user: a.user_id });
        await handleState(client, logger, a.user_id, profile);
      } catch (err) {
        logger.warn(`could not re-check ${a.user_id}: ${err.message}`);
      }
    }
  }
}
