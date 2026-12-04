const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow;

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 950,
        height: 700,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        },
        backgroundColor: '#f5f5f7',
        titleBarStyle: 'default'
    });

    // Loads your main UI file
    mainWindow.loadFile('index.html');
}

app.whenReady().then(() => {
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

// IPC Handler: Install app locally by creating a .desktop shortcut
ipcMain.handle('install-local-app', async (event, appData) => {
    try {
        const appsDir = path.join(app.getPath('home'), '.local', 'share', 'applications');
        if (!fs.existsSync(appsDir)) {
            fs.mkdirSync(appsDir, { recursive: true });
        }

        const desktopFileContent = `[Desktop Entry]
Name=${appData.name}
Exec=electron ${app.getAppPath()}
Type=Application
Terminal=false
Categories=Utility;
`;
        const filePath = path.join(appsDir, `${appData.id}.desktop`);
        fs.writeFileSync(filePath, desktopFileContent);
        return { success: true };
    } catch (err) {
        console.error('Installation error:', err);
        return { success: false, error: err.message };
    }
});

// IPC Handler: Uninstall local app by removing the .desktop shortcut
ipcMain.handle('uninstall-local-app', async (event, appId) => {
    try {
        const filePath = path.join(app.getPath('home'), '.local', 'share', 'applications', `${appId}.desktop`);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
        return { success: true };
    } catch (err) {
        console.error('Uninstallation error:', err);
        return { success: false, error: err.message };
    }
});

// IPC Handler: Open internal preview window if needed
ipcMain.handle('open-internal-window', async (event, url) => {
    const previewWindow = new BrowserWindow({
        width: 800,
        height: 600,
        webPreferences: {
            nodeIntegration: false
        }
    });
    previewWindow.loadURL(url);
});
