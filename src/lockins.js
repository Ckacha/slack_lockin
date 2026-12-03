import * as db from './db.js';

const IN_HUDDLE = 'in_a_huddle';

export function huddleOf(profile) {
  return {
    inHuddle: profile?.huddle_state === IN_HUDDLE,
    callId: profile?.huddle_state_call_id || null,
  };
}
 
export function startLockin({ callId, channelId, userId, at = Date.now() }) {
  const existing = db.activeLockinByCall(callId);
  if (existing) return { lockin: existing, alreadyRunning: true };
  const id = db.createLockin(callId, channelId, userId, at);
  db.addJoin(id, userId, at);
  return { lockin: db.getLockin(id), alreadyRunning: false };
}

export function markJoined(lockinId, userId, at = Date.now()) {
  if (!db.openAttendance(lockinId, userId)) db.addJoin(lockinId, userId, at);
}

export function stopLockin(lockinId, at = Date.now()) {
  db.closeAllAttendance(lockinId, at);
  db.endLockin(lockinId, at);
}

export function applyHuddleState(userId, profile, at = Date.now()) {
  const { inHuddle, callId } = huddleOf(profile);
  const ended = [];

  const open = db.openAttendanceForUser(userId);
  if (open && (!inHuddle || open.call_id !== callId)) {
    db.closeAttendance(open.id, at);
    if (db.openAttendanceForLockin(open.lockin_id).length === 0) {
      db.endLockin(open.lockin_id, at);
      ended.push(open.lockin_id);
    }
  }

  if (inHuddle && callId) {
    const lockin = db.activeLockinByCall(callId);
    if (lockin) markJoined(lockin.id, userId, at);
  }
  return ended;
}

export function findUsersLockin(userId) {sdxS
  const open = db.openAttendanceForUser(userId);
  if (open) return db.getLockin(open.lockin_id);
  return db.activeLockinStartedBy(userId) ?? null;
}