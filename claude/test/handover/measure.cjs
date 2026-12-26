'use strict';
// Measures the three things that decide whether an assistant and Harmony can share one Mac:
// how long the microphone takes to change hands, how late the harmony is, and whether leakage feeds back.
//   node handover/measure.cjs            generated voice, no real microphone or speaker
//   ... --handover        only the microphone handover (half a minute)
//   ... --real            this Mac's own microphone, muted: nothing is played
//   ... --real --sound    PLAYS the harmony and a one-second "shh" on this Mac's speakers, to measure the room
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
const { chromium, chromePath, writeVoiceWav } = require('../lib/browser.cjs');
const ROOT = path.resolve(__dirname, '../..'), REAL = process.argv.includes('--real'), SOUND = REAL && process.argv.includes('--sound'), ROUNDS = Number(process.env.ROUNDS || 12);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res);
});
const stats = values => {
    const v = values.filter(Number.isFinite).sort((a, b) => a - b);
    return v.length ? { n: v.length, median: Math.round(v[v.length >> 1]), max: Math.round(v.at(-1)) } : { n: 0 };
};
const column = (rows, key) => stats(rows.map(r => r[key]));

async function handover(browser, base) {
    const page = await (await browser.newContext({ permissions: ['microphone'], serviceWorkers: 'block' })).newPage();
    await page.goto(base + 'test/handover/page.html' + (REAL ? '?real' : '')); await page.evaluate(() => prototypeReady);
    const to = [], back = [];
    for (let i = 0; i < ROUNDS; i++) {
        const a = await page.evaluate(() => toHarmony()); if (a.error) throw new Error(a.error);
        to.push(a); await page.waitForTimeout(700);
        back.push(await page.evaluate(() => toAssistant())); await page.waitForTimeout(500);
    }
    await page.context().close();
    return { firstTime: { running: Math.round(to[0].running), sound: Math.round(to[0].sound) },
        toHarmony: { released: column(to.slice(1), 'released'), running: column(to.slice(1), 'running'), sound: column(to.slice(1), 'sound'), farEndQuiet: column(to, 'quiet') },
        toAssistant: { stopped: column(back, 'stopped'), attached: column(back, 'attached'), heard: column(back, 'heard') },
        harmonyLetGo: back.every(r => r.harmonyMicEnded),
        harmonyMic: to[0].mic, deviceDelayMs: { base: Math.round(1000 * to[0].baseLatency), output: Math.round(1000 * to[0].outputLatency) } };
}

/** Sung pulses in, harmony out, on one sample clock: the delay the engine itself adds. */
async function engineDelay(browser, base) {
    const page = await browser.newPage();
    await page.goto(base + 'index.html?input=tone&voice=1&freq=220&speaker=0&check=0&debug=0&key=A&scale=major&mode=thirds');
    await page.waitForFunction(() => window.harmonySinger?.start);
    const delays = await page.evaluate(async () => {
        const h = harmonySinger; h.dryVolume = 0; await h.start(); h.reverb.wet.value = 0; h.chorus.wet.value = 0;
        const ctx = h.audioContext, code = `registerProcessor('tap2', class extends AudioWorkletProcessor { process(i){ const a=i[0][0], b=i[1][0]; this.port.postMessage([a?a.slice():new Float32Array(128), b?b.slice():new Float32Array(128)]); return true; } })`;
        await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
        const tap = Tone.getContext().createAudioWorkletNode('tap2', { numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
        const ins = [], outs = []; tap.port.onmessage = e => { ins.push(e.data[0]); outs.push(e.data[1]); };
        h.testGain.connect(tap, 0, 0); Tone.connect(h.limiter, tap, 0, 1);
        const level = h.testGain.gain.value, t0 = ctx.currentTime + 1.2, pulses = 10;
        h.testGain.gain.setValueAtTime(level, ctx.currentTime);
        for (let i = 0; i < pulses; i++) { h.testGain.gain.setValueAtTime(0, t0 + i); h.testGain.gain.setValueAtTime(level, t0 + i + 0.5); }
        await new Promise(r => setTimeout(r, (pulses + 2) * 1000));
        const envelope = blocks => blocks.map(b => Math.sqrt(b.reduce((n, v) => n + v * v, 0) / b.length));
        const onsets = env => { // a rise past 30% of the loud level after at least 250 ms of quiet
            const high = [...env].sort((a, b) => a - b)[Math.floor(env.length * 0.9)] * 0.3, quiet = 0.25 * ctx.sampleRate / 128, found = []; let run = 0;
            env.forEach((v, i) => { if (v > high) { if (run > quiet) found.push(i); run = 0; } else run++; }); return found; };
        const a = onsets(envelope(ins)), b = onsets(envelope(outs)), ms = 128000 / ctx.sampleRate;
        h.stop(); return a.map(x => { const y = b.find(v => v >= x && v - x < 0.4 * 1000 / ms); return y === undefined ? null : (y - x) * ms; }).filter(v => v !== null);
    });
    await page.close(); return stats(delays);
}

/** What we play leaks back into the mic at `leakDb`. The singer stops after 3 s; does the sound stop too? */
async function feedback(browser, base, speaker, mode, leakDb) {
    const page = await browser.newPage();
    await page.goto(base + `index.html?input=tone&voice=1&freq=220&speaker=${speaker}&check=0&debug=0&key=A&scale=major&mode=${mode}&room=1&roomDelayMs=40&roomGain=${Math.pow(10, leakDb / 20)}`);
    await page.waitForFunction(() => window.harmonySinger?.start);
    const result = await page.evaluate(async () => {
        const h = harmonySinger, sleep = ms => new Promise(r => setTimeout(r, ms));
        const level = () => { const b = new Float32Array(h.outTap.fftSize); h.outTap.getFloatTimeDomainData(b); return Math.sqrt(b.reduce((n, v) => n + v * v, 0) / b.length); };
        const loudest = async ms => { let top = 0; for (const end = performance.now() + ms; performance.now() < end;) { top = Math.max(top, level()); await sleep(40); } return top; };
        await h.start(); await sleep(1000); const singing = await loudest(2000);
        h.testGain.gain.value = 0; await sleep(4000); const after = await loudest(1500); h.stop(); return { singing, after };
    });
    await page.close();
    return { setup: speaker ? 'speakers' : 'headphones', mode, leakDb, singing: +result.singing.toFixed(4), after4s: +result.after.toExponential(1), keepsSounding: result.after > result.singing * 0.03 };
}

/** Real speakers and microphone: Harmony's own one-second check reports the round trip and how loud we come back. */
async function acoustic(browser, base) {
    const page = await (await browser.newContext({ permissions: ['microphone'], serviceWorkers: 'block' })).newPage();
    await page.goto(base + 'index.html?speaker=1&check=1&debug=0'); await page.waitForFunction(() => window.harmonySinger?.start);
    const r = await page.evaluate(async () => { const h = harmonySinger; await h.start(); const out = { check: h.checkResult, output: h.outputLabel }; h.stop(); return out; });
    await page.context().close(); return r;
}

server.listen(0, '127.0.0.1', async () => {
    const base = `http://127.0.0.1:${server.address().port}/`, args = ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'];
    if (!SOUND) args.push('--mute-audio');
    if (!REAL) args.push('--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + writeVoiceWav(path.join(os.tmpdir(), `harmony-handover-${process.pid}.wav`)));
    const browser = await chromium.launch({ headless: !REAL, executablePath: chromePath(), args });
    try {
        const report = { when: new Date().toISOString(), host: `${os.cpus()[0].model}, macOS ${os.release()}`, load: os.loadavg()[0].toFixed(1), chrome: browser.version(), microphone: REAL ? 'real' : 'generated', muted: !SOUND };
        report.handover = await handover(browser, base);
        if (REAL) { if (SOUND) report.acoustic = await acoustic(browser, base); }
        else if (!process.argv.includes('--handover')) {
            report.engineDelayMs = await engineDelay(browser, base);
            const cases = [];
            for (const mode of ['thirds', 'unison']) for (const speaker of [0, 1]) for (const leak of [-30, -20, -12, -6, -3, 0]) cases.push([speaker, mode, leak]);
            report.feedback = [];   // four at a time: each has its own page and simulated room
            while (cases.length) report.feedback.push(...await Promise.all(cases.splice(0, 4).map(c => feedback(browser, base, ...c))));
        }
        console.log(JSON.stringify(report, null, 1));
    } catch (error) { console.error(error); process.exitCode = 1; } finally { await browser.close(); server.close(); }
});
