import { startLockin, stopLockin, findUsersLockin, huddleOf } from './lockins.js';
import { addCurrentParticipants } from './huddles.js';
import { postSummary, trackText } from './summary.js';

const help = (cmd) =>
  [
    `*${cmd} start*: run while in a huddle to start tracking it`,
    `*${cmd} track*: see how many lock-ins are running right now`,
    `*${cmd} stop*: end tracking now and post the results`,
    `*${cmd} info*: how the bot works`,
  ].join('\n');

const info = (cmd) =>
  [
    '*Lockin* tracks how long people stay in a huddle.',
    `Join a huddle and run \`${cmd} start\`. The bot records when each person joins and leaves.`,
    `When everyone leaves (or someone runs \`${cmd} stop\`), it posts how long the lock-in lasted and how long each person was in.`,
  ].join('\n');

export function registerCommands(app) {
  app.command(/^\/lockin/, async ({ command, ack, respond, client, logger }) => {
    await ack();
    const sub = command.text.trim().toLowerCase();
    const userId = command.user_id;
    const say = (text, inChannel = false) =>
      respond({ response_type: inChannel ? 'in_channel' : 'ephemeral', text });

    if (!sub) {
      return say(`:warning: \`${command.command}\` needs an option after it:\n${help(command.command)}`);
    }

    if (sub === 'start') {
      const { profile } = await client.users.profile.get({ user: userId });
      const { inHuddle, callId } = huddleOf(profile);
      if (!inHuddle) return say(`Join a huddle first, then run \`${command.command} start\`.`);
      if (!callId) {
        return say("Slack didn't say which huddle you're in, so I can't track it. Try leaving and rejoining.");
      }

      const { lockin, alreadyRunning } = startLockin({
        callId,
        channelId: command.channel_id,
        userId,
      });
      if (alreadyRunning) {
        return say(`This huddle is already being tracked (started by <@${lockin.started_by}>).`);
      }

      await say(`:lock: <@${userId}> started a lock-in. Tracking this huddle now.`, true);
 
      addCurrentParticipants(client, lockin)
        .then((n) => logger.info(`lock-in ${lockin.id}: ${n} people were already in the huddle`))
        .catch((err) => logger.warn(`could not scan current participants: ${err.data?.error ?? err.message}`));
      return;
    }

    if (sub === 'stop') {
      const lockin = findUsersLockin(userId);
      if (!lockin) return say("You're not in a lock-in that's being tracked.");
      stopLockin(lockin.id);
      await postSummary(client, lockin.id, logger);
      return say('Lock-in stopped. Results posted.');
    }

    if (sub === 'track') return say(trackText());

    if (sub === 'info') return say(info(command.command));

    return say(`:warning: \`${sub}\` isn't an option. Use one of these:\n${help(command.command)}`);
  });
}
