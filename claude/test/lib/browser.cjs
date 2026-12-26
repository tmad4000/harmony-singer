'use strict';
// One place that decides which browser the suites drive, so no suite carries a machine-specific path.
const fs = require('node:fs'), path = require('node:path');
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright').chromium;

// On macOS, Chrome's sandboxed audio process may not open the --use-file-for-fake-audio-capture file. It does not
// complain: the microphone is simply silent. Only that process's sandbox is lifted, and only for generated input.
const chromium = {
    launch(options = {}) {
        // No suite may reach a real server: recordings would otherwise be sent to the live upload address.
        // Requests a suite answers itself (context.route) never get this far.
        const args = [...(options.args || []), '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost'];
        if (process.platform === 'darwin' && args.some(a => a.startsWith('--use-file-for-fake-audio-capture'))) args.push('--disable-features=AudioServiceSandbox');
        return playwright.launch({ ...options, args });
    }
};

const CANDIDATES = [process.env.CHROME_BIN, '/opt/google/chrome/chrome', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
// undefined lets Playwright use its own Chromium.
const chromePath = () => CANDIDATES.find(p => p && fs.existsSync(p));

/** The page's anonymous pageview script. The suites block it like any outside request, but it is expected. */
const PAGEVIEW_URL = 'https://analytics.ideaflow.app/ideaflow.js';
const isPageview = request => request.method() === 'GET' && request.url() === PAGEVIEW_URL;

/**
 * Launch a browser in which the person has already turned Recording on. It is off by default, so a suite
 * about recording or upload must say so. A choice made during the test (such as Off) is left alone.
 */
async function launchWithRecording(options) {
    const browser = await chromium.launch(options);
    const optIn = () => { try { if (localStorage.getItem('harmony-debug-v2') === null) localStorage.setItem('harmony-debug-v2', 'on'); } catch (_) {} };
    const newContext = browser.newContext.bind(browser), newPage = browser.newPage.bind(browser);
    browser.newContext = async o => { const context = await newContext(o); await context.addInitScript(optIn); return context; };
    browser.newPage = async o => { const page = await newPage(o); await page.addInitScript(optIn); return page; };
    return browser;
}

/** 16-bit mono WAV of a made-up voice with vibrato, for Chrome's fake microphone. Returns the path. */
function writeVoiceWav(file, { seconds = 20, hz = 220, rate = 48000 } = {}) {
    const frames = rate * seconds, b = Buffer.alloc(44 + frames * 2);
    b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
    b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(frames * 2, 40);
    let phase = 0;
    for (let i = 0; i < frames; i++) {
        phase += 2 * Math.PI * hz * Math.pow(2, Math.sin(i / rate * 2 * Math.PI * 5.4) * 0.012) / rate;
        const v = 0.08 * Math.sin(phase) + 0.03 * Math.sin(phase * 2) + 0.016 * Math.sin(phase * 3) + 0.006 * Math.sin(phase * 5);
        b.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, b, { mode: 0o600 });
    return file;
}

module.exports = { chromium, chromePath, launchWithRecording, isPageview, writeVoiceWav };
