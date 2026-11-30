// Mirrors a typical electron-updater integration. In Vice, `electron-updater` is an inert stub
// (modules are updated through git), so this must load and do nothing harmful.
const { autoUpdater } = require('electron-updater');

function initUpdater(log) {
  autoUpdater.autoDownload = false;
  autoUpdater.on('update-available', () => log('update-available'));
  autoUpdater.on('error', (err) => log(`updater error ${err}`));
  return autoUpdater.checkForUpdatesAndNotify().then(() => 'checked');
}

module.exports = { initUpdater };
