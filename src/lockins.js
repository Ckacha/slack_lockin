import * as db from './db.js';

const IN_HUDDLE = 'in_a_huddle';

export function huddleOf(profile) {
  return {
    inHuddle: profile?.huddle_state === IN_HUDDLE,
    callId: profile?.huddle_state_call_id || null,
  };
}
 
export function startLockin({ callId, channelId, threadTs, userId, starterInHuddle, at = Date.now() }) {
  const existing = db.activeLockinByCall(callId);
  if (existing) return { lockin: existing, alreadyRunning: true };
  const id = db.createLockin(callId, channelId, userId, at, threadTs);
  if (starterInHuddle) db.addJoin(id, userId, at);
  return { lockin: db.getLockin(id), alreadyRunning: false };
}

export function markJoined(lockinId, userId, at = Date.now()) {
  if (!db.openAttendance(lockinId, userId)) db.addJoin(lockinId, userId, at);
}

export function stopLockin(lockinId, at = Date.now()) {
  db.closeAllAttendance(lockinId, at);
  return db.endLockin(lockinId, at).changes > 0;
}

export function applyHuddleState(userId, profile, at = Date.now()) {
  const { inHuddle, callId } = huddleOf(profile);
  let firstJoin = null;
  let left = null; 
  let emptied = null; 

  const open = db.openAttendanceForUser(userId);
  if (open && (!inHuddle || open.call_id !== callId)) {
    db.closeAttendance(open.id, at);
    const lockin = db.getLockin(open.lockin_id);
    if (db.openAttendanceForLockin(open.lockin_id).length === 0) emptied = lockin;
    else left = lockin;
  }

  if (inHuddle && callId) {
    const lockin = db.activeLockinByCall(callId);
    if (lockin) {
      if (!db.hasAttended(lockin.id, userId)) firstJoin = lockin;
      markJoined(lockin.id, userId, at);
    }
  }
  return { firstJoin, left, emptied };
}

export const findChannelLockin = (channelId) => db.activeLockinInChannel(channelId) ?? null;