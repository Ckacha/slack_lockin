import { applyHuddleState, huddleOf, markJoined } from './lockins.js';
import { allActiveLockins, openAttendanceForLockin } from './db.js';
import { postSummary } from './summary.js';

async function handleState(client, logger, userId, profile) {
  for (const lockinId of applyHuddleState(userId, profile)) {
    await postSummary(client, lockinId, logger);
  }
}

export function registerHuddleTracking(app) {
  app.event('user_huddle_changed', async ({ event, client, logger }) => {
    const { id, profile } = event.user;
    logger.debug(`huddle change: ${id} -> ${profile?.huddle_state} (${profile?.huddle_state_call_id})`);
    await handleState(client, logger, id, profile);
  });
}

const MAX_CHANNEL_SCAN = 150;

export async function addCurrentParticipants(client, lockin, at = Date.now()) {
  const members = [];
  let cursor;
  do {
    const res = await client.conversations.members({ channel: lockin.channel_id, limit: 200, cursor });
    members.push(...res.members);
    cursor = res.response_metadata?.next_cursor;
  } while (cursor && members.length < MAX_CHANNEL_SCAN);

  let added = 0;
  for (const userId of members.slice(0, MAX_CHANNEL_SCAN)) {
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
