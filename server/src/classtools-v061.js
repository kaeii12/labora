// Labora v0.6.1 adayı — "Sınıf araçları" kayıt noktası. CLASSTOOLS_ENABLED=1 değilse hiçbir şey eklenmez (v0.6.0 gibi davranır).
import { registerRestrict } from './restrict-v061.js';
import { registerPoll } from './poll-v061.js';
import { registerTools } from './tools-v061.js';
import { registerLessons } from './lessons-v070.js';
import { registerHousekeeping } from './housekeeping-v070.js';
import { registerSettings } from './settings-v070.js';

export async function registerClassToolsV061(ctx) {
  if (process.env.CLASSTOOLS_ENABLED !== '1') return;
  const { app, requireAuth } = ctx;
  app.get('/api/classtools/config', { preHandler: requireAuth }, async () => ({ enabled: true, restrict: true, poll: true, pick: true, usb: true, lessons: true, housekeeping: true, settings: true }));
  await registerRestrict(ctx);
  await registerPoll(ctx);
  await registerTools(ctx);
  await registerLessons(ctx);
  await registerHousekeeping(ctx);
  await registerSettings(ctx);
}
