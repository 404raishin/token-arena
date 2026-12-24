// The newest released desktop app. Raise the version only once the installer is
// published: apps offer it as an update, and /join links to the file.
export const APP_VERSION = '0.4.0';
// What is new in it, one short line each. The app shows them above its update button.
export const APP_NOTES = [
  'Press a friend to see their tools and last 30 days.',
  'Press a day in the 30-day chart to see who won it.',
  'New tabs: yesterday, this week and this month.',
  'Costs say when a price is missing.',
  'The tray icon shows your rank and today\'s tokens.',
];
const RELEASES = 'https://github.com/404raishin/token-arena/releases';
export const DOWNLOAD_URL = `${RELEASES}/download/v${APP_VERSION}/Token-Arena-${APP_VERSION}-setup.exe`;
export const RELEASE_URL = `${RELEASES}/tag/v${APP_VERSION}`;
