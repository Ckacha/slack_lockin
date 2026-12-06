import * as db from './db.js';
import { escapeText, checkinLabel } from './stats.js';
import { formatDuration } from './summary.js';

const MINUTE = 60 * 1000;
const TICK = MINUTE;
const AWAY_MS = 30 * MINUTE;
const MIN_LOCKED_IN_MS = 5 * MINUTE;
const ENDED_WINDOW_MS = 2 * 60 * MINUTE;
const OPEN = 'checkin_open';
const SUBMIT = 'checkin_submit';
const UPLOAD_TYPES = ['mp4', 'mov', 'webm', 'm4v', 'png', 'jpg', 'gif'];
export const isProofType = (mimetype) => /^(video|image)\//.test(mimetype ?? '') && mimetype !== 'image/svg+xml';

async function sendPrompt(client, checkinId, row) {
  const why = row.ended_at ? 'The lock-in is over' : "You've been out of the lock-in huddle for a while";
  const text = `${why}, nice work! You were locked in for ${formatDuration(row.ms)}. Upload a short video or a screenshot showing what you got done, and write a bit about it.`;
  await client.chat.postMessage({
    channel: row.user_id,
    text,
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `${text}\n\n:octocat: Good time to commit and push to your GitHub repo too!` },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            style: 'primary',
            action_id: OPEN,
            value: String(checkinId),
            text: { type: 'plain_text', text: 'Log my progress' },
          },
        ],
      },
    ],
  });
}

const isDue = (row, now) =>
  !row.still_here &&
  row.ms >= MIN_LOCKED_IN_MS &&
  (row.ended_at != null || row.last_left <= now - AWAY_MS) &&
  (row.last_prompted == null || row.last_prompted < row.last_left);

export async function promptDueCheckins(client, logger, now = Date.now()) {
  for (const row of db.proofCandidates(now - ENDED_WINDOW_MS, now)) {
    if (!isDue(row, now)) continue;
    const id = db.createCheckin(row.lockin_id, row.user_id, row.prompts + 1, now);
    if (!id) continue;
    try {
      await sendPrompt(client, id, row);
    } catch (err) {
      db.deleteCheckin(id);
      logger.warn(`could not send check-in to ${row.user_id}: ${err.data?.error ?? err.message}`);
    }
  }
}

export function startCheckinTimer(client, logger) {
  const tick = () =>
    promptDueCheckins(client, logger).catch((err) => logger.error(`check-in timer failed: ${err.message}`));
  setInterval(tick, TICK);
  return tick();
}

async function fetchSlackFile(client, token, fileId, headers = {}) {
  const { file } = await client.files.info({ file: fileId });
  const url = new URL(file.url_private_download ?? file.url_private);
  if (url.protocol !== 'https:' || url.hostname !== 'files.slack.com') throw new Error('unexpected file host');
  const res = await fetch(url, { headers: { ...headers, Authorization: `Bearer ${token}` } });
  if (!res.ok || res.headers.get('content-type')?.startsWith('text/html')) {
    await res.body?.cancel();
    throw new Error(`download failed (${res.status})`);
  }
  return { file, res };
}

async function download(client, token, fileId) {
  const { file, res } = await fetchSlackFile(client, token, fileId);
  return { file: Buffer.from(await res.arrayBuffer()), filename: file.name ?? 'checkin.mp4' };
}

const videoSource = (checkin) => db.videoCopies(checkin.id)[0] ?? checkin.file_id;

export async function openVideo({ client, token, checkinId, range }) {
  const checkin = db.getCheckin(checkinId);
  if (!checkin?.file_id) return null;
  return fetchSlackFile(client, token, videoSource(checkin), range ? { Range: range } : {});
}

async function copyVideo({ client, token, checkin, share = {} }) {
  const video = await download(client, token, videoSource(checkin));
  const res = await client.filesUploadV2({ ...video, ...share });
  for (const { id } of res.files.flatMap((r) => r.files ?? [])) db.addVideoCopy(checkin.id, id);
}

export async function sendVideo({ client, token, channel, checkinId }) {
  const checkin = db.getCheckin(checkinId);
  if (!checkin?.file_id) return `There's no video for check-in ${checkinId}.`;
  const comment = `<@${checkin.user_id}>, ${checkinLabel(checkin)}: ${escapeText(checkin.description)}`;
  await copyVideo({ client, token, checkin, share: { channel_id: channel, initial_comment: comment } });
  return null;
}

export async function requestDeletion({ client, checkinId, userId }) {
  const checkin = db.getCheckin(checkinId);
  if (!checkin?.file_id || checkin.user_id !== userId) return `You don't have a video for check-in ${checkinId}.`;
  if (checkin.delete_requested_at) return "You've already asked for that one to be deleted. It's waiting for approval.";
  await client.chat.postMessage({
    channel: process.env.OWNER_USER_ID,
    text: `<@${userId}> wants the video from check-in ${checkinId} deleted. Reply \`approve delete ${checkinId}\` or \`deny delete ${checkinId}\`.`,
  });
  db.setDeleteRequested(checkinId, Date.now());
  return "Deletion requested. I'll message you when it's been decided.";
}

export async function decideDeletion({ client, checkinId, approve }) {
  const checkin = db.getCheckin(checkinId);
  if (!checkin?.delete_requested_at) return `There's no deletion request for check-in ${checkinId}.`;
  if (approve) {
    for (const fileId of db.videoCopies(checkinId)) {
      try {
        await client.files.delete({ file: fileId });
      } catch (err) {
        if (!['file_not_found', 'file_deleted'].includes(err.data?.error)) throw err;
      }
      db.removeVideoCopy(fileId);
    }
    db.markVideoDeleted(checkinId);
  } else {
    db.setDeleteRequested(checkinId, null);
  }
  await client.chat.postMessage({
    channel: checkin.user_id,
    text: approve
      ? `My copies of your check-in ${checkinId} video are deleted. Your original upload is still in your Slack files, so delete that yourself if you want it gone too.`
      : `Your request to delete the check-in ${checkinId} video was denied.`,
  });
  return approve ? `Deleted the video from check-in ${checkinId}.` : `Kept the video from check-in ${checkinId}.`;
}

const modal = (checkinId) => ({
  type: 'modal',
  callback_id: SUBMIT,
  private_metadata: String(checkinId),
  title: { type: 'plain_text', text: 'Log your progress' },
  submit: { type: 'plain_text', text: 'Submit' },
  blocks: [
    {
      type: 'input',
      block_id: 'video',
      label: { type: 'plain_text', text: 'Short video or screenshot of what you have so far' },
      element: { type: 'file_input', action_id: 'value', filetypes: UPLOAD_TYPES, max_files: 1 },
    },
    {
      type: 'input',
      block_id: 'description',
      label: { type: 'plain_text', text: 'What have you done?' },
      element: { type: 'plain_text_input', action_id: 'value', multiline: true, max_length: 500 },
    },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: "Don't forget to commit your work to your GitHub repo!" },
        {
          type: 'mrkdwn',
          text: `The bot keeps its own copy of your upload, and its owner can see it. To ask for it to be deleted, DM the bot \`delete video ${checkinId}\`.`,
        },
      ],
    },
  ],
});

export function registerCheckins(app) {
  app.action(OPEN, async ({ ack, action, body, client }) => {
    await ack();
    const checkin = db.getCheckin(Number(action.value));
    if (!checkin || checkin.user_id !== body.user.id) return;
    if (checkin.submitted_at) {
      await client.chat.postMessage({ channel: body.user.id, text: "You've already logged this one. Nice work!" });
      return;
    }
    await client.views.open({ trigger_id: body.trigger_id, view: modal(checkin.id) });
  });

  app.view(SUBMIT, async ({ ack, body, view, client, context, logger }) => {
    const { video, description } = view.state.values;
    const file = video.value.files?.[0];
    if (!file || (file.mimetype && !isProofType(file.mimetype))) {
      await ack({ response_action: 'errors', errors: { video: 'Please attach a video or a screenshot.' } });
      return;
    }
    const checkinId = Number(view.private_metadata);
    const saved = db.submitCheckin(checkinId, body.user.id, {
      fileId: file.id,
      fileType: file.mimetype,
      description: description.value.value,
    });
    await ack();
    await client.chat.postMessage({
      channel: body.user.id,
      text: saved
        ? ":white_check_mark: Progress logged! If you haven't yet, commit and push to GitHub. Back to locking in!\nTo ask for this upload to be deleted later, send me `delete video " + checkinId + '`.'
        : "That check-in was already logged.",
    });
    if (!saved) return;
    try {
      await copyVideo({ client, token: context.botToken, checkin: db.getCheckin(checkinId) });
    } catch (err) {
      const reason = err.data?.error ?? err.message;
      logger.warn(`could not copy video for check-in ${checkinId}: ${reason}`);
      await client.chat.postMessage({
        channel: process.env.OWNER_USER_ID,
        text: `I couldn't save my own copy of the check-in ${checkinId} video (${reason}). Send me \`video ${checkinId}\` to try again before they delete it.`,
      });
    }
  });
}
