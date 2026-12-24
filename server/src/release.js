// The newest released desktop app. Raise the version only once the installer is
// published: apps offer it as an update, and /join links to the file.
export const APP_VERSION = '0.3.1';
const RELEASES = 'https://github.com/404raishin/token-arena/releases';
export const DOWNLOAD_URL = `${RELEASES}/download/v${APP_VERSION}/Token-Arena-${APP_VERSION}-setup.exe`;
// The command line for Linux, always the newest on the main branch.
export const INSTALL = 'curl -fsSL https://raw.githubusercontent.com/404raishin/token-arena/main/install.sh | sh -s --';
export const RELEASE_URL = `${RELEASES}/tag/v${APP_VERSION}`;
