import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.DB_PATH || 'lockin.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS lockins (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    call_id    TEXT    NOT NULL,   -- Slack's huddle_state_call_id
    channel_id TEXT,               -- where /lockin start was run; summary is posted here
    started_by TEXT    NOT NULL,
    started_at INTEGER NOT NULL,   -- unix ms
    ended_at   INTEGER,            -- NULL while running
    thread_ts  TEXT                -- the huddle's message; its thread is the huddle chat
  );
  CREATE TABLE IF NOT EXISTS attendance (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    lockin_id INTEGER NOT NULL REFERENCES lockins(id),
    user_id   TEXT    NOT NULL,
    joined_at INTEGER NOT NULL,
    left_at   INTEGER              -- NULL while still in the huddle
  );
  CREATE TABLE IF NOT EXISTS checkins (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    lockin_id    INTEGER NOT NULL REFERENCES lockins(id),
    user_id      TEXT    NOT NULL,
    hour         INTEGER NOT NULL,  -- check-in number within the lock-in for this person (1, 2, ...); was the hour number when check-ins were hourly
    prompted_at  INTEGER NOT NULL,
    submitted_at INTEGER,           -- NULL until they fill out the form
    file_id      TEXT,              -- Slack file ID of the video
    description  TEXT,
    UNIQUE (lockin_id, user_id, hour)
  );
  -- Copies of a check-in's video that the bot uploaded, so only the bot (or a workspace admin) can delete them.
  CREATE TABLE IF NOT EXISTS video_copies (
    file_id    TEXT PRIMARY KEY,
    checkin_id INTEGER NOT NULL REFERENCES checkins(id)
  );
  -- Logins to the site's video page. Only a hash of the cookie token is stored.
  CREATE TABLE IF NOT EXISTS web_sessions (
    token_hash TEXT    PRIMARY KEY,
    user_id    TEXT    NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_attendance_lockin ON attendance(lockin_id);
  CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance(user_id);
`);

// Databases made before thread_ts existed need the column added.
if (!db.prepare('PRAGMA table_info(lockins)').all().some((c) => c.name === 'thread_ts')) {
  db.exec('ALTER TABLE lockins ADD COLUMN thread_ts TEXT');
}

const checkinColumns = db.prepare('PRAGMA table_info(checkins)').all().map((c) => c.name);
for (const column of ['delete_requested_at', 'video_deleted_at']) {
  if (!checkinColumns.includes(column)) db.exec(`ALTER TABLE checkins ADD COLUMN ${column} INTEGER`);
}
if (!checkinColumns.includes('file_type')) db.exec('ALTER TABLE checkins ADD COLUMN file_type TEXT');

const q = {
  createCheckin: db.prepare(
    'INSERT OR IGNORE INTO checkins (lockin_id, user_id, hour, prompted_at) VALUES (?, ?, ?, ?)',
  ),
  deleteCheckin: db.prepare('DELETE FROM checkins WHERE id = ?'),
  getCheckin: db.prepare('SELECT * FROM checkins WHERE id = ?'),
  submitCheckin: db.prepare(`
    UPDATE checkins SET submitted_at = ?, file_id = ?, file_type = ?, description = ?
    WHERE id = ? AND user_id = ? AND submitted_at IS NULL
  `),
  setDeleteRequested: db.prepare('UPDATE checkins SET delete_requested_at = ? WHERE id = ?'),
  markVideoDeleted: db.prepare(
    'UPDATE checkins SET video_deleted_at = ?, delete_requested_at = NULL, file_id = NULL WHERE id = ?',
  ),
  addVideoCopy: db.prepare('INSERT INTO video_copies (file_id, checkin_id) VALUES (?, ?)'),
  removeVideoCopy: db.prepare('DELETE FROM video_copies WHERE file_id = ?'),
  videoCopies: db.prepare('SELECT file_id FROM video_copies WHERE checkin_id = ? ORDER BY rowid'),
  pendingCheckin: db.prepare(
    'SELECT 1 FROM checkins WHERE user_id = ? AND submitted_at IS NULL LIMIT 1',
  ),
  recentCheckins: db.prepare('SELECT * FROM checkins WHERE user_id = ? ORDER BY id DESC LIMIT ?'),
  userUploads: db.prepare(
    'SELECT * FROM checkins WHERE user_id = ? AND file_id IS NOT NULL AND video_deleted_at IS NULL ORDER BY id DESC',
  ),
  proofCandidates: db.prepare(`
    SELECT a.lockin_id, a.user_id, l.ended_at,
           MAX(a.left_at IS NULL) AS still_here,
           MAX(a.left_at) AS last_left,
           SUM(COALESCE(a.left_at, :now) - a.joined_at) AS ms,
           (SELECT MAX(prompted_at) FROM checkins c WHERE c.lockin_id = a.lockin_id AND c.user_id = a.user_id) AS last_prompted,
           (SELECT COUNT(*) FROM checkins c WHERE c.lockin_id = a.lockin_id AND c.user_id = a.user_id) AS prompts
    FROM attendance a JOIN lockins l ON l.id = a.lockin_id
    WHERE l.ended_at IS NULL OR l.ended_at > :since
    GROUP BY a.lockin_id, a.user_id
  `),
  recentLockins: db.prepare('SELECT * FROM lockins ORDER BY started_at DESC LIMIT ?'),
  checkinsForLockin: db.prepare('SELECT * FROM checkins WHERE lockin_id = ? ORDER BY prompted_at, id'),
  peopleInLockin: db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM attendance WHERE lockin_id = ?'),

  createSession: db.prepare('INSERT INTO web_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  getSession: db.prepare('SELECT * FROM web_sessions WHERE token_hash = ? AND expires_at > ?'),
  deleteSession: db.prepare('DELETE FROM web_sessions WHERE token_hash = ?'),
  deleteExpiredSessions: db.prepare('DELETE FROM web_sessions WHERE expires_at <= ?'),
  allUserStats: db.prepare(`
    SELECT user_id,
           SUM(COALESCE(left_at, :now) - joined_at) AS ms,
           (SELECT COUNT(*) FROM checkins c WHERE c.user_id = a.user_id) AS prompted,
           (SELECT COUNT(submitted_at) FROM checkins c WHERE c.user_id = a.user_id) AS submitted
    FROM attendance a GROUP BY user_id ORDER BY ms DESC
  `),

  createLockin: db.prepare(
    'INSERT INTO lockins (call_id, channel_id, started_by, started_at, thread_ts) VALUES (?, ?, ?, ?, ?)',
  ),
  endLockin: db.prepare('UPDATE lockins SET ended_at = ? WHERE id = ? AND ended_at IS NULL'),
  getLockin: db.prepare('SELECT * FROM lockins WHERE id = ?'),
  activeByCall: db.prepare('SELECT * FROM lockins WHERE call_id = ? AND ended_at IS NULL'),
  activeInChannel: db.prepare(
    'SELECT * FROM lockins WHERE channel_id = ? AND ended_at IS NULL ORDER BY started_at DESC',
  ),
  allActive: db.prepare('SELECT * FROM lockins WHERE ended_at IS NULL'),

  addJoin: db.prepare('INSERT INTO attendance (lockin_id, user_id, joined_at) VALUES (?, ?, ?)'),
  closeAttendance: db.prepare('UPDATE attendance SET left_at = ? WHERE id = ?'),
  closeAllAttendance: db.prepare(
    'UPDATE attendance SET left_at = ? WHERE lockin_id = ? AND left_at IS NULL',
  ),
  openAttendance: db.prepare(
    'SELECT * FROM attendance WHERE lockin_id = ? AND user_id = ? AND left_at IS NULL',
  ),
  anyAttendance: db.prepare('SELECT 1 FROM attendance WHERE lockin_id = ? AND user_id = ? LIMIT 1'),
  openAttendanceForLockin: db.prepare(
    'SELECT * FROM attendance WHERE lockin_id = ? AND left_at IS NULL',
  ),
  // The running lock-in a user is currently in, if any.
  openAttendanceForUser: db.prepare(`
    SELECT a.*, l.call_id FROM attendance a
    JOIN lockins l ON l.id = a.lockin_id
    WHERE a.user_id = ? AND a.left_at IS NULL AND l.ended_at IS NULL
  `),
  summary: db.prepare(`
    SELECT user_id,
           SUM(COALESCE(left_at, :now) - joined_at) AS ms,
           MIN(joined_at) AS first_joined,
           COUNT(*) AS joins,
           SUM(left_at IS NULL) AS still_here
    FROM attendance WHERE lockin_id = :id
    GROUP BY user_id ORDER BY ms DESC
  `),
};

export const createCheckin = (lockinId, userId, hour, at) => {
  const res = q.createCheckin.run(lockinId, userId, hour, at);
  return res.changes ? Number(res.lastInsertRowid) : null;
};
export const deleteCheckin = (id) => q.deleteCheckin.run(id);
export const getCheckin = (id) => q.getCheckin.get(id);
export const submitCheckin = (id, userId, { fileId, fileType, description }, at = Date.now()) =>
  q.submitCheckin.run(at, fileId, fileType ?? null, description, id, userId).changes > 0;
export const setDeleteRequested = (id, at) => q.setDeleteRequested.run(at, id);
export const markVideoDeleted = (id, at = Date.now()) => q.markVideoDeleted.run(at, id);
export const addVideoCopy = (checkinId, fileId) => q.addVideoCopy.run(fileId, checkinId);
export const removeVideoCopy = (fileId) => q.removeVideoCopy.run(fileId);
export const videoCopies = (checkinId) => q.videoCopies.all(checkinId).map((r) => r.file_id);
export const hasPendingCheckin = (userId) => Boolean(q.pendingCheckin.get(userId));
export const recentCheckins = (userId, limit) => q.recentCheckins.all(userId, limit);
export const userUploads = (userId) => q.userUploads.all(userId);
export const allUserStats = (now = Date.now()) => q.allUserStats.all({ now });
export const recentSessions = (limit) =>
  q.recentLockins.all(limit).map((lockin) => ({
    lockin,
    checkins: q.checkinsForLockin.all(lockin.id),
    people: q.peopleInLockin.get(lockin.id).n,
  }));
export const proofCandidates = (since, now = Date.now()) => q.proofCandidates.all({ since, now });

export const createSession = (tokenHash, userId, expiresAt) => q.createSession.run(tokenHash, userId, expiresAt);
export const getSession = (tokenHash, now = Date.now()) => q.getSession.get(tokenHash, now);
export const deleteSession = (tokenHash) => q.deleteSession.run(tokenHash);
export const deleteExpiredSessions = (now = Date.now()) => q.deleteExpiredSessions.run(now);

export const createLockin = (callId, channelId, userId, at, threadTs) =>
  Number(q.createLockin.run(callId, channelId ?? null, userId, at, threadTs ?? null).lastInsertRowid);
export const endLockin = (id, at) => q.endLockin.run(at, id);
export const getLockin = (id) => q.getLockin.get(id);
export const activeLockinByCall = (callId) => q.activeByCall.get(callId);
export const activeLockinInChannel = (channelId) => q.activeInChannel.get(channelId);
export const allActiveLockins = () => q.allActive.all();

export const addJoin = (lockinId, userId, at) => q.addJoin.run(lockinId, userId, at);
export const closeAttendance = (id, at) => q.closeAttendance.run(at, id);
export const closeAllAttendance = (lockinId, at) => q.closeAllAttendance.run(at, lockinId);
export const openAttendance = (lockinId, userId) => q.openAttendance.get(lockinId, userId);
export const hasAttended = (lockinId, userId) => Boolean(q.anyAttendance.get(lockinId, userId));
export const openAttendanceForLockin = (lockinId) => q.openAttendanceForLockin.all(lockinId);
export const openAttendanceForUser = (userId) => q.openAttendanceForUser.get(userId);
export const attendanceSummary = (lockinId, now = Date.now()) =>
  q.summary.all({ id: lockinId, now });
