'use strict';
// Sample overlapping windows after the limiter, including the attack. No live input or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, chromePath } = require('./lib/browser.cjs');
const root = path.resolve(process.env.HARMONY_SOURCE_ROOT || path.join(__dirname, '..'));
const origin = 'https://levels.test';

(async () => {
    const browser = await chromium.launch({ chromiumSandbox: true, headless: true, executablePath: chromePath(), args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream'] });
    try {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.protocol === 'blob:') return route.continue();
            const file = path.resolve(root, url.pathname.slice(1) || 'index.html');
            if (url.origin === origin && route.request().method() === 'GET' && file.startsWith(root + '/') && fs.existsSync(file)) return route.fulfill({ path: file });
            return route.abort();
        });
        const sampleRate = Number(process.env.TEST_SAMPLE_RATE || 48000);
        await context.addInitScript(rate => {
            // Render in real time on a silent sink, independent of the host playback device.
            window.AudioContext = class extends AudioContext {
                constructor(options) { super({ ...options, sampleRate: rate, sinkId: { type: 'none' } }); }
            };
            navigator.mediaDevices.getUserMedia = async () => { throw Error('No microphone in this test'); };
            navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audiooutput', deviceId: 'default', label: '' }];
        }, sampleRate);
        const measurements = [];
        for (const speaker of [1, 0]) {
            const page = await context.newPage();
            await page.goto(origin + '/?input=tone&voice=1&freq=177&level=0.02&key=C&mode=thirds&speaker=' + speaker);
            await page.waitForFunction(() => window.harmonySinger);
            await page.evaluate(on => {
                if (on) harmonySinger.speakerApproved = true;
                const level = document.querySelector('#harmonyVolume');
                level.value = level.max;
                level.dispatchEvent(new Event('input', { bubbles: true }));
            }, speaker);
            await page.locator('#startBtn').click();
            await page.waitForFunction(() => harmonySinger.isRunning);
            const result = await page.evaluate(async () => {
                const h = harmonySinger;
                const meter = tap => {
                    const samples = new Float32Array(tap.fftSize);
                    let peak = 0;
                    return () => {
                        tap.getFloatTimeDomainData(samples);
                        for (const x of samples) peak = Math.max(peak, Math.abs(x));
                        return peak;
                    };
                };
                const input = meter(h.nearTap), output = meter(h.outTap);
                const measure = async ms => {
                    const end = performance.now() + ms;
                    while (performance.now() < end) {
                        input();
                        output();
                        await new Promise(r => setTimeout(r, 12));
                    }
                };
                await measure(5000);
                const quiet = input(), initial = output();
                if (!(quiet > 0)) throw Error('Expected generated input');
                h.setTestLevel(0.02 * 0.9 / quiet);
                await measure(2500);
                return { sampleRate: h.audioContext.sampleRate, running: h.isRunning, speaker: h.speakerMode,
                    quiet, initial, step: input(), peak: output() };
            });
            console.log(result);
            measurements.push(result);
            await page.close();
        }
        for (const [i, m] of measurements.entries()) {
            assert.equal(m.sampleRate, sampleRate);
            assert.equal(m.running, true);
            assert.equal(m.speaker, i === 0);
            assert.ok(m.step > 0.5 && m.initial > 0.0001, 'both input and output must be audible signals');
            assert.ok(m.peak <= 10 ** (-3 / 20), 'output exceeded -3 dBFS: ' + m.peak);
        }
    } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
