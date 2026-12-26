'use strict';
// Run with PLAYWRIGHT_MODULE and optionally CHROME_BIN, HARMONY_SOURCE_ROOT.
// Generated signal only. No microphone, physical playback, or live backend.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, chromePath } = require('./lib/browser.cjs');
const root = path.resolve(process.env.HARMONY_SOURCE_ROOT || path.join(__dirname, '..'));
const origin = 'https://speaker.test';

async function measure(browser, rate, speaker) {
    const context = await browser.newContext({ serviceWorkers: 'block',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' });
    try {
        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.protocol === 'blob:') return route.continue();
            const file = path.resolve(root, url.pathname.slice(1) || 'index.html');
            if (url.origin === origin && route.request().method() === 'GET' &&
                file.startsWith(root + path.sep) && fs.existsSync(file)) return route.fulfill({ path: file });
            return route.abort();
        });
        await context.addInitScript(sampleRate => {
            window.AudioContext = class extends AudioContext {
                constructor(options) { super({ ...options, sampleRate, sinkId: { type: 'none' } }); }
            };
            navigator.mediaDevices.getUserMedia = async () => { throw Error('No microphone'); };
            navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audiooutput', deviceId: 'default', label: '' }];
        }, rate);
        const page = await context.newPage();
        await page.goto(origin + '/?input=tone&voice=1&freq=177&level=0.02&key=C&mode=thirds&speaker=' + Number(speaker));
        await page.waitForFunction(() => window.harmonySinger);
        await page.evaluate(on => {
            if (on) harmonySinger.speakerApproved = true;
            const slider = document.querySelector('#harmonyVolume');
            slider.value = slider.max;
            slider.dispatchEvent(new Event('input', { bubbles: true }));
        }, speaker);
        await page.locator('#startBtn').click();
        await page.waitForFunction(() => harmonySinger.isRunning);
        return await page.evaluate(async on => {
            const step = 0.9;
            const h = harmonySinger, ctx = h.audioContext, hz = ctx.sampleRate;
            if (!h.isIOS || h.speakerMode !== on) throw Error('Expected the requested iOS audio route');
            // Both taps share one render clock. Save every block, including the attack.
            const code = `registerProcessor('meter', class extends AudioWorkletProcessor {
                process(inputs) {
                    if (inputs[0][0] && inputs[1][0]) this.port.postMessage([inputs[0][0], inputs[1][0]]);
                    return true;
                }
            });`;
            const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
            try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
            const meter = Tone.getContext().createAudioWorkletNode('meter', {
                numberOfInputs: 2, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit'
            });
            const x = new Float32Array(hz * 12), y = new Float32Array(x.length);
            let cursor = 0;
            meter.port.onmessage = ({ data: [input, output] }) => {
                if (cursor + input.length > x.length) return;
                x.set(input, cursor);
                y.set(output, cursor);
                cursor += input.length;
            };
            h.nearTap.connect(meter, 0, 0);
            Tone.connect(h.limiter, meter, 0, 1);
            const sink = ctx.createGain();
            sink.gain.value = 0;
            meter.connect(sink);
            sink.connect(ctx.destination);
            const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            await wait(5000);
            const peak = values => values.reduce((a, b) => Math.max(a, Math.abs(b)), 0);
            const quiet = peak(x.subarray(cursor - hz, cursor));
            if (!(quiet > 0 && quiet < 0.02)) throw Error('Missing quiet signal');
            h.setTestLevel(0.02 * step / quiet);
            await wait(4000);
            const jump = x.findIndex(v => Math.abs(v) > step * 0.15);
            if (jump < hz || cursor < jump + 3.5 * hz) throw Error('Incomplete audio capture');
            // Clip the pre-destination float signal like a full-scale browser output.
            const rms = (start, count) => {
                let energy = 0;
                for (let i = start; i < start + count; i++) energy += Math.min(1, y[i] ** 2);
                return Math.sqrt(energy / count);
            };
            const at = ms => Math.round(hz * ms / 1000);
            let worst = 0;
            for (let ms = 0; ms <= 500; ms += 5) worst = Math.max(worst, rms(jump + at(ms), at(50)));
            return { hz, worst, first200: rms(jump, at(200)), settled: rms(jump + at(2500), hz),
                before: rms(jump - hz, hz), peak: peak(y.subarray(jump, cursor)),
                input: peak(x.subarray(jump, cursor)) };
        }, speaker);
    } finally { await context.close(); }
}

(async () => {
    const browser = await chromium.launch({ chromiumSandbox: true, executablePath: chromePath(),
        headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required',
            '--host-resolver-rules=MAP * ~NOTFOUND'] });
    try {
        const failures = [];
        for (const rate of [44100, 48000]) for (const speaker of [false, true]) {
            const r = await measure(browser, rate, speaker);
            console.log(JSON.stringify({ rate, speaker, ...r }));
            try {
                assert.equal(r.hz, rate);
                assert.ok(Math.abs(r.input - 0.9) < 0.02 && r.before > 0.0002, 'Insufficient test signal');
                // Allow 6 dB for the attack. The absolute bounds also reject muted or uniformly hot output.
                assert.ok(r.worst <= 0.4 && r.worst <= 2 * r.settled, '50 ms burst');
                assert.ok(r.first200 <= 1.8 * r.settled && r.settled > 0.025, 'Excess gain or missing output');
                assert.ok(r.peak <= 10 ** (-3 / 20), 'Output crossed the sample ceiling');
            } catch (err) { failures.push([rate, speaker, err.message]); }
        }
        assert.deepEqual(failures, []);
    } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
