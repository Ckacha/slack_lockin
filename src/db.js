import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.DB_PATH || 'lockin.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS lockins (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    call_id    TEXT    NOT NULL,   -- Slack's huddle_state_call_id
    channel_id TEXT,               -- where /lockin start was run; summary is posted here
    started_by TEXT    NOT NULL,
    started_at INTEGER NOT NULL,   -- unix ms
    ended_at   INTEGER             -- NULL while running
  );
  CREATE TABLE IF NOT EXISTS attendance (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    lockin_id INTEGER NOT NULL REFERENCES lockins(id),
    user_id   TEXT    NOT NULL,
    joined_at INTEGER NOT NULL,
    left_at   INTEGER              -- NULL while still in the huddle
  );
  CREATE INDEX IF NOT EXISTS idx_attendance_lockin ON attendance(lockin_id);
  CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance(user_id);
`);

const q = {
  createLockin: db.prepare(
    'INSERT INTO lockins (call_id, channel_id, started_by, started_at) VALUES (?, ?, ?, ?)',
  ),
  endLockin: db.prepare('UPDATE lockins SET ended_at = ? WHERE id = ? AND ended_at IS NULL'),
  getLockin: db.prepare('SELECT * FROM lockins WHERE id = ?'),
  activeByCall: db.prepare('SELECT * FROM lockins WHERE call_id = ? AND ended_at IS NULL'),
  activeStartedBy: db.prepare(
    'SELECT * FROM lockins WHERE started_by = ? AND ended_at IS NULL ORDER BY started_at DESC',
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

export const createLockin = (callId, channelId, userId, at) =>
  Number(q.createLockin.run(callId, channelId ?? null, userId, at).lastInsertRowid);
export const endLockin = (id, at) => q.endLockin.run(at, id);
export const getLockin = (id) => q.getLockin.get(id);
export const activeLockinByCall = (callId) => q.activeByCall.get(callId);
export const activeLockinStartedBy = (userId) => q.activeStartedBy.get(userId);
export const allActiveLockins = () => q.allActive.all();

export const addJoin = (lockinId, userId, at) => q.addJoin.run(lockinId, userId, at);
export const closeAttendance = (id, at) => q.closeAttendance.run(at, id);
export const closeAllAttendance = (lockinId, at) => q.closeAllAttendance.run(at, lockinId);
export const openAttendance = (lockinId, userId) => q.openAttendance.get(lockinId, userId);
export const openAttendanceForLockin = (lockinId) => q.openAttendanceForLockin.all(lockinId);
export const openAttendanceForUser = (userId) => q.openAttendanceForUser.get(userId);
export const attendanceSummary = (lockinId, now = Date.now()) =>
  q.summary.all({ id: lockinId, now });
