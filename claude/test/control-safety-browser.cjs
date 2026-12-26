'use strict';
// What another program needs from the engine before it may drive it: bad values refused, the newest command
// wins, no wrong key, no stale state, no flapping. Generated tone only; headless; no microphone or network.
const assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs');
const { chromium, chromePath } = require('./lib/browser.cjs');
const ROOT = process.env.HARMONY_SOURCE_ROOT || path.resolve(__dirname, '..'), ORIGIN = 'https://harmony-control.test';

const cents = (hz, c) => hz * 2 ** (c / 1200);
const tests = {
    async 'usual key spellings are understood and unknown keys are refused'(open) {
        const p = await open('freq=220&key=D');
        const got = await p.evaluate(() => Object.fromEntries(['Eb', 'E\u266D', 'e flat', 'B-flat', 'Ab', 'Db', 'Gb', 'Cb', 'F\u266F', 'd sharp', 'g']
            .map(k => { const ok = harmonySinger.setKey(k); return [k, ok && harmonySinger.effectiveKey().root]; })));
        assert.deepEqual(got, { Eb: 3, 'E\u266D': 3, 'e flat': 3, 'B-flat': 10, Ab: 8, Db: 1, Gb: 6, Cb: 11, 'F\u266F': 6, 'd sharp': 3, g: 7 });
        const refused = await p.evaluate(() => { harmonySinger.setKey('D'); return ['H', '', 'E flat minor', null, undefined, 3, 'constructor'].map(k => [harmonySinger.setKey(k), harmonySinger.effectiveKey().root]); });
        assert.ok(refused.every(([ok, root]) => ok === false && root === 2), JSON.stringify(refused));
        const shown = await p.evaluate(() => { harmonySinger.setKey('Eb'); harmonySinger.setScale('minor'); return [document.getElementById('keyStatus').textContent, document.getElementById('keyRoot').value]; });
        assert.deepEqual(shown, ['Key: E\u266D minor', 'D#']);
    },
    async 'E flat really sounds in E flat'(open) {
        const p = await open(`freq=${cents(440, -600).toFixed(3)}&key=Eb`);      // sings E flat 4
        await p.waitForTimeout(800);
        const v = await p.evaluate(() => harmonySinger.measureVoices().voices.upper);
        assert.equal(v.targetNote, 'G4');
        assert.ok(Math.abs(v.midi - 67) < 0.3, JSON.stringify(v));
    },
    async 'bad address-bar values are ignored, reported and harmless'(open) {
        const p = await open('freq=220&mode=third&scale=dorian&key=H');
        const got = await p.evaluate(async () => { const h = harmonySinger, a = h.frameCounter; await new Promise(r => setTimeout(r, 600));
            return { frames: h.frameCounter - a, mode: h.currentMode, scale: h.currentScale, key: h.keyRoot, ignored: h.log.filter(e => e.type === 'ignored-setting').map(e => e.name) }; });
        assert.ok(got.frames > 8, JSON.stringify(got));
        assert.deepEqual([got.mode, got.scale, got.key, got.ignored.join()], ['thirds', 'major', 'auto', 'mode,scale,key']);
        assert.deepEqual(await p.evaluate(() => ['toString', 'third', undefined].map(v => [harmonySinger.setMode(v), harmonySinger.setScale(v), harmonySinger.setPosition(v)]).flat()), Array(9).fill(false));
    },
    async 'one failed frame does not stop tracking'(open, errors) {
        const p = await open('freq=220&key=C');
        const got = await p.evaluate(async () => { const h = harmonySinger, real = h.analyseSpectrum; let threw = 0;
            h.analyseSpectrum = function (...a) { if (threw++ < 3) throw new Error('synthetic fault'); return real.apply(this, a); };
            await new Promise(r => setTimeout(r, 900)); const a = h.frameCounter; await new Promise(r => setTimeout(r, 400));
            return { running: h.isRunning, frames: h.frameCounter - a, logged: h.log.filter(e => e.during === 'pitch-tracking').length }; });
        assert.ok(got.running && got.frames > 5 && got.logged >= 1, JSON.stringify(got));
    },
    async 'a permanent tracking fault stops the app and says so'(open) {
        const p = await open('freq=220&key=C');
        await p.evaluate(() => { harmonySinger.pitchAnalyser.getFloatTimeDomainData = () => { throw new Error('synthetic fault'); }; });
        await p.waitForFunction(() => !harmonySinger.isRunning, null, { timeout: 6000 });
        assert.match(await p.evaluate(() => document.getElementById('status').textContent), /stopped because of a problem/);
    },
    async 'a fault in every third frame also stops the app'(open) {
        const p = await open('freq=220&key=C');       // the howl guard runs every third frame: it must not die quietly
        await p.evaluate(() => { harmonySinger.analyseSpectrum = () => { throw new Error('synthetic fault'); }; });
        await p.waitForFunction(() => !harmonySinger.isRunning, null, { timeout: 9000 });
        assert.equal(await p.evaluate(() => harmonySinger.log.filter(e => e.during === 'pitch-tracking').length), 1, 'logged once, not every time');
    },
    async 'a failed retune is tried again'(open) {
        const p = await open('freq=220&key=C');
        const got = await p.evaluate(async () => { const h = harmonySinger, real = h.applyHarmonyForMidi; let threw = 0;
            h.applyHarmonyForMidi = function (...a) { if (threw++ < 2) throw new Error('synthetic fault'); return real.apply(this, a); };
            h.setTestFrequency(293.66); await new Promise(r => setTimeout(r, 900)); return { running: h.isRunning, threw, target: h.measureVoices().voices.upper.targetNote }; });
        assert.ok(got.running && got.threw >= 3, JSON.stringify(got)); assert.equal(got.target, 'F4');
    },
    async 'voices nobody is waiting for may fail without stopping the song'(open) {
        const p = await open('freq=220&key=C');
        const got = await p.evaluate(async () => { const h = harmonySinger, real = window.SignalsmithStretch;
            window.SignalsmithStretch = () => new Promise((_, no) => setTimeout(() => no(new Error('synthetic load failure')), 300));
            h.setMode('choir'); h.setMode('thirds'); window.SignalsmithStretch = real;
            await new Promise(r => setTimeout(r, 900)); return { running: h.isRunning, voices: Object.keys(h.pitchShifters).sort() }; });
        assert.deepEqual(got, { running: true, voices: ['lower', 'upper'] });
    },
    async 'a half step sung a little off still changes the harmony'(open) {
        const p = await open('freq=261.63&key=C');
        const got = await p.evaluate(async f => { harmonySinger.setTestFrequency(f); await new Promise(r => setTimeout(r, 900)); return harmonySinger.stableMidi; }, cents(246.94, 35));
        assert.equal(got, 59, 'C to a B sung 35 cents sharp');
    },
    async 'a half step sung flat with vibrato also arrives, and stays'(open) {
        // Real frames, real pitch detection: the swing crosses back over the half-way point in every cycle.
        for (const [from, to, flat] of [[246.94, 261.63, -40], [246.94, 261.63, -30], [329.63, 349.23, -35]]) {
            const p = await open(`voice=1&key=C&freq=${from}`);
            const got = await p.evaluate(async f => { harmonySinger.setTestFrequency(f); await new Promise(r => setTimeout(r, 900)); const n = harmonySinger.log.length;
                await new Promise(r => setTimeout(r, 2500)); return { note: harmonySinger.stableMidi, later: harmonySinger.log.slice(n).filter(e => e.type === 'note').length }; }, cents(to, flat));
            assert.deepEqual(got, { note: Math.round(69 + 12 * Math.log2(to / 440)), later: 0 }, `${from} to ${to}, ${flat} cents`);
        }
    },
    async 'very wide vibrato, a semitone away, arrives and holds'(open) {
        const p = await open('voice=1&key=C&freq=246.94');
        const got = await p.evaluate(async () => { const h = harmonySinger; h.testExtra.at(-1).gain.value = 80; h.setTestFrequency(261.63); await new Promise(r => setTimeout(r, 1000)); const n = h.log.length;
            await new Promise(r => setTimeout(r, 3000)); return { note: h.stableMidi, later: h.log.slice(n).filter(e => e.type === 'note').length }; });
        assert.deepEqual(got, { note: 60, later: 0 });
    },
    async 'the last of several quick mode changes wins'(open) {
        const p = await open('freq=220&key=C');
        for (const [sequence, voices] of [[['choir', 'thirds'], ['lower', 'upper']], [['choir', 'thirds', 'gospel', 'sixths', 'choir'], ['alto', 'bass', 'soprano', 'tenor']], [['jazz', 'fifths', 'choir', 'octaves'], ['lower', 'upper']]]) {
            await p.evaluate(modes => modes.forEach(m => harmonySinger.setMode(m)), sequence);
            await p.waitForTimeout(1500);
            const got = await p.evaluate(() => ({ mode: harmonySinger.currentMode, voices: Object.keys(harmonySinger.pitchShifters).sort(), gains: Object.keys(harmonySinger.gains).sort(), shifts: harmonySinger.voiceShifts }));
            assert.equal(got.mode, sequence.at(-1)); assert.deepEqual(got.voices, voices); assert.deepEqual(got.gains, voices);
            assert.ok(Object.values(got.shifts).some(x => x !== 0), 'voices must be re-targeted: ' + JSON.stringify(got));
        }
    },
    async 'stopping or restarting during a mode change is clean'(open) {
        const p = await open('freq=220&key=C');
        await p.evaluate(() => { harmonySinger.setMode('choir'); harmonySinger.stop(); });
        await p.waitForTimeout(1200);
        assert.deepEqual(await p.evaluate(() => Object.keys(harmonySinger.pitchShifters)), []);
        await p.evaluate(() => { const go = harmonySinger.start(); harmonySinger.setMode('thirds'); return go; });
        await p.waitForTimeout(1200);
        assert.deepEqual(await p.evaluate(() => [harmonySinger.isRunning, Object.keys(harmonySinger.pitchShifters).sort().join()]), [true, 'lower,upper']);
    },
    async 'a mode change that cannot load stops instead of playing the wrong voices'(open) {
        const p = await open('freq=220&key=C');
        await p.evaluate(() => { window.SignalsmithStretch = async () => { throw new Error('synthetic load failure'); }; harmonySinger.setMode('choir'); });
        await p.waitForFunction(() => !harmonySinger.isRunning, null, { timeout: 5000 });
        assert.match(await p.evaluate(() => document.getElementById('status').textContent), /Could not change the harmony/);
    },
    async 'auto key is forgotten between songs, and by "follow my key", but not by a settings restart'(open) {
        const p = await open('freq=293.66');
        const sing = () => p.evaluate(async () => { const h = harmonySinger; for (const f of [293.66, 329.63, 369.99, 392, 440, 493.88, 554.37, 587.33, 440, 369.99, 293.66]) { h.setTestFrequency(f); await new Promise(r => setTimeout(r, 450)); } return h.detectedKey?.root; });
        assert.equal(await sing(), 2);
        await p.evaluate(() => harmonySinger.setEngine('granular'));
        await p.waitForFunction(() => harmonySinger.isRunning && harmonySinger.engine === 'granular' && !harmonySinger.starting && harmonySinger.pitchTimer);
        assert.equal(await p.evaluate(() => harmonySinger.detectedKey?.root), 2);
        await p.evaluate(() => harmonySinger.setTestLevel(0)); await p.waitForTimeout(200);
        assert.deepEqual(await p.evaluate(() => { harmonySinger.setKey('auto'); return [harmonySinger.detectedKey, harmonySinger.pitchClassHist.reduce((a, b) => a + b, 0)]; }), [null, 0]);
        await p.evaluate(() => harmonySinger.setTestLevel(1));
        assert.equal(await sing(), 2);
        assert.deepEqual(await p.evaluate(async () => { const h = harmonySinger; h.stop(); const after = h.detectedKey; await h.start(); return [after, h.detectedKey]; }), [null, null]);
    },
    async 'a held note with vibrato near the half-way point does not flap'(open) {
        for (const c of [0, 35, 45, 50, -45]) {
            const p = await open(`voice=1&key=C&freq=${cents(220, c).toFixed(3)}`);
            const changes = await p.evaluate(async () => { const n = harmonySinger.log.length; await new Promise(r => setTimeout(r, 4000)); return harmonySinger.log.slice(n).filter(e => e.type === 'note').length; });
            assert.ok(changes <= 1, `${changes} note changes at ${c} cents`);
        }
    },
    async 'a step goes straight to the new note'(open) {
        const p = await open('freq=220&key=C'), delays = [];
        for (const f of [246.94, 220, 329.63, 220, 233.08, 220, 261.63, 293.66, 220, 392]) {
            const got = await p.evaluate(async f => { const h = harmonySinger, want = Math.round(HarmonyTheory.freqToMidi(f)), t = performance.now(); h.setTestFrequency(f); await new Promise(r => setTimeout(r, 700));
                const notes = h.log.filter(e => e.type === 'note' && e.t >= t); return { want, notes: notes.map(e => e.midi), ms: notes[0] && notes[0].t - t }; }, f);
            assert.deepEqual(got.notes, [got.want], JSON.stringify(got)); delays.push(got.ms);
        }
        return { stepDelaysMs: delays };
    }
};

(async () => {
    const only = process.argv.slice(2).join(' '), browser = await chromium.launch({ headless: true, executablePath: chromePath(), args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
    let failed = 0;
    try {
        for (const [name, test] of Object.entries(tests)) {
            if (only && !name.includes(only)) continue;
            const errors = [], contexts = [];
            const open = async query => {
                while (contexts.length) await contexts.pop().close();
                const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context);
                await context.route('**/*', route => { const u = new URL(route.request().url()), file = path.join(ROOT, u.pathname === '/' ? 'index.html' : u.pathname);
                    return u.origin === ORIGIN && fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort(); });
                const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
                await page.goto(`${ORIGIN}/?input=tone&autostart=1&speaker=0&${query}`);
                await page.waitForFunction(() => window.harmonySinger?.isRunning, null, { timeout: 15000 });
                await page.waitForTimeout(1200);
                return page;
            };
            try { const info = await test(open, errors); assert.deepEqual(errors, []); console.log('ok   ' + name + (info ? ' ' + JSON.stringify(info) : '')); }
            catch (error) { failed++; console.log('FAIL ' + name + '\n     ' + error.message + (errors.length ? '\n     page errors: ' + errors.join('; ') : '')); }
            while (contexts.length) await contexts.pop().close();
        }
    } finally { await browser.close(); }
    process.exitCode = failed ? 1 : 0;
})();
