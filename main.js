const { app, BrowserWindow, shell, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const http = require('http');

const launchUrlArg = process.argv.find(arg => arg.startsWith('--launch-url='));
const launchTitleArg = process.argv.find(arg => arg.startsWith('--launch-title='));
const launchIconArg = process.argv.find(arg => arg.startsWith('--launch-icon='));

function createStoreWindow() {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    },
    autoHideMenuBar: true
  });

  win.loadFile('app-ui.html');

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createStandaloneAppWindow(url, title, iconPath) {
  const appWin = new BrowserWindow({
    width: 1100,
    height: 750,
    title: title || 'SwipeStore App',
    icon: iconPath && fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  appWin.loadURL(url);

  appWin.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    shell.openExternal(targetUrl);
    return { action: 'deny' };
  });
}

function saveIconLocally(iconUrl, destPath, appName) {
  return new Promise((resolve) => {
    const writeFallback = () => {
      const letter = (appName || 'A').charAt(0).toUpperCase();
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" rx="28" fill="#007aff"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="white" font-family="sans-serif" font-size="60" font-weight="bold">${letter}</text></svg>`;
      fs.writeFileSync(destPath, svg);
      resolve(destPath);
    };

    if (!iconUrl || iconUrl.startsWith('data:image/svg+xml')) {
      return writeFallback();
    }

    const client = iconUrl.startsWith('https') ? https : http;
    client.get(iconUrl, (res) => {
      if (res.statusCode !== 200) {
        return writeFallback();
      }
      const fileStream = fs.createWriteStream(destPath);
      res.pipe(fileStream);
      fileStream.on('finish', () => {
        fileStream.close();
        resolve(destPath);
      });
      fileStream.on('error', () => writeFallback());
    }).on('error', () => writeFallback());
  });
}

// IPC: Install local app (.desktop shortcut & icon)
ipcMain.handle('install-local-app', async (event, appData) => {
  try {
    const homeDir = os.homedir();
    const appsDir = path.join(homeDir, '.local', 'share', 'applications');
    const iconsDir = path.join(homeDir, '.local', 'share', 'icons', 'swipestore');

    fs.mkdirSync(appsDir, { recursive: true });
    fs.mkdirSync(iconsDir, { recursive: true });

    const safeId = (appData.id || appData.name).toLowerCase().replace(/[^a-z0-9]/g, '-');
    const isSvg = !appData.icon || appData.icon.startsWith('data:image/svg+xml') || appData.icon.endsWith('.svg');
    const iconExt = isSvg ? 'svg' : 'png';
    const iconPath = path.join(iconsDir, `${safeId}.${iconExt}`);

    await saveIconLocally(appData.icon, iconPath, appData.name);

    const electronBin = process.execPath;
    const appDir = __dirname;
    const safeTitle = (appData.name || 'App').replace(/"/g, '\\"');

    const desktopEntry = `[Desktop Entry]
Version=1.0
Type=Application
Name=${appData.name}
Comment=${appData.description || 'Installed via SwipeStore'}
Exec="${electronBin}" "${appDir}" --launch-url="${appData.url}" --launch-title="${safeTitle}" --launch-icon="${iconPath}"
Icon=${iconPath}
StartupWMClass=swipestore-${safeId}
Terminal=false
Categories=Network;Utility;
`;

    const desktopFilePath = path.join(appsDir, `swipestore-${safeId}.desktop`);
    fs.writeFileSync(desktopFilePath, desktopEntry, { mode: 0o755 });

    return { success: true, path: desktopFilePath };
  } catch (err) {
    console.error('Local install failed:', err);
    return { success: false, error: err.message };
  }
});

// IPC: Uninstall local app (.desktop shortcut & icon)
ipcMain.handle('uninstall-local-app', async (event, appData) => {
  try {
    const homeDir = os.homedir();
    const safeId = (appData.id || appData.name).toLowerCase().replace(/[^a-z0-9]/g, '-');
    const desktopFilePath = path.join(homeDir, '.local', 'share', 'applications', `swipestore-${safeId}.desktop`);
    const iconsDir = path.join(homeDir, '.local', 'share', 'icons', 'swipestore');

    if (fs.existsSync(desktopFilePath)) {
      fs.unlinkSync(desktopFilePath);
    }

    ['png', 'svg'].forEach(ext => {
      const iconPath = path.join(iconsDir, `${safeId}.${ext}`);
      if (fs.existsSync(iconPath)) {
        fs.unlinkSync(iconPath);
      }
    });

    return { success: true };
  } catch (err) {
    console.error('Local uninstall failed:', err);
    return { success: false, error: err.message };
  }
});

ipcMain.on('open-internal-window', (event, { url, title, icon }) => {
  createStandaloneAppWindow(url, title, icon);
});

app.whenReady().then(() => {
  if (launchUrlArg) {
    const targetUrl = launchUrlArg.replace('--launch-url=', '');
    const targetTitle = launchTitleArg ? launchTitleArg.replace('--launch-title=', '') : 'App';
    const targetIcon = launchIconArg ? launchIconArg.replace('--launch-icon=', '') : '';
    createStandaloneAppWindow(targetUrl, targetTitle, targetIcon);
  } else {
    createStoreWindow();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      if (launchUrlArg) {
        createStandaloneAppWindow(
          launchUrlArg.replace('--launch-url=', ''),
          launchTitleArg ? launchTitleArg.replace('--launch-title=', '') : 'App',
          launchIconArg ? launchIconArg.replace('--launch-icon=', '') : ''
        );
      } else {
        createStoreWindow();
      }
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
