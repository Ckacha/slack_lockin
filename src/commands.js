import { startLockin, findChannelLockin, huddleOf } from './lockins.js';
import { addCurrentParticipants, endLockin, findChannelHuddle, postRules } from './huddles.js';
import { canUse, isOwner, NOT_ALLOWED } from './admins.js';
import { trackText } from './summary.js';

const help = (cmd) =>
  [
    `*${cmd} start*: track the huddle going in this channel`,
    `*${cmd} track*: see how many lock-ins are running right now`,
    `*${cmd} stop*: end the lock-in in this channel now and post the results (owner only)`,
    `*${cmd} info*: how the bot works`,
  ].join('\n');

const info = (cmd) =>
  [
    '*Lockin* tracks how long people stay in a huddle.',
    `Start a huddle in a channel and run \`${cmd} start\` there. The bot records when each person joins and leaves.`,
    `When the huddle ends (or the owner runs \`${cmd} stop\`), it posts how long the lock-in lasted and how long each person was in.`,
    "When the lock-in ends, or after you've been out of the huddle for 30 minutes, the bot DMs you to log a short video or screenshot and a description of what you did.",
  ].join('\n');

const huddleLookupErrors = {
  not_in_channel: "I'm not in this channel, so I can't see its huddle. Add me with `/invite`, then try again.",
  channel_not_found: "I'm not in this channel, so I can't see its huddle. Add me with `/invite`, then try again.",
  missing_scope: "I don't have permission to read this channel's huddles. My Slack app needs the history scopes and a reinstall.",
};

export function registerCommands(app) {
  app.command(/^\/lockin/, async ({ command, ack, respond, client, logger }) => {
    await ack();
    const sub = command.text.trim().toLowerCase();
    const userId = command.user_id;
    const say = (text, inChannel = false) =>
      respond({ response_type: inChannel ? 'in_channel' : 'ephemeral', text });

    if (!(await canUse(client, logger, userId))) return say(NOT_ALLOWED);

    if (!sub) {
      return say(`:warning: \`${command.command}\` needs an option after it:\n${help(command.command)}`);
    }

    if (sub === 'start') {
      let huddle;
      try {
        huddle = await findChannelHuddle(client, command.channel_id);
      } catch (err) {
        const code = err.data?.error ?? err.message;
        logger.warn(`could not look for a huddle in ${command.channel_id}: ${code}`);
        return say(huddleLookupErrors[code] ?? "I couldn't check this channel for a huddle. Try again in a bit.");
      }
      if (!huddle) return say('Hey, you need to start a huddle in this channel before using this command.');

      const { profile } = await client.users.profile.get({ user: userId });
      const starter = huddleOf(profile);

      const { lockin, alreadyRunning } = startLockin({
        callId: huddle.callId,
        channelId: command.channel_id,
        threadTs: huddle.threadTs,
        userId,
        starterInHuddle: starter.inHuddle && starter.callId === huddle.callId,
      });
      if (alreadyRunning) {
        return say(`This huddle is already being tracked (started by <@${lockin.started_by}>).`);
      }

      await say("Got it! I'm tracking the huddle in this channel right now.", true);
      await postRules(client, logger, lockin);

      addCurrentParticipants(client, lockin, huddle.participants)
        .then((n) => logger.info(`lock-in ${lockin.id}: ${n} people were already in the huddle`))
        .catch((err) => logger.warn(`could not scan current participants: ${err.data?.error ?? err.message}`));
      return;
    }

    if (sub === 'stop') {
      if (!isOwner(userId)) return say('Only the owner can stop a lock-in. It ends by itself when the huddle ends.');
      const lockin = findChannelLockin(command.channel_id);
      if (!lockin) return say("There's no lock-in running in this channel.");
      await endLockin(client, logger, lockin.id);
      return say('Lock-in stopped. Results posted.');
    }

    if (sub === 'track') return say(trackText());

    if (sub === 'info') return say(info(command.command));

    return say(`:warning: \`${sub}\` isn't an option. Use one of these:\n${help(command.command)}`);
  });
}
