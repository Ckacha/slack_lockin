import { applyHuddleState, huddleOf, markJoined } from './lockins.js';
import { allActiveLockins, openAttendanceForLockin } from './db.js';
import { postSummary } from './summary.js';

const RULES_URL = 'https://lockin.ckacha.dev';

const RULES = [
  'Stay in the huddle while you work. I count how long each person is in.',
  "Every hour you're in, I'll DM you. Send a short video and a few lines about what you got done.",
  'Commit and push to your GitHub repo at every check-in.',
  'When everyone leaves, I post how long the lock-in lasted and how long each person stayed.',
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

async function greet(client, logger, lockin, userId) {
  if (!lockin.thread_ts) return;
  try {
    await client.chat.postEphemeral({
      channel: lockin.channel_id,
      thread_ts: lockin.thread_ts,
      user: userId,
      text: `Hi <@${userId}>! This huddle is a lock-in, so I'm tracking how long you're here. The rules are at the top of this thread and at <${RULES_URL}|lockin.ckacha.dev>.`,
    });
  } catch (err) {
    logger.warn(`could not greet ${userId}: ${err.data?.error ?? err.message}`);
  }
}

async function handleState(client, logger, userId, profile) {
  const { ended, firstJoin } = applyHuddleState(userId, profile);
  for (const lockinId of ended) await postSummary(client, lockinId, logger);
  if (firstJoin) await greet(client, logger, firstJoin, userId);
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
