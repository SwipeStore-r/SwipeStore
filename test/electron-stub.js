// A minimal stand-in for electron, so the webview permission test can load
// main.js without a display or a real Electron runtime. It records the handlers
// main.js installs and lets the test fire the webview events by hand.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const root = path.resolve(__dirname, '..');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'swipestore-userdata-'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swipestore-home-'));
const handlers = {};
const listeners = {};
const state = { window: null, windows: [] };

class FakeSession {
    constructor() {
        this.requestHandler = null;
        this.checkHandler = null;
    }
    setPermissionRequestHandler(fn) { this.requestHandler = fn; }
    setPermissionCheckHandler(fn) { this.checkHandler = fn; }
}

class FakeWebContents extends EventEmitter {
    constructor() {
        super();
        this.session = new FakeSession();
        this.windowOpenHandler = null;
        this.sent = [];
    }
    setWindowOpenHandler(fn) { this.windowOpenHandler = fn; }
    send(channel, value) { this.sent.push([channel, value]); }
}

module.exports = {
    handlers,
    listeners,
    base,
    home,
    state,
    FakeSession,
    FakeWebContents,
    app: {
        getPath: (name) => (name === 'home' ? home : path.join(base, name)),
        getVersion: () => '1.2.0',
        getAppPath: () => root,
        whenReady: () => Promise.resolve(),
        on: (event, fn) => { listeners[event] = fn; },
        quit: () => {},
        isPackaged: false,
        isDefaultProtocolClient: () => false,
        setAsDefaultProtocolClient: () => true,
        requestSingleInstanceLock: () => true
    },
    BrowserWindow: class {
        constructor(options) {
            this.options = options || {};
            this.webContents = new FakeWebContents();
            this.menuRemoved = false;
            this.menuHidden = false;
            state.window = this;
            state.windows.push(this);
        }
        loadFile(file, options) {
            this.loadedFile = file;
            this.loadedQuery = (options && options.query) || {};
        }
        loadURL(url) { this.loadedUrl = url; }
        removeMenu() { this.menuRemoved = true; }
        setMenuBarVisibility() { this.menuHidden = true; }
        once() {}
        on() {}
        show() {}
        focus() {}
        restore() {}
        isDestroyed() { return false; }
        isMinimized() { return false; }
        static getAllWindows() { return state.window ? [state.window] : []; }
    },
    ipcMain: { handle: (id, fn) => { handlers[id] = fn; } },
    shell: { openExternal: async () => {} },
    dialog: { showMessageBox: async () => ({ response: 1 }) }
};
