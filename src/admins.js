import { hasPendingCheckin } from './db.js';
import { statsText, userStatsText } from './stats.js';
import { sendVideo, requestDeletion, decideDeletion } from './checkins.js';
import { createLoginLink } from './web/auth.js';

export const isOwner = (userId) => Boolean(userId) && userId === process.env.OWNER_USER_ID;
const TEAM_HANDLE = process.env.LOCKIN_GROUP_HANDLE || 'lockin-team';
const TEAM_CACHE_MS = 60 * 1000;

let team = { groupId: null, ids: new Set(), at: 0 };

async function teamMembers(client, logger) {
  if (Date.now() - team.at < TEAM_CACHE_MS) return team.ids;
  try {
    let groupId = team.groupId;
    if (!groupId) {
      const { usergroups } = await client.usergroups.list();
      groupId = usergroups.find((g) => g.handle === TEAM_HANDLE && !g.date_delete)?.id;
      if (!groupId) throw new Error(`there's no user group @${TEAM_HANDLE}`);
    }
    const { users } = await client.usergroups.users.list({ usergroup: groupId });
    team = { groupId, ids: new Set(users), at: Date.now() };
  } catch (err) {
    logger.warn(`could not load @${TEAM_HANDLE} members: ${err.data?.error ?? err.message}`);
  }
  return team.ids;
}

export const canUse = async (client, logger, userId) =>
  isOwner(userId) || (await teamMembers(client, logger)).has(userId);
export const NOT_ALLOWED = `Sorry, only people in @${TEAM_HANDLE} can use this bot.`;

const SLASH = process.env.LOCKIN_COMMAND || '/lockin';
const USER_HELP = [
  '*help*: show this list',
  `*team*: see who can use the bot (members of @${TEAM_HANDLE}, changed in Slack)`,
  '*delete video 12*: ask for your own check-in upload to be deleted',
];
const OWNER_HELP = [
  "*stats*: everyone's time locked in and check-ins",
  '*stats @someone*: their recent check-ins',
  '*video 12*: see the video or screenshot from check-in 12',
  '*site*: get a login link for the check-ins page',
  '*approve delete 12* / *deny delete 12*: answer a deletion request',
];
const SLASH_HELP = `*In a channel:* ${['start', 'track', 'stop', 'info'].map((s) => `\`${SLASH} ${s}\``).join(', ')} (stop is owner only)`;

function helpText(userId, unknown) {
  const lines = [unknown ? "I don't know that one. Here's what you can send me:" : "*Here's what you can send me:*", ...USER_HELP];
  if (isOwner(userId)) lines.push('', '*Owner only:*', ...OWNER_HELP);
  lines.push('', SLASH_HELP);
  return lines.join('\n');
}

const USE_BUTTON = 'To log your progress, press *Log my progress* on my last check-in message and attach your video or screenshot there.';

async function statsReply({ message, text, client, context, logger }) {
  if (/^stats$/i.test(text)) return statsText();
  if (/^site$/i.test(text)) {
    const link = createLoginLink(message.user);
    return { text: `<${link}|Open the check-ins>. The link works once, for 10 minutes.`, unfurl_links: false };
  }
  const user = text.match(/^stats\s+<@([A-Z0-9]+)(?:\|[^>]*)?>$/i);
  if (user) return userStatsText(user[1]);
  const video = text.match(/^video\s+(\d+)$/i);
  if (!video) return helpText(message.user, true);
  try {
    return await sendVideo({ client, token: context.botToken, channel: message.channel, checkinId: Number(video[1]) });
  } catch (err) {
    const reason = err.data?.error ?? err.message;
    logger.warn(`could not send video ${video[1]}: ${reason}`);
    return `I couldn't get that video (${reason}).`;
  }
}

async function deletionReply({ message, text, client, logger }) {
  const match = text.match(/^(?:(approve|deny)\s+delete|delete\s+video)\s+(\d+)$/i);
  if (!match) {
    return /^delete\b/i.test(text)
      ? 'Send `delete video <number>`. The number is in the message I sent when you logged your progress.'
      : undefined;
  }
  const decision = match[1]?.toLowerCase();
  const checkinId = Number(match[2]);
  if (decision && !isOwner(message.user)) return 'Only the owner can answer deletion requests.';
  try {
    return decision
      ? await decideDeletion({ client, checkinId, approve: decision === 'approve' })
      : await requestDeletion({ client, checkinId, userId: message.user });
  } catch (err) {
    const reason = err.data?.error ?? err.message;
    logger.warn(`deletion for check-in ${checkinId} failed: ${reason}`);
    return `That didn't work (${reason}). Try again in a bit.`;
  }
}

async function teamReply({ message, text, client, logger }) {
  if (!(await canUse(client, logger, message.user))) {
    return `${NOT_ALLOWED} You can still ask for your own check-in upload to be deleted: send \`delete video 12\`.`;
  }
  if (!/^team$/i.test(text)) return helpText(message.user, Boolean(text) && !/^help$/i.test(text));
  const ids = [...new Set([process.env.OWNER_USER_ID, ...(await teamMembers(client, logger))])].filter(Boolean);
  return `*Who can use the bot* (members of @${TEAM_HANDLE}):\n${ids.map((id) => `• <@${id}>${isOwner(id) ? ' (owner)' : ''}`).join('\n')}`;
}

export function registerAdminDms(app) {
  app.message(async ({ message, say, client, context, logger }) => {
    if (message.channel_type !== 'im' || message.bot_id) return;
    const isUpload = message.subtype === 'file_share';
    if (message.subtype && !isUpload) return;
    const text = (message.text ?? '').replaceAll('`', '').trim();

    const deletion = await deletionReply({ message, text, client, logger });
    if (deletion) {
      await say(deletion);
      return;
    }

    if (hasPendingCheckin(message.user) && (isUpload || !(await canUse(client, logger, message.user)))) {
      await say(USE_BUTTON);
      return;
    }
    const ownerCommand = /^(stats|video|site)\b/i.test(text);
    const reply =
      ownerCommand && isOwner(message.user)
        ? await statsReply({ message, text, client, context, logger })
        : await teamReply({ message, text, client, logger });
    if (reply) await say(reply);
  });
}
