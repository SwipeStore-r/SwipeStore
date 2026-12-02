const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');

const EEA_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IS', 'IE', 'IT', 'LV', 'LI', 'LT', 'LU',
  'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'
]);

function createWindow() {
  const win = new BrowserWindow({
    width: 1200,
    height: 820,
    title: 'SwipeStore',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#050b1a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.setMenuBarVisibility(false);
  win.loadFile('app-ui.html');
}

app.whenReady().then(createWindow);

ipcMain.handle('check-dma-region', async () => {
  return new Promise((resolve) => {
    https.get('https://ipapi.co/json/', { headers: { 'User-Agent': 'SwipeStore/1.0' } }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const geo = JSON.parse(data);
          const countryCode = (geo.country_code || '').toUpperCase();
          resolve({
            eligible: EEA_COUNTRIES.has(countryCode),
            countryCode,
            countryName: geo.country_name || 'Unknown',
            platform: process.platform
          });
        } catch {
          resolve({ eligible: false, countryCode: 'UNKNOWN', platform: process.platform });
        }
      });
    }).on('error', () => {
      resolve({ eligible: false, countryCode: 'OFFLINE', platform: process.platform });
    });
  });
});

function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(downloadFile(res.headers.location, destPath, onProgress));
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`Download failed with HTTP ${res.statusCode}`));
      }

      const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
      let downloadedBytes = 0;
      const fileStream = fs.createWriteStream(destPath);

      res.on('data', (chunk) => {
        downloadedBytes += chunk.length;
        if (totalBytes > 0) {
          onProgress(Math.round((downloadedBytes / totalBytes) * 100));
        }
      });

      res.pipe(fileStream);
      fileStream.on('finish', () => {
        fileStream.close();
        resolve(destPath);
      });
      fileStream.on('error', reject);
    }).on('error', reject);
  });
}

function verifySha256(filePath, expectedHash) {
  if (!expectedHash) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', d => hash.update(d));
    stream.on('end', () => {
      const actual = hash.digest('hex').toLowerCase();
      if (actual === expectedHash.toLowerCase()) {
        resolve(true);
      } else {
        reject(new Error(`SHA-256 mismatch! Expected ${expectedHash}, got ${actual}`));
      }
    });
    stream.on('error', reject);
  });
}

ipcMain.handle('install-app', async (event, appMeta) => {
  const platform = process.platform;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swipestore-'));

  try {
    if (platform === 'linux') {
      if (!appMeta.deb_download_url) throw new Error('No Linux .deb package provided.');
      const debPath = path.join(tempDir, `${appMeta.bundle_id}.deb`);

      event.sender.send('install-status', { id: appMeta.id, stage: 'downloading', progress: 0 });
      await downloadFile(appMeta.deb_download_url, debPath, (progress) => {
        event.sender.send('install-status', { id: appMeta.id, stage: 'downloading', progress });
      });

      event.sender.send('install-status', { id: appMeta.id, stage: 'verifying', progress: 100 });
      await verifySha256(debPath, appMeta.deb_sha256);

      event.sender.send('install-status', { id: appMeta.id, stage: 'installing', progress: 100 });
      await new Promise((resolve, reject) => {
        execFile('pkexec', ['apt-get', 'install', '-y', debPath], (error, stdout, stderr) => {
          if (error) reject(new Error(stderr || error.message));
          else resolve(stdout);
        });
      });

    } else if (platform === 'win32') {
      if (!appMeta.win_download_url) throw new Error('No Windows installer provided.');
      const ext = appMeta.win_installer_type || 'exe';
      const installerPath = path.join(tempDir, `${appMeta.bundle_id}.${ext}`);

      event.sender.send('install-status', { id: appMeta.id, stage: 'downloading', progress: 0 });
      await downloadFile(appMeta.win_download_url, installerPath, (progress) => {
        event.sender.send('install-status', { id: appMeta.id, stage: 'downloading', progress });
      });

      event.sender.send('install-status', { id: appMeta.id, stage: 'verifying', progress: 100 });
      await verifySha256(installerPath, appMeta.win_sha256);

      event.sender.send('install-status', { id: appMeta.id, stage: 'installing', progress: 100 });
      await new Promise((resolve, reject) => {
        if (ext === 'msi') {
          execFile('msiexec.exe', ['/i', installerPath, '/qn', '/norestart'], (err) => {
            if (err) reject(err); else resolve();
          });
        } else {
          const args = (appMeta.win_silent_args || '/S').split(' ').filter(Boolean);
          execFile(installerPath, args, (err) => {
            if (err) reject(err); else resolve();
          });
        }
      });
    } else {
      throw new Error(`Unsupported OS: ${platform}`);
    }

    event.sender.send('install-status', { id: appMeta.id, stage: 'installed', progress: 100 });
    return { success: true };

  } catch (err) {
    event.sender.send('install-status', { id: appMeta.id, stage: 'error', message: err.message });
    return { success: false, error: err.message };
  }
});
