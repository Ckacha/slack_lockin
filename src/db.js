import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.DB_PATH || 'lockin.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id   TEXT    NOT NULL,
    call_id   TEXT,
    started_at INTEGER NOT NULL,  -- unix ms
    ended_at   INTEGER            -- unix ms, NULL while still in the huddle
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_open ON sessions(ended_at) WHERE ended_at IS NULL;
`);

const q = {
  open: db.prepare('INSERT INTO sessions (user_id, call_id, started_at) VALUES (?, ?, ?)'),
  close: db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?'),
  openFor: db.prepare('SELECT * FROM sessions WHERE user_id = ? AND ended_at IS NULL'),
  allOpen: db.prepare('SELECT * FROM sessions WHERE ended_at IS NULL'),

  totalSince: db.prepare(`
    SELECT COALESCE(SUM(MIN(COALESCE(ended_at, :now), :now) - MAX(started_at, :since)), 0) AS ms
    FROM sessions
    WHERE user_id = :user AND COALESCE(ended_at, :now) > :since
  `),
  leaderboardSince: db.prepare(`
    SELECT user_id, SUM(MIN(COALESCE(ended_at, :now), :now) - MAX(started_at, :since)) AS ms
    FROM sessions
    WHERE COALESCE(ended_at, :now) > :since
    GROUP BY user_id
    ORDER BY ms DESC
    LIMIT :limit
  `),
};

export function openSession(userId, callId, at = Date.now()) {
  q.open.run(userId, callId ?? null, at);
}

export function closeSession(id, at = Date.now()) {
  q.close.run(at, id);
}

export function getOpenSession(userId) {
  return q.openFor.get(userId);
}

export function getAllOpenSessions() {
  return q.allOpen.all();
}

export function totalSince(userId, since, now = Date.now()) {
  return q.totalSince.get({ user: userId, since, now }).ms;
}

export function leaderboardSince(since, limit = 10, now = Date.now()) {
  return q.leaderboardSince.all({ since, now, limit });
}
