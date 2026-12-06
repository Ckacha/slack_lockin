import { formatDuration } from '../summary.js';
import { checkinLabel } from '../stats.js';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const when = (ms) => {
  const date = new Date(ms);
  const text = date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return `<time datetime="${date.toISOString()}">${esc(text)}</time>`;
};

const slackNames = new Map();
async function cachedName(key, lookup, fallback) {
  if (!slackNames.has(key)) {
    try {
      slackNames.set(key, await lookup());
    } catch {
      return fallback;
    }
  }
  return slackNames.get(key);
}

const nameOf = (client, userId) =>
  cachedName(
    `user:${userId}`,
    async () => {
      const { user } = await client.users.info({ user: userId });
      return user.profile?.display_name || user.real_name || user.name || userId;
    },
    userId,
  );

const channelOf = (client, channelId) =>
  cachedName(
    `channel:${channelId}`,
    async () => `#${(await client.conversations.info({ channel: channelId })).channel.name}`,
    'unknown channel',
  );

const layout = (title, body) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${esc(title)} · lockin</title>
    <link rel="icon" href="/bot.webp" type="image/webp" />
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body>
    <main class="app">${body}</main>
  </body>
</html>`;

const topBar = (title, back) => `
  <div class="bar">
    <h1>${back ? `<a href="${back}">&larr;</a> ` : ''}${esc(title)}</h1>
    <form method="post" action="/logout"><button type="submit">log out</button></form>
  </div>`;

// Check-ins from before screenshots were allowed have no file_type: they are videos.
const isImage = (c) => Boolean(c.file_type?.startsWith('image/'));
const kind = (c) => (isImage(c) ? 'screenshot' : 'video');

const status = (c) => {
  if (c.video_deleted_at) return `<span class="tag">${kind(c)} deleted</span>`;
  const watch = `<a href="/videos/${c.id}">${isImage(c) ? 'view' : 'watch'}</a>`;
  return c.delete_requested_at ? `${watch} <span class="tag">deletion requested</span>` : watch;
};

export async function videoList(client, sessions, now = Date.now()) {
  if (!sessions.length) return layout('lock-ins', `${topBar('lock-ins')}<p class="note">No lock-ins yet.</p>`);
  const sections = [];
  for (const { lockin, checkins, people } of sessions) {
    const length = lockin.ended_at
      ? `lasted ${formatDuration(lockin.ended_at - lockin.started_at)}`
      : `running for ${formatDuration(now - lockin.started_at)} <span class="tag">live</span>`;
    const rows = [];
    for (const c of checkins) {
      const what = c.submitted_at ? esc(c.description) : '<span class="tag">no proof yet</span>';
      rows.push(`
        <tr>
          <td>${esc(await nameOf(client, c.user_id))}${c.hour > 1 ? ` <span class="note">(part ${c.hour})</span>` : ''}</td>
          <td>${c.submitted_at ? kind(c) : ''}</td>
          <td class="what">${what}</td>
          <td>${c.submitted_at ? status(c) : ''}</td>
        </tr>`);
    }
    const table = rows.length
      ? `<table class="videos">
          <thead><tr><th>who</th><th>proof</th><th>what they did</th><th></th></tr></thead>
          <tbody>${rows.join('')}</tbody>
        </table>`
      : '<p class="note">Nobody has been asked for proof yet.</p>';
    sections.push(`
      <section class="session">
        <h2>${when(lockin.started_at)}</h2>
        <p class="note">Lock-in #${lockin.id} in ${esc(await channelOf(client, lockin.channel_id))} · ${length} ·${people} ${people === 1 ? 'person' : 'people'}</p>
        ${table}
      </section>`);
  }
  return layout('lock-ins', `${topBar('lock-ins')}${sections.join('')}`);
}

export async function videoPage(client, c, lockin) {
  const where = lockin
    ? ` · lock-in in ${esc(await channelOf(client, lockin.channel_id))}, started ${when(lockin.started_at)}`
    : '';
  const name = await nameOf(client, c.user_id);
  const src = `/videos/${c.id}/file`;
  let player = `<video controls preload="metadata" src="${src}"></video>`;
  if (c.video_deleted_at) player = `<p class="note">This ${kind(c)} was deleted.</p>`;
  else if (isImage(c)) player = `<a href="${src}"><img class="proof" src="${src}" alt="Screenshot from check-in ${c.id}" /></a>`;
  return layout(
    `${name}, ${checkinLabel(c)}`,
    `${topBar(`${name}, ${checkinLabel(c)}`, '/videos')}
    <p class="note">Check-in ${c.id} · submitted ${when(c.submitted_at)}${where}${c.delete_requested_at ? ' · <span class="tag">deletion requested</span>' : ''}</p>
    ${player}
    <p class="what">${esc(c.description)}</p>`,
  );
}

export const loginPage = (token) =>
  layout(
    'log in',
    `<h1>log in</h1>
    <p class="note">Log in to see check-ins. This link only works once.</p>
    <form method="post" action="/login">
      <input type="hidden" name="token" value="${esc(token)}" />
      <button type="submit">log in</button>
    </form>`,
  );

export const message = (title, text) => layout(title, `<h1>${esc(title)}</h1><p class="note">${text}</p>`);

export const loginNeeded = () =>
  message('owner only', 'This page is only for the bot&#39;s owner. DM the bot <code>site</code> in Slack to get a login link.');

export const badLink = () =>
  message('link expired', 'That login link expired or was already used. DM the bot <code>site</code> for a new one.');
