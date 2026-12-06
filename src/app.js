import bolt from '@slack/bolt';
import { registerHuddleTracking, reconcileActiveLockins, startHuddleWatcher } from './huddles.js';
import { registerCommands } from './commands.js';
import { registerAdminDms } from './admins.js';
import { registerCheckins, startCheckinTimer } from './checkins.js';
import { startWebServer } from './web/server.js';

const { App, LogLevel } = bolt;

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  appToken: process.env.SLACK_APP_TOKEN,
  socketMode: true, 
  logLevel: process.env.LOG_LEVEL === 'debug' ? LogLevel.DEBUG : LogLevel.INFO,
});

registerHuddleTracking(app);
registerCommands(app);
registerAdminDms(app);
registerCheckins(app);

await app.start();
await reconcileActiveLockins(app.client, app.logger);
await startHuddleWatcher(app.client, app.logger);
await startCheckinTimer(app.client, app.logger);
startWebServer(app.client, app.logger);
app.logger.info('lockin bot running');
