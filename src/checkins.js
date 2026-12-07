import * as db from './db.js';
import { escapeText, checkinLabel, proofKind } from './stats.js';
import { formatDuration } from './summary.js';

const MINUTE = 60 * 1000;
const TICK = MINUTE;
const AWAY_MS = 30 * MINUTE;
const MIN_LOCKED_IN_MS = 5 * MINUTE;
const ENDED_WINDOW_MS = 2 * 60 * MINUTE;
const OPEN = 'checkin_open';
const SUBMIT = 'checkin_submit';
const UPLOAD_TYPES = ['mp4', 'mov', 'webm', 'm4v', 'png', 'jpg', 'gif'];
const PICK = 'delete_pick';
const DELETE_PICKED = 'delete_picked';
const DELETE_ALL = 'delete_all';
const PICKER_LIMIT = 10; 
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

const plural = (n, one, many) => (n === 1 ? one : many);
const listIds = (ids) => ids.join(', ');
const shorten = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function deletePicker(userId) {
  const uploads = db.userUploads(userId);
  const open = uploads.filter((c) => !c.delete_requested_at);
  const waiting = uploads.length - open.length;
  const waitingNote = waiting ? ` ${waiting} more ${plural(waiting, 'is', 'are')} already waiting for approval.` : '';
  if (!open.length) {
    return waiting
      ? `Your ${plural(waiting, 'upload is', `${waiting} uploads are`)} already waiting for the owner to approve deleting ${plural(waiting, 'it', 'them')}.`
      : "You don't have any uploads to delete.";
  }

  const shown = open.slice(0, PICKER_LIMIT);
  const more = open.length > shown.length ? ` Showing your newest ${shown.length}; *Delete all* covers all ${open.length}.` : '';
  const text = `*Your uploads (${open.length})*\nTick the ones to delete, or delete them all. The owner approves deletions.${more}${waitingNote}`;
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      {
        type: 'actions',
        block_id: PICK,
        elements: [
          {
            type: 'checkboxes',
            action_id: PICK,
            options: shown.map((c) => ({
              value: String(c.id),
              text: {
                type: 'plain_text',
                text: shorten(`#${c.id} ${proofKind(c)}, ${checkinLabel(c)}, ${new Date(c.submitted_at).toISOString().slice(0, 10)}`, 75),
              },
              ...(c.description ? { description: { type: 'plain_text', text: shorten(c.description, 75) } } : {}),
            })),
          },
        ],
      },
      {
        type: 'actions',
        elements: [
          { type: 'button', action_id: DELETE_PICKED, style: 'danger', text: { type: 'plain_text', text: 'Delete selected' } },
          {
            type: 'button',
            action_id: DELETE_ALL,
            text: { type: 'plain_text', text: `Delete all ${open.length}` },
            confirm: {
              title: { type: 'plain_text', text: 'Delete all your uploads?' },
              text: { type: 'plain_text', text: `This asks the owner to delete all ${open.length} of your uploads.` },
              confirm: { type: 'plain_text', text: 'Delete all' },
              deny: { type: 'plain_text', text: 'Cancel' },
              style: 'danger',
            },
          },
        ],
      },
    ],
  };
}

export async function requestDeletions({ client, userId, checkinIds }) {
  const ids = [...new Set(checkinIds)].sort((a, b) => a - b).filter((id) => {
    const c = db.getCheckin(id);
    return c?.file_id && c.user_id === userId && !c.delete_requested_at;
  });
  if (!ids.length) return 'Nothing new to delete: those are already deleted or waiting for approval.';
  const numbers = ids.join(' ');
  await client.chat.postMessage({
    channel: process.env.OWNER_USER_ID,
    text: `<@${userId}> wants ${plural(ids.length, 'the upload from check-in', 'the uploads from check-ins')} ${listIds(ids)} deleted. Reply \`approve delete ${numbers}\` or \`deny delete ${numbers}\`.`,
  });
  const now = Date.now();
  for (const id of ids) db.setDeleteRequested(id, now);
  return `Asked the owner to delete ${ids.length} ${plural(ids.length, 'upload', 'uploads')} (${plural(ids.length, 'check-in', 'check-ins')} ${listIds(ids)}). I'll message you when they decide.`;
}

async function deleteCopies(client, checkinId) {
  for (const fileId of db.videoCopies(checkinId)) {
    try {
      await client.files.delete({ file: fileId });
    } catch (err) {
      if (!['file_not_found', 'file_deleted'].includes(err.data?.error)) throw err;
    }
    db.removeVideoCopy(fileId);
  }
  db.markVideoDeleted(checkinId);
}

export async function decideDeletions({ client, checkinIds, approve }) {
  const decided = new Map(); // user ID -> check-in IDs
  const missing = [];
  for (const id of new Set(checkinIds)) {
    const checkin = db.getCheckin(id);
    if (!checkin?.delete_requested_at) {
      missing.push(id);
      continue;
    }
    if (approve) await deleteCopies(client, id);
    else db.setDeleteRequested(id, null);
    decided.set(checkin.user_id, [...(decided.get(checkin.user_id) ?? []), id]);
  }
  for (const [userId, ids] of decided) {
    const which = `${plural(ids.length, 'check-in', 'check-ins')} ${listIds(ids)}`;
    await client.chat.postMessage({
      channel: userId,
      text: approve
        ? `My copies of your uploads from ${which} are deleted. Your originals are still in your Slack files, so delete those yourself if you want them gone too.`
        : `Your request to delete the uploads from ${which} was denied.`,
    });
  }
  const done = [...decided.values()].flat();
  const lines = [];
  if (done.length) lines.push(`${approve ? 'Deleted' : 'Kept'} the uploads from ${plural(done.length, 'check-in', 'check-ins')} ${listIds(done)}.`);
  if (missing.length) lines.push(`No deletion request for ${plural(missing.length, 'check-in', 'check-ins')} ${listIds(missing)}.`);
  return lines.join('\n');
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
          text: 'The bot keeps its own copy of your upload, and its owner can see it. To ask for it to be deleted, DM the bot `delete`.',
        },
      ],
    },
  ],
});

const pickedIds = (body) =>
  Object.values(body.state?.values?.[PICK] ?? {})[0]?.selected_options?.map((o) => Number(o.value)) ?? [];

async function answerPicker({ ack, body, client, logger }, chooseIds) {
  await ack();
  const userId = body.user.id;
  const checkinIds = chooseIds(userId, body);
  if (!checkinIds.length) {
    await client.chat.postMessage({ channel: userId, text: 'Tick at least one upload first, then press *Delete selected*.' });
    return;
  }
  let text;
  try {
    text = await requestDeletions({ client, userId, checkinIds });
  } catch (err) {
    const reason = err.data?.error ?? err.message;
    logger.warn(`deletion request from ${userId} failed: ${reason}`);
    text = `That didn't work (${reason}). Send me \`delete\` to try again.`;
  }
  await client.chat.update({ channel: body.channel.id, ts: body.message.ts, text, blocks: [] });
}

export function registerCheckins(app) {
  app.action(PICK, ({ ack }) => ack()); // ticking a box; the buttons read the ticks
  app.action(DELETE_PICKED, (args) => answerPicker(args, (_, body) => pickedIds(body)));
  app.action(DELETE_ALL, (args) =>
    answerPicker(args, (userId) => db.userUploads(userId).filter((c) => !c.delete_requested_at).map((c) => c.id)),
  );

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
        ? ":white_check_mark: Progress logged! If you haven't yet, commit and push to GitHub. Back to locking in!\nTo ask for this upload to be deleted later, send me `delete`."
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
