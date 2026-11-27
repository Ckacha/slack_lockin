import bolt from '@slack/bolt';
import { registerHuddleTracking, reconcileOpenSessions } from './huddles.js';
import { registerCommands } from './commands.js';

const { App, LogLevel } = bolt;

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  appToken: process.env.SLACK_APP_TOKEN,
  socketMode: true, // no public URL needed
  logLevel: process.env.LOG_LEVEL === 'debug' ? LogLevel.DEBUG : LogLevel.INFO,
});

registerHuddleTracking(app);
registerCommands(app);

await app.start();
await reconcileOpenSessions(app.client, app.logger);
app.logger.info('lockin bot running');
