import { openSession, closeSession, getOpenSession, getAllOpenSessions } from './db.js';

const IN_HUDDLE = 'in_a_huddle';

export function applyHuddleState(userId, profile, at = Date.now()) {
  const inHuddle = profile?.huddle_state === IN_HUDDLE;
  const callId = profile?.huddle_state_call_id ?? null;
  const open = getOpenSession(userId);

  if (open && (!inHuddle || (callId && open.call_id && callId !== open.call_id))) {
    closeSession(open.id, at);
  }
  const stillOpen = open && inHuddle && (!callId || !open.call_id || callId === open.call_id);
  if (inHuddle && !stillOpen) {
    openSession(userId, callId, at);
  }
}

export function registerHuddleTracking(app) {
  app.event('user_huddle_changed', async ({ event, logger }) => {
    const user = event.user;
    logger.debug(`huddle change: ${user.id} -> ${user.profile?.huddle_state}`);
    applyHuddleState(user.id, user.profile);
  });
}

export async function reconcileOpenSessions(client, logger) {
  for (const s of getAllOpenSessions()) {
    try {
      const { profile } = await client.users.profile.get({ user: s.user_id });
      applyHuddleState(s.user_id, profile);
    } catch (err) {
      logger.warn(`could not reconcile ${s.user_id}: ${err.message}`);
    }
  }
}
