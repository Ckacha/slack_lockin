const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const when = (ms) => {
  const date = new Date(ms);
  const text = date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return `<time datetime="${date.toISOString()}">${esc(text)}</time>`;
};

const names = new Map();
async function nameOf(client, userId) {
  if (!names.has(userId)) {
    try {
      const { user } = await client.users.info({ user: userId });
      names.set(userId, user.profile?.display_name || user.real_name || user.name || userId);
    } catch {
      return userId;
    }
  }
  return names.get(userId);
}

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

export async function videoList(client, checkins) {
  if (!checkins.length) return layout('check-ins', `${topBar('check-ins')}<p class="note">No check-ins yet.</p>`);
  const rows = [];
  for (const c of checkins) {
    rows.push(`
      <tr>
        <td>${when(c.submitted_at)}</td>
        <td>${esc(await nameOf(client, c.user_id))}</td>
        <td>${c.hour}</td>
        <td>${kind(c)}</td>
        <td class="what">${esc(c.description)}</td>
        <td>${status(c)}</td>
      </tr>`);
  }
  return layout(
    'check-ins',
    `${topBar('check-ins')}
    <table class="videos">
      <thead><tr><th>submitted</th><th>who</th><th>hour</th><th>proof</th><th>what they did</th><th></th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>`,
  );
}

export async function videoPage(client, c) {
  const name = await nameOf(client, c.user_id);
  const src = `/videos/${c.id}/file`;
  let player = `<video controls preload="metadata" src="${src}"></video>`;
  if (c.video_deleted_at) player = `<p class="note">This ${kind(c)} was deleted.</p>`;
  else if (isImage(c)) player = `<a href="${src}"><img class="proof" src="${src}" alt="Screenshot from check-in ${c.id}" /></a>`;
  return layout(
    `${name}, hour ${c.hour}`,
    `${topBar(`${name}, hour ${c.hour}`, '/videos')}
    <p class="note">Check-in ${c.id} · submitted ${when(c.submitted_at)}${c.delete_requested_at ? ' · <span class="tag">deletion requested</span>' : ''}</p>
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
