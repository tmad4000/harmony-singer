'use strict';
// The page a voice assistant embeds, driven the way the assistant drives it: by messages from the page around it.
// Generated tone, except where the microphone itself is under test (Chrome's fake one). No network.
const assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs');
const { chromium, chromePath } = require('./lib/browser.cjs');
const ROOT = path.resolve(__dirname, '..'), ORIGIN = 'https://assistant.test', OTHER = 'https://other.test';
const HOST = `<!doctype html><title>host</title><body><script>
  window.got = []; let n = 0; const waiting = new Map();
  addEventListener('message', e => { if (e.data.event === 'start_requested') { window.asked = e.data.args; if (!window.refuse) ask('start', e.data.args); } if (e.data.event === 'ready' && location.search.includes('auto=1')) window.first = ask('start', { key: 'C' }); got.push({ origin: e.origin, ...e.data }); waiting.get(e.data.re)?.(e.data); });
  window.ask = (cmd, args) => new Promise(r => { const id = ++n; waiting.set(id, r); frames[0].postMessage({ v: 1, id, cmd, args }, '*'); });
  const f = document.createElement('iframe'); f.allow = 'microphone; autoplay'; f.width = 380; f.height = 620; f.src = new URLSearchParams(location.search).get('src'); document.body.append(f);
</script>`;
const wait = ms => new Promise(r => setTimeout(r, ms));
const sing = async (frame, notes = [293.66, 329.63, 369.99, 392, 440, 493.88, 554.37, 587.33, 440, 369.99, 293.66]) => {
    for (const f of notes) { await frame.evaluate(f => harmonySinger.setTestFrequency(f), f); await wait(450); } };
const sounding = frame => frame.evaluate(() => Object.entries(harmonySinger.gains).filter(([, g]) => g.gain.value > 0).map(([k]) => k));

// Stand-ins for recorded vowels: 3.4 s of a buzzing tone, one file per note.
const vowel = midi => { const rate = 24000, n = Math.round(rate * 3.4), b = Buffer.alloc(44 + n * 2), f = 440 * 2 ** ((midi - 69) / 12);
    b.write('RIFF'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); [[16, 4], [1, 2], [1, 2], [rate, 4], [rate * 2, 4], [2, 2], [16, 2]].reduce((at, [v, size]) => size === 4 ? b.writeUInt32LE(v, at) : b.writeUInt16LE(v, at), 16);
    b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(6000 * [1, 2, 3, 4].reduce((sum, k) => sum + Math.sin(2 * Math.PI * f * k * i / rate) / k, 0)), 44 + i * 2);
    return b; };
const VOICES = { '/voices/singers.json': JSON.stringify({ alex: { label: 'Alex', notes: { E3: 'E3.wav', A3: 'A3.wav', 'C#4': 'Cs4.wav' } }, gone: { label: 'Gone', notes: { E3: 'missing.wav' } } }),
    '/voices/E3.wav': vowel(52), '/voices/A3.wav': vowel(57), '/voices/Cs4.wav': vowel(61), '/voices/foreign.json': JSON.stringify({ alex: { label: 'Alex', notes: { E3: 'https://other.test/E3.wav' } } }) };
/** Level and strongest pitch of what the singer sings right now. */
const heardFrom = frame => frame.evaluate(() => { const a = harmonySinger.instTap, d = new Float32Array(a.fftSize), rate = a.context.sampleRate; a.getFloatTimeDomainData(d);
    const r = []; for (let L = Math.floor(rate / 500); L < rate / 90; L++) { let sum = 0; for (let i = 0; i < 2048; i++) sum += d[i] * d[i + L]; r[L] = sum; }
    const top = Math.max(...r.filter(Number.isFinite)); let lag = r.findIndex(v => v > top * 0.9); while (r[lag + 1] > r[lag]) lag++;       // the first strong peak, not a multiple of it
    return { rms: Math.hypot(...d) / Math.sqrt(d.length), midi: lag > 0 ? 69 + 12 * Math.log2(rate / lag / 440) : null }; });

const tests = {
    async 'start, change and stop, with an answer each time'({ open }) {
        const { page, frame } = await open('input=tone&freq=220');
        const ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        const started = await ask('start', { key: 'Eb', scale: 'minor', mode: 'thirds', position: 'above' });
        assert.deepEqual([started.ok, started.state], [true, { running: true, waitingForKey: false, keySource: 'set', key: 'E\u266D', scale: 'minor', mode: 'thirds', position: 'above', singer: 'you', output: 'headphones' }]);
        await wait(600); assert.deepEqual(await sounding(frame), ['upper']);
        const set = await ask('set', { mode: 'choir' });
        assert.equal(set.state.mode, 'choir');
        assert.deepEqual(await frame.evaluate(() => Object.keys(harmonySinger.pitchShifters).sort()), ['alto', 'bass', 'soprano', 'tenor'], 'answered only when the voices exist');
        const stopped = await ask('stop');
        assert.deepEqual([stopped.ok, stopped.state.running], [true, false]);
        assert.deepEqual(await page.evaluate(() => got.filter(m => m.event).map(m => [m.event, m.reason])), [['ready', undefined], ['stopped', 'command']]);
        assert.equal((await ask('get_state')).state.running, false);
    },
    async 'an unknown value is refused and changes nothing'({ open }) {
        const { page } = await open('input=tone&freq=220');
        const ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        const before = (await ask('start', { key: 'D' })).state;
        for (const [cmd, args, error] of [['set', { key: 'H', scale: 'minor' }, 'unknown_key'], ['set', { scale: 'minor', mode: 'third' }, 'unknown_mode'], ['set', { scale: 'dorian' }, 'unknown_scale'],
            ['set', { position: 'middle' }, 'unknown_position'], ['set', { output: 'speakers' }, 'unknown_output'], ['set', { volume: 9 }, 'unknown_setting'], ['set', { constructor: 'x' }, 'unknown_setting'],
            ['set', [], 'bad_arguments'], ['set', { mode: ['thirds'] }, 'unknown_mode'], ['record', {}, 'unknown_command']]) {
            const r = await ask(cmd, args);
            assert.deepEqual([r.ok, r.error, r.state], [false, error, before], JSON.stringify([cmd, args]));
        }
    },
    async 'silent until the key is known, then in that key'({ open }) {
        const { page, frame } = await open('input=tone&freq=293.66');
        const s = await page.evaluate(() => ask('start', { mode: 'thirds', position: 'both' }));
        assert.deepEqual([s.state.running, s.state.waitingForKey, s.state.key], [true, true, null]);
        await wait(700); assert.deepEqual(await sounding(frame), []);
        assert.match(await frame.locator('#say').textContent(), /once it knows your key/);
        await sing(frame);
        const known = await page.evaluate(() => ask('get_state'));
        assert.deepEqual([known.state.key, known.state.waitingForKey, known.state.keySource], ['D', false, 'auto']);
        assert.deepEqual((await sounding(frame)).sort(), ['lower', 'upper']);
        // A pause for one spoken command keeps the key; a new song does not.
        await page.evaluate(() => ask('stop'));
        const resumed = await page.evaluate(() => ask('start', { resume: true }));
        assert.deepEqual([resumed.state.key, resumed.state.waitingForKey], ['D', false]);
        await frame.evaluate(() => harmonySinger.setTestFrequency(277.18)); await wait(1500);     // one held note, and not the key's own
        assert.equal((await page.evaluate(() => ask('get_state'))).state.key, 'D', 'the notes sung before the pause still count');
        await page.evaluate(() => ask('stop'));
        const fresh = await page.evaluate(() => ask('start'));
        assert.deepEqual([fresh.state.key, fresh.state.waitingForKey], [null, true]);
        // Asking to follow the key again goes back to silence.
        await page.evaluate(() => ask('set', { key: 'G' })); await wait(200); assert.equal((await sounding(frame)).length, 2);
        await frame.evaluate(() => harmonySinger.setTestLevel(0)); await wait(300);
        await page.evaluate(() => ask('set', { key: 'auto' })); assert.deepEqual(await sounding(frame), []);
    },
    async 'the newest of several quick changes wins, and stop overtakes them'({ open }) {
        const { page, frame } = await open('input=tone&freq=220');
        await page.evaluate(() => ask('start', { key: 'C' }));
        const all = await page.evaluate(() => Promise.all(['choir', 'thirds', 'gospel', 'octaves'].map(mode => ask('set', { mode }))));
        assert.ok(all.every(r => r.ok)); assert.equal(all.at(-1).state.mode, 'octaves');
        assert.deepEqual(await frame.evaluate(() => Object.keys(harmonySinger.pitchShifters).sort()), ['lower', 'upper']);
        const raced = await page.evaluate(() => Promise.all([ask('set', { mode: 'choir' }), ask('set', { mode: 'gospel' }), ask('stop')]));
        assert.equal(raced[2].ok, true); assert.equal(raced[1].error, 'stopped');
        await wait(1000); assert.equal(await frame.evaluate(() => harmonySinger.isRunning), false);
        const cancelled = await page.evaluate(() => Promise.all([ask('start', { key: 'C' }), ask('stop')]));
        assert.deepEqual([cancelled[0].error, cancelled[1].ok], ['stopped', true]);
        await wait(1000); assert.equal(await frame.evaluate(() => harmonySinger.isRunning), false);
    },
    async 'a page from another origin is ignored'({ open }) {
        const { page, frame } = await open('input=tone&freq=220', { host: OTHER });
        await page.evaluate(() => { ask('start', { key: 'C' }); });
        await wait(1500);
        assert.equal(await frame.evaluate(() => harmonySinger.isRunning), false);
        assert.deepEqual(await page.evaluate(() => got), []);
    },
    async 'opened by itself, the page does not take the microphone'({ open }) {
        const { page } = await open('input=tone&freq=220');
        const alone = await page.context().newPage(); await alone.goto(ORIGIN + '/assistant.html?input=tone'); await alone.locator('#sing').click(); await wait(800);
        assert.equal(await alone.evaluate(() => harmonySinger.isRunning), false);
    },
    async 'a message from a window that is not the parent is ignored'({ open }) {
        const { frame } = await open('input=tone&freq=220');
        await frame.evaluate(() => window.postMessage({ v: 1, id: 1, cmd: 'start', args: { key: 'C' } }, '*'));
        await wait(1000); assert.equal(await frame.evaluate(() => harmonySinger.isRunning), false);
    },
    async 'the buttons work alone and tell the assistant'({ open }) {
        const { page, frame } = await open('input=tone&freq=220');
        assert.equal(await frame.locator('#sing').textContent(), 'Sing');
        await page.evaluate(() => { window.refuse = true; });
        await frame.locator('#sing').click(); await wait(400);
        assert.deepEqual(await frame.evaluate(() => [document.getElementById('singLabel').textContent, harmonySinger.isRunning, !!harmonySinger.starting]), ['Stop', false, false], 'asks, and waits');
        await page.evaluate(() => { window.refuse = false; return ask('stop'); }); await wait(100);
        assert.equal(await frame.locator('#singLabel').textContent(), 'Sing');
        await frame.locator('text=Third below').click();
        await frame.locator('#keyPick').selectOption('A'); await frame.locator('#sing').click();
        await frame.waitForFunction(() => document.getElementById('singLabel').textContent === 'Stop' && harmonySinger.isRunning);
        await wait(800);
        assert.deepEqual(await sounding(frame), ['lower']);
        assert.equal(await frame.locator('.chips [aria-pressed=true]').count(), 1);
        assert.equal(await frame.locator('#note').textContent(), 'A3');
        if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'assistant-singing.png') });
        await frame.locator('#sing').click();
        await wait(200);
        assert.deepEqual(await page.evaluate(() => got.filter(m => m.event === 'stopped').map(m => m.reason)), ['user']);
        assert.equal(await page.evaluate(() => got.filter(m => m.event === 'stopped').length), 1);
        if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'assistant-idle.png') });
    },
    async 'the microphone is released before the assistant is told'({ open }) {
        const { page, frame } = await open('');
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        const started = await page.evaluate(() => ask('start', { key: 'C' })); assert.equal(started.ok, true, JSON.stringify(started));
        await frame.evaluate(() => { window.track = harmonySinger.mediaStream.getAudioTracks()[0]; });
        assert.equal((await page.evaluate(() => ask('stop'))).ok, true);
        assert.equal(await frame.evaluate(() => track.readyState), 'ended');
        await page.evaluate(() => ask('start', { key: 'C' }));
        await frame.evaluate(() => harmonySinger.mediaStream.getAudioTracks()[0].dispatchEvent(new Event('ended')));
        await wait(200);
        assert.deepEqual(await page.evaluate(() => got.filter(m => m.event === 'stopped').map(m => m.reason)), ['command', 'interrupted']);
        assert.match(await frame.locator('#say').textContent(), /microphone was taken away/);
    },
    async 'a refused microphone says so, and Sing works afterwards'({ open }) {
        const { page, frame } = await open('');
        await frame.evaluate(() => { window.realMic = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
        const r = await page.evaluate(() => ask('start', { key: 'C' }));
        assert.deepEqual([r.ok, r.error, r.state.running], [false, 'mic_denied', false]);
        await frame.evaluate(() => { navigator.mediaDevices.getUserMedia = realMic; });
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        assert.equal((await page.evaluate(() => ask('start', { key: 'C' }))).ok, true);
    },
    async 'headphones: refuses on speakers, believes the person, stops when they are unplugged'({ open }) {
        const { page, frame } = await open('input=tone&freq=220');
        const plug = label => frame.evaluate(l => { window.outputName = l; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); }, label);
        await plug('MacBook Pro Speakers (Built-in)');
        const refused = await page.evaluate(() => ask('start', { key: 'C' }));
        assert.deepEqual([refused.ok, refused.error, refused.state.running], [false, 'needs_headphones', false]);
        assert.equal((await page.evaluate(() => ask('start', { key: 'C', output: 'headphones' }))).ok, true);
        await page.evaluate(() => ask('stop')); assert.equal((await page.evaluate(() => ask('start'))).ok, true, 'asked once');
        await plug('AirPods Pro'); await wait(200); assert.equal(await frame.evaluate(() => harmonySinger.isRunning), true);
        await plug('LG Speakers'); await wait(200);
        assert.deepEqual(await frame.evaluate(() => [harmonySinger.isRunning, harmonySinger.speakerMode]), [false, false]);
        assert.equal(await page.evaluate(() => got.filter(m => m.event === 'stopped').at(-1).reason), 'needs_headphones');
        await frame.locator('#sing').click(); await frame.waitForFunction(() => harmonySinger.isRunning);
        // The person vouched for that one output. After any other output it has to be asked again.
        await plug('Test Headphones'); await wait(200); await plug('LG Speakers'); await wait(200);
        assert.equal(await frame.evaluate(() => harmonySinger.isRunning), false);
    },
    async 'headphones: asks when the name of the output does not say'({ open }) {
        const { page, frame } = await open('input=tone&freq=220');
        for (const name of ['DELL U2720Q', 'JBL Flip 6', '']) {
            await frame.evaluate(l => { window.outputName = l; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); }, name); await wait(100);
            const r = await page.evaluate(() => ask('start', { key: 'C' }));
            assert.deepEqual([r.error, r.state.running, r.state.output], ['confirm_headphones', false, 'unknown'], name);
        }
        assert.match(await frame.locator('#say').textContent(), /wearing headphones\?/);
        await frame.locator('#sing').click(); await frame.waitForFunction(() => harmonySinger.isRunning);
        assert.equal((await page.evaluate(() => ask('get_state'))).state.output, 'headphones');
    },
    async 'headphones: what the person said is about one output, also while starting'({ open }) {
        const { page, frame } = await open('');
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        await frame.evaluate(() => { const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); navigator.mediaDevices.getUserMedia = async c => { await new Promise(r => setTimeout(r, 800)); return real(c); }; });
        const starting = page.evaluate(() => ask('start', { key: 'C', output: 'headphones' })); await wait(300);
        await frame.evaluate(() => { window.outputName = 'MacBook Pro Speakers'; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); });
        assert.deepEqual([(await starting).error, await frame.evaluate(() => harmonySinger.isRunning)], ['needs_headphones', false], 'they spoke of the headphones that are gone');
        // `set` says it too, while nothing runs.
        assert.equal((await page.evaluate(() => ask('set', { output: 'headphones' }))).state.output, 'headphones'); assert.equal((await page.evaluate(() => ask('start', { key: 'C' }))).ok, true); await page.evaluate(() => ask('stop'));
        const queued = page.evaluate(() => ask('start', { key: 'C', output: 'headphones' }));
        await frame.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
        assert.equal((await queued).ok, true);
        // A browser that hides the names: any change of devices may be a change of output, so ask again.
        await frame.evaluate(() => { window.outputName = ''; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); }); await wait(200);
        assert.equal((await page.evaluate(() => ask('start', { key: 'C', output: 'headphones' }))).ok, true);
        await frame.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange'))); await wait(200);
        assert.deepEqual(await page.evaluate(() => got.at(-1).reason), 'confirm_headphones');
        // The same while it is stopped: what they said does not outlive the change.
        assert.equal((await page.evaluate(() => ask('start', { key: 'C', output: 'headphones' }))).ok, true); await page.evaluate(() => ask('stop'));
        await frame.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange'))); await wait(200);
        const later = await page.evaluate(() => ask('start', { key: 'C' }));
        assert.deepEqual([later.ok, later.error, later.state.running], [false, 'confirm_headphones', false]);
    },
    async 'the address cannot start the microphone'({ open }) {
        const { page, frame } = await open('autostart=1&record=1');
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        const alone = await page.context().newPage(); await alone.goto(ORIGIN + '/assistant.html?autostart=1'); await wait(1500);
        for (const f of [frame, alone]) assert.deepEqual(await f.evaluate(() => [harmonySinger.isRunning, !!harmonySinger.starting]), [false, false]);
    },
    async 'the address cannot add a backing, choose an engine or name another server'({ open, requests }) {
        const { page, frame } = await open('input=tone&freq=220&backing=piano&backingStyle=x&engine=grain&echo=none&room=1&speaker=1&howl=1&record=1&aecUrl=https%3A%2F%2Fother.test%2Fa.js&log=1');
        assert.deepEqual(await frame.evaluate(() => [...harmonySinger.params.keys()].sort()), ['freq', 'input']);
        assert.equal((await page.evaluate(() => ask('start', { key: 'C' }))).ok, true); await wait(1500);
        assert.deepEqual(requests.filter(u => !u.startsWith(ORIGIN) && !/^(data|blob):/.test(u)), []);
    },
    async 'a microphone lost while starting is not a start'({ open }) {
        const { page, frame } = await open('');
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        await frame.evaluate(() => { const real = harmonySinger.start.bind(harmonySinger); harmonySinger.start = async () => { await real(); harmonySinger.start = real; harmonySinger.mediaStream.getAudioTracks()[0].stop(); }; });
        const lost = await page.evaluate(() => ask('start', { key: 'C' }));
        assert.deepEqual([lost.ok, lost.error, lost.state.running], [false, 'failed', false]);
        assert.equal((await page.evaluate(() => ask('start', { key: 'C' }))).ok, true, 'and the next start works');
    },
    async 'an accepted request is settled: no later timeout, and the button tells the truth'({ open }) {
        const { page, frame } = await open('');
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        await frame.evaluate(() => { const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.yes = []; navigator.mediaDevices.getUserMedia = async c => { await new Promise(r => yes.push(r)); return real(c); }; });
        const sing = frame.locator('#sing'), text = () => frame.evaluate(() => [singLabel.textContent, document.getElementById('say').textContent]);
        await sing.click(); await wait(300); await sing.click(); await wait(100); await sing.click(); await wait(8600);
        assert.deepEqual(await text(), ['Stop', 'Starting…']); assert.equal(await page.evaluate(() => got.some(m => m.event === 'start_cancelled')), false);
        // A bad command meanwhile is refused without a word about failing to start.
        assert.equal((await page.evaluate(() => ask('start', { key: 'H' }))).error, 'unknown_key'); await wait(100); assert.deepEqual(await text(), ['Stop', 'Starting…']);
        await frame.evaluate(() => yes.shift()()); await wait(800); await frame.evaluate(() => yes.shift()()); await frame.waitForFunction(() => harmonySinger.isRunning); await wait(200);
        assert.equal((await text())[0], 'Stop'); assert.doesNotMatch((await text())[1], /could not|did not/);
        // Voices that cannot be built end it, and the button goes back.
        await frame.evaluate(() => { harmonySinger.createPitchShifters = async () => { throw new DOMException('test', 'NotAllowedError'); }; });
        assert.equal((await page.evaluate(() => ask('start', { mode: 'choir' }))).error, 'could_not_change'); await wait(200); assert.equal((await text())[0], 'Sing');
    },
    async 'Sing then Stop before the assistant answers: the late answer is refused'({ open }) {
        const { page, frame } = await open('input=tone&freq=220');
        await page.evaluate(() => { window.refuse = true; });
        await frame.locator('#sing').click(); await wait(200); await frame.locator('#sing').click(); await wait(200);
        assert.deepEqual(await page.evaluate(() => got.filter(m => m.event).map(m => m.event)), ['ready', 'start_requested', 'start_cancelled']);
        assert.equal((await page.evaluate(() => ask('start', window.asked))).error, 'stopped');
        await wait(500); assert.deepEqual(await frame.evaluate(() => [harmonySinger.isRunning, singLabel.textContent, document.getElementById('say').textContent]), [false, 'Sing', 'Use headphones.']);
        // Nobody answers: it gives up, says so, and refuses an answer after that.
        await frame.locator('#sing').click(); await wait(8500);
        assert.deepEqual(await frame.evaluate(() => [singLabel.textContent, document.getElementById('say').textContent]), ['Sing', 'The assistant did not answer. Press Sing to try again.']);
        assert.equal((await page.evaluate(() => ask('start', window.asked))).error, 'stopped');
        await page.evaluate(() => { window.refuse = false; }); await frame.locator('#sing').click(); await frame.waitForFunction(() => harmonySinger.isRunning);
    },
    async 'Stop while the browser is still asking for the microphone answers at once and leaves nothing open'({ open }) {
        const { page, frame } = await open('');
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        await frame.evaluate(() => { const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.streams = [];
            navigator.mediaDevices.getUserMedia = async c => { await new Promise(r => { window.sayYes = r; }); const s = await real(c); streams.push(s); return s; }; });
        const starting = page.evaluate(() => ask('start', { key: 'C' })); await wait(500);
        const changing = page.evaluate(() => ask('set', { mode: 'choir' })); await wait(100);
        assert.equal(await frame.locator('#singLabel').textContent(), 'Stop');
        await frame.locator('#sing').click();
        assert.deepEqual([(await starting).error, (await changing).error], ['stopped', 'stopped']); await wait(100);
        assert.equal(await frame.locator('#singLabel').textContent(), 'Sing');
        const again = page.evaluate(() => ask('start', { key: 'D' }));
        await frame.evaluate(() => sayYes()); await wait(1000); await frame.evaluate(() => sayYes());
        assert.equal((await again).ok, true);
        assert.deepEqual(await frame.evaluate(() => streams.map(s => s.getAudioTracks()[0].readyState)), ['ended', 'live']);
    },
    async 'stop during a change of voices answers stopped; a bad start while singing does not say it could not start'({ open }) {
        const { page, frame } = await open('input=tone&freq=220&record=1');
        await page.evaluate(() => ask('start', { key: 'C' }));
        assert.equal(await frame.evaluate(() => harmonySinger.isRecording()), false);
        assert.equal((await page.evaluate(() => ask('start', { key: 'H' }))).error, 'unknown_key');
        await wait(100); assert.equal(await frame.locator('#say').textContent(), 'Singing with you.');
        const change = await page.evaluate(() => { const c = ask('set', { mode: 'choir' }); return new Promise(r => setTimeout(r, 5)).then(() => ask('stop')).then(() => c); });
        assert.equal(change.error, 'stopped');
    },
    async 'one long note is not enough to choose a key'({ open }) {
        const { page, frame } = await open('input=tone&freq=293.66');
        await page.evaluate(() => ask('start')); await wait(4000);
        assert.equal((await page.evaluate(() => ask('get_state'))).state.key, null); assert.deepEqual(await sounding(frame), []);
    },
    async 'without a tap it asks for one, and the tap works'({ openStrict }) {
        const { page, frame } = await openStrict('input=tone&freq=220', { auto: true });   // asked by the page itself: evaluate() would count as a tap
        const r = await page.evaluate(() => first);
        assert.deepEqual([r.ok, r.error], [false, 'needs_tap']);
        await frame.locator('#sing').click();
        await frame.waitForFunction(() => harmonySinger.isRunning, null, { timeout: 8000 });
    },
    async 'a singer sings the harmony, for as long as the note is held, in their own range'({ open }) {
        const { page, frame } = await open('input=tone&freq=220&singers=/voices/singers.json');
        const ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        assert.deepEqual(await frame.locator('#singerPick option').allTextContents(), ['your voice', 'sisters', 'brothers', 'men and women', 'kids', 'Alex', 'Gone']);
        const s = await ask('start', { key: 'C', mode: 'thirds', position: 'above', singer: 'alex' });
        assert.deepEqual([s.ok, s.state.singer], [true, 'alex']);
        await wait(900); assert.deepEqual(await sounding(frame), [], 'no shifted copy of the person');
        let low = 1; for (let i = 0; i < 25; i++) { await wait(200); const h = await heardFrom(frame); low = Math.min(low, h.rms); assert.ok(Math.abs(h.midi - 60) < 0.4, `C4, got ${h.midi}`); }
        assert.ok(low > 0.03, `held past the end of the recording, lowest level ${low}`);
        await frame.evaluate(() => harmonySinger.setTestFrequency(246.94)); await wait(700);
        const next = await heardFrom(frame); assert.ok(Math.abs(next.midi - 62) < 0.4, `D4, got ${next.midi}`);
        await ask('set', { mode: 'octaves', position: 'below' }); await wait(700);                      // B2 is too low for Alex
        const folded = await heardFrom(frame); assert.ok(Math.abs(folded.midi - 59) < 0.4, `B3, got ${folded.midi}`);
        const back = await ask('set', { singer: 'you', mode: 'thirds', position: 'above' }); assert.equal(back.state.singer, 'you'); await wait(600);
        assert.deepEqual(await sounding(frame), ['upper']); assert.ok((await heardFrom(frame)).rms < 0.001, 'Alex is quiet');
        await frame.locator('#singerPick').selectOption('alex'); await wait(900); assert.ok((await heardFrom(frame)).rms > 0.03);
        await ask('stop'); assert.equal((await ask('start', { key: 'C' })).state.singer, 'alex'); await wait(900); assert.ok((await heardFrom(frame)).rms > 0.03, 'and again after a stop');
    },
    async 'a singer that cannot be loaded changes nothing; a list from elsewhere is ignored'({ open }) {
        const { page, frame } = await open('input=tone&freq=220&singers=/voices/singers.json'), ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        const before = (await ask('start', { key: 'D' })).state;
        assert.deepEqual([(await ask('set', { singer: 'bob' })).error, (await ask('set', { singer: 'constructor' })).error], ['unknown_singer', 'unknown_singer']);
        const gone = await ask('set', { singer: 'gone', key: 'E', mode: 'choir' }); assert.deepEqual([gone.error, gone.state], ['singer_unavailable', before]);
        await wait(300); assert.deepEqual(await sounding(frame), ['upper']);
        for (const list of ['https://other.test/voices/singers.json', '/voices/foreign.json', '/voices/none.json']) {
            const other = await open(`input=tone&freq=220&singers=${encodeURIComponent(list)}`);
            assert.equal(await other.frame.locator('#singerPick option').count(), 5, list); assert.equal((await other.page.evaluate(() => ask('start', { singer: 'alex' }))).error, 'unknown_singer');
        }
    },
    async 'slow recordings are refused in time and never take over later; a list that failed is asked for again'({ open }) {
        const { page, frame } = await open('input=tone&freq=220&singers=/voices/late.json'), ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        assert.equal((await ask('start', { key: 'D', singer: 'alex' })).error, 'unknown_singer');
        VOICES['/voices/late.json'] = VOICES['/voices/singers.json'];
        await frame.waitForFunction(() => harmonySinger.singers.alex, null, { timeout: 15000 }); assert.equal(await frame.locator('#singerPick option[value=alex]').count(), 1);
        await ask('start', { key: 'D' });
        await frame.evaluate(() => { const get = fetch; window.slow = 12000; window.fetch = (u, o) => Promise.race([new Promise(r => setTimeout(r, slow)).then(() => get(u)), new Promise((_, no) => o?.signal?.addEventListener('abort', () => no(o.signal.reason)))]); });
        const began = Date.now(), late = await ask('set', { singer: 'alex' }); assert.equal(late.error, 'singer_unavailable'); assert.ok(Date.now() - began < 11500);
        assert.equal((await ask('set', { mode: 'fifths' })).ok, true); await wait(3000); assert.equal((await ask('get_state')).state.singer, 'you');
        await frame.evaluate(() => { slow = 0; }); assert.equal((await ask('set', { singer: 'alex' })).state.singer, 'alex');
    },
    async 'a stopped download holds nothing up; a list or recording that redirects is refused'({ open }) {
        const { page, frame } = await open('input=tone&freq=220&singers=/voices/singers.json'), ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        await frame.evaluate(() => { window.options = []; const get = fetch; window.fetch = (u, o) => { if (!/voices/.test(u)) return get(u, o); options.push(o); return new Promise((_, no) => o.signal.addEventListener('abort', () => no(o.signal.reason))); }; });
        const stuck = page.evaluate(() => ask('start', { key: 'C', singer: 'alex' })); await wait(300);
        assert.equal((await ask('stop')).ok, true); assert.equal((await stuck).error, 'stopped');
        const began = Date.now(), next = await ask('start', { key: 'C' });
        assert.deepEqual([next.ok, next.state.singer], [true, 'you']); assert.ok(Date.now() - began < 3000, `the next song waited ${Date.now() - began} ms`);
        assert.ok(await frame.evaluate(() => options.length > 0 && options.every(o => o.redirect === 'error')));
    },
    async 'changing only the position moves the note a singer is holding'({ open }) {
        const { page, frame } = await open('input=tone&freq=220&singers=/voices/singers.json'), ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        await ask('start', { key: 'C', mode: 'thirds', position: 'above', singer: 'alex' }); await wait(1200);
        assert.ok(Math.abs((await heardFrom(frame)).midi - 60) < 0.4);
        await ask('set', { position: 'below' }); await wait(700);
        const below = await heardFrom(frame); assert.ok(Math.abs(below.midi - 53) < 0.4, `F3, got ${below.midi}`);
    },
    async 'the held note has no seam, whatever its pitch'({ open }) {
        const { frame } = await open('input=tone&freq=220');
        const levels = await frame.evaluate(() => [82, 110, 147, 196, 220, 311, 466, 659].map(f => {
            const rate = 48000, x = Float32Array.from({ length: rate * 5 }, (_, i) => Math.sin(2 * Math.PI * f * i / rate)), { from, to } = HarmonySingers.seamless({ sampleRate: rate, length: x.length, numberOfChannels: 1, getChannelData: () => x });
            const a = Math.round(from * rate), b = Math.round(to * rate), out = [];
            for (let i = b - rate / 2 - 1920; i < b + 1920; i += 960) { let e = 0; for (let k = i; k < i + 1920; k++) e += (k < b ? x[k] : x[a + k - b]) ** 2; out.push(10 * Math.log10(e / 1920 * 2)); }
            return [f, Math.min(...out), Math.max(...out)]; }));
        for (const [f, low, high] of levels) assert.ok(low > -0.6 && high < 0.6, `${f} Hz: ${low.toFixed(1)} to ${high.toFixed(1)} dB`);
    },
    async 'sisters and brothers sound smaller and larger than you, on the same notes'({ open }) {
        const { page, frame } = await open('input=tone&voice=1&freq=110');
        await frame.evaluate(() => { harmonySinger.crewShift = (voice, shift) => shift; });       // octaves have their own test
        await page.evaluate(() => ask('start', { key: 'A', mode: 'thirds', position: 'both' })); await wait(1500);
        // The resonances of a harmony voice: the line joining its overtones, averaged over a second, on a scale of half semitones from 400 to 4000 Hz.
        const listen = () => frame.evaluate(async () => {
            const h = harmonySinger, out = {};
            for (const v of ['upper', 'lower']) {
                const tap = h.voiceAnalysers[v];
                // Average power once, below. The analyser's default smoothing blends magnitudes across
                // frames and biases the low voice's resonance estimate at 44.1 kHz.
                tap.smoothingTimeConstant = 0;
                const bins = new Float32Array(tap.frequencyBinCount), power = new Float64Array(bins.length), hz = h.audioContext.sampleRate / tap.fftSize;
                for (let n = 0; n < 20; n++) { tap.getFloatFrequencyData(bins); bins.forEach((db, i) => { power[i] += 10 ** (db / 10); }); await new Promise(r => setTimeout(r, 50)); }
                const note = h.voiceTargets[v], f0 = 440 * 2 ** ((note - 69) / 12), peaks = [], y = [];
                for (let k = 1; k * f0 < 5000; k++) peaks[k] = 10 * Math.log10(Math.max(...power.slice(Math.round((k - 0.4) * f0 / hz), Math.round((k + 0.4) * f0 / hz) + 1)));
                for (let k = 0; k < 80; k++) { const at = 400 * 2 ** (k / 24) / f0, i = Math.floor(at); y.push(peaks[i] + (peaks[i + 1] - peaks[i]) * (at - i)); }
                const mid = 39.5, mean = y.reduce((p, q) => p + q) / 80, slope = y.reduce((sum, d, i) => sum + (i - mid) * (d - mean), 0) / y.reduce((sum, d, i) => sum + (i - mid) ** 2, 0);
                y.forEach((d, i) => { y[i] = d - mean - slope * (i - mid); });      // a falling line matches itself anywhere, so only the bumps count
                out[v] = { note, outline: y }; }
            return out; });
        /** By how many semitones the outline has moved: the shift at which the two match best. */
        const moved = (from, to) => { let best = null;
            for (let k = -14; k <= 14; k++) { const a = to.slice(Math.max(0, k), 80 + Math.min(0, k)), b = from.slice(Math.max(0, -k), 80 - Math.max(0, k)), n = a.length, ma = a.reduce((x, y) => x + y) / n, mb = b.reduce((x, y) => x + y) / n;
                let ab = 0, aa = 0, bb = 0; a.forEach((x, i) => { ab += (x - ma) * (b[i] - mb); aa += (x - ma) ** 2; bb += (b[i] - mb) ** 2; }); const match = ab / Math.sqrt(aa * bb); if (!best || match > best.match) best = { semitones: k / 2, match }; }
            return best; };
        const heard = {};
        for (const singer of ['you', 'sisters', 'brothers', 'kids', 'mixed']) { const r = await page.evaluate(s => ask('set', { singer: s }), singer); assert.equal(r.state.singer, singer); await wait(1200); heard[singer] = await listen(); }
        const by = {}; for (const s in heard) { by[s] = {}; for (const v of ['upper', 'lower']) { by[s][v] = moved(heard.you[v].outline, heard[s][v].outline).semitones; assert.equal(heard[s][v].note, heard.you[v].note, 'the same note'); } }
        if (process.env.SHOW) console.log(by);
        // Read to half a semitone, and least surely for a small change on a low voice, so sisters are judged by both their voices.
        const both = s => by[s].upper + by[s].lower;
        assert.ok(both('sisters') >= 2 && by.sisters.lower >= 0 && by.sisters.lower > by.brothers.lower && by.sisters.upper >= 1 && by.kids.upper >= 2 && by.kids.lower >= 2 && both('kids') > both('sisters')
            && both('brothers') <= -1 && by.brothers.upper < 0 && by.brothers.lower < 0 && by.mixed.upper >= 1 && by.mixed.lower < 0, JSON.stringify(by));
    },
    async 'each singer of a crew stays where they are comfortable, and above stays above'({ open }) {
        const { page, frame } = await open('input=tone&voice=1&freq=130.81');           // C3, a low voice
        const target = async args => { assert.equal((await page.evaluate(a => ask('set', a), args)).ok, true); await wait(500); return frame.evaluate(() => harmonySinger.voiceTargets); };
        await page.evaluate(() => ask('start', { key: 'C', mode: 'thirds', position: 'above' })); await wait(2000);
        assert.equal((await target({ singer: 'you' })).upper, 52);
        assert.equal((await target({ singer: 'sisters' })).upper, 64, 'a woman would sing the E an octave higher');
        assert.equal((await target({ singer: 'brothers' })).upper, 52);
        assert.equal((await target({ singer: 'sisters', position: 'below' })).lower, 45, 'below stays below');
        assert.equal((await target({ singer: 'you', mode: 'choir' })).soprano, 60);
        assert.deepEqual(await frame.evaluate(() => { const c = HarmonyTheory.crewOctave, women = [55, 76]; return [c(60, 4, women), c(48, 4, women), c(76, 4, women), c(76, 4, women, { above: true }), c(56, 4, women, { last: 12 }), c(48, 12, women)]; }), [0, 12, -12, 0, 12, 0]);
        await target({ mode: 'octaves', position: 'below', singer: 'sisters' }); assert.equal(await frame.evaluate(() => harmonySinger.voiceTargets.lower), 36, 'an octave below, not your own note');
        assert.deepEqual(await frame.evaluate(() => { const bad = []; for (const range of [[55, 76], [41, 62], [60, 81], [48, 67]]) for (let median = 40; median < 77; median++) for (const i of [-12, -7, -4, 4, 7, 12]) for (const last of [-12, 0, 12]) { const total = i + HarmonyTheory.crewOctave(median, i, range, { above: i > 0, below: i < 0, last }); if (Math.sign(total) !== Math.sign(i) || Math.abs(total) > 17) bad.push([range, median, i, last]); } return bad; }), []);
    },
    async 'the octave of a crew is chosen while the first note is held, again for a new position, and afresh for a new song'({ open }) {
        const { page, frame } = await open('input=tone&voice=1&freq=130.81'), ask = (cmd, args) => page.evaluate(([c, a]) => ask(c, a), [cmd, args]);
        const targets = () => frame.evaluate(() => ({ ...harmonySinger.voiceTargets }));
        await ask('start', { key: 'C', mode: 'thirds', position: 'above', singer: 'sisters' });
        await frame.waitForFunction(() => harmonySinger.stableMidi !== null); await wait(1800); assert.equal((await targets()).upper, 64, 'one held C3, never let go');
        await ask('set', { position: 'both' }); await wait(400); assert.deepEqual(await targets(), { upper: 64, lower: 57 }, 'the lower voice may now go above the person');
        await ask('set', { position: 'below' }); await wait(400); assert.equal((await targets()).lower, 45);
        await ask('stop'); assert.equal(await frame.evaluate(() => harmonySinger.sungNotes.length), 0);
        await frame.evaluate(() => harmonySinger.params.set('freq', '392')); await ask('start', { position: 'above' }); await wait(2500); assert.equal((await targets()).upper, 71, 'the next song is high: B4, not B5');
        await ask('stop'); await ask('start', { resume: true }); assert.ok(await frame.evaluate(() => harmonySinger.sungNotes.length >= 30), 'after a pause it is the same song');
    },
    async 'whatever the note, key and arrangement: never your own note, never too far, above stays above, and no part is lost'({ open }) {
        const { frame } = await open('input=tone&freq=220');
        const bad = await frame.evaluate(() => { const h = harmonySinger, bad = []; h.updateInstrumentNotes = () => {};
            for (const crew of ['sisters', 'brothers', 'mixed', 'kids']) for (const mode of ['thirds', 'fifths', 'sixths', 'octaves', 'choir', 'barbershop', 'gospel', 'close']) for (const position of ['above', 'below', 'both']) for (const scale of ['major', 'minor']) for (const key of [0, 5]) for (const median of [45, 52, 60, 67, 74]) {
                h.crew = crew; h.crewOctaves = {}; h.currentMode = mode; h.harmonyPosition = position; h.effectiveKey = () => ({ root: key, type: scale }); h.sungNotes = Array(60).fill(median);
                for (let note = median - 8; note <= median + 8; note++) { h.voiceTargets = {}; h.applyHarmonyForMidi(note);
                    if (new Set(Object.values(h.voiceTargets)).size !== Object.keys(h.voiceTargets).length) bad.push([crew, mode, scale, key, median, note, 'two on one note'].join(' '));
                    for (const [voice, target] of Object.entries(h.voiceTargets)) { const by = target - note;
                        if (Math.abs(by) > 17 || by === 0 || (position === 'above' && voice === 'upper' && by < 0) || (position === 'below' && voice === 'lower' && by > 0)) bad.push([crew, mode, position, scale, key, median, note, voice, by].join(' ')); } } }
            return bad; });
        assert.deepEqual([bad.length, bad.slice(0, 5)], [0, []]);
    },
    async 'a recorded singer after a crew sings in their own octave'({ open }) {
        const { page, frame } = await open('input=tone&voice=1&freq=130.81&singers=/voices/singers.json');
        const notes = async singer => { assert.equal((await page.evaluate(s => ask('set', { singer: s }), singer)).ok, true); await wait(900); return frame.evaluate(() => harmonySinger.instNotes.slice()); };
        await page.evaluate(() => ask('start', { key: 'C', mode: 'thirds', position: 'above' })); await wait(2000); const direct = await notes('alex'); assert.equal(direct.length, 1);
        await notes('kids'); assert.deepEqual(await notes('alex'), direct);
    },
    async 'Stop while a singer is still downloading opens no microphone afterwards'({ open }) {
        const { page, frame } = await open('singers=/voices/singers.json');
        await page.context().grantPermissions(['microphone'], { origin: ORIGIN });
        await frame.evaluate(() => { const get = fetch; window.fetch = async (...a) => { await new Promise(r => setTimeout(r, 500)); return get(...a); }; window.asked = 0; navigator.mediaDevices.getUserMedia = async () => { asked++; throw new DOMException('no', 'NotAllowedError'); }; });
        const r = await page.evaluate(() => { const s = ask('start', { singer: 'alex', key: 'D' }); return new Promise(r => setTimeout(r, 200)).then(() => ask('stop')).then(() => s); });
        assert.equal(r.error, 'stopped'); await wait(1500);
        assert.deepEqual(await frame.evaluate(() => [asked, harmonyControl.state().singer]), [0, 'you']);
    },
    async 'nothing is loaded from, or sent to, anywhere else; nothing is recorded or stored'({ open, requests }) {
        const { page, frame } = await open('input=tone&freq=220');
        await page.evaluate(() => ask('start', { key: 'C', mode: 'choir' })); await wait(1500); await page.evaluate(() => ask('stop'));
        assert.deepEqual(requests.filter(u => !u.startsWith(ORIGIN) && !/^(data|blob):/.test(u)), []);
        assert.deepEqual(await frame.evaluate(async () => [typeof window.harmonyDebug, harmonySinger.isRecording(), localStorage.length, (await indexedDB.databases()).length]), ['undefined', false, 0, 0]);
    }
};

(async () => {
    const only = process.argv.slice(2).join(' '), launch = args => chromium.launch({ headless: true, executablePath: chromePath(), args: ['--mute-audio', '--use-fake-device-for-media-stream', ...args] });
    const relaxed = await launch(['--autoplay-policy=no-user-gesture-required']), strict = await launch(['--autoplay-policy=document-user-activation-required']);
    let failed = 0;
    try {
        for (const [name, test] of Object.entries(tests)) {
            if (only && !name.includes(only)) continue;
            const errors = [], requests = [], contexts = [], frames = [], began = Date.now();
            const opener = browser => async (query, { host = ORIGIN, auto = false } = {}) => {
                const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 400, height: 640 }, colorScheme: process.env.SHOTS_DARK ? 'dark' : 'light' }); contexts.push(context);
                context.on('request', r => requests.push(r.url()));
                await context.route('**/*', route => { const u = new URL(route.request().url()), file = path.join(ROOT, u.pathname);
                    if (u.origin === ORIGIN && VOICES[u.pathname]) return route.fulfill({ contentType: u.pathname.endsWith('.json') ? 'application/json' : 'audio/wav', body: VOICES[u.pathname] });
                    if (u.pathname === '/host') return route.fulfill({ contentType: 'text/html', body: HOST });
                    return u.origin === ORIGIN && fs.existsSync(file) ? route.fulfill({ path: file }) : route.abort(); });
                await context.addInitScript(() => { window.outputName = 'Test Headphones'; if (navigator.mediaDevices) navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audiooutput', deviceId: 'default', label: window.outputName }]; });
                const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
                await page.goto(`${host}/host?${auto ? 'auto=1&' : ''}src=${encodeURIComponent(`${ORIGIN}/assistant.html?${query}`)}`);
                let frame; for (let i = 0; i < 100 && !(frame = page.frames().find(f => f.url().startsWith(ORIGIN + '/assistant.html'))); i++) await wait(50);
                if (auto) await wait(3000);
                await frame.waitForFunction(() => window.harmonyControl, null, { timeout: 10000 });
                frames.push(frame);
                return { page, frame };
            };
            try { await test({ open: opener(relaxed), openStrict: opener(strict), requests });
                for (const f of frames) errors.push(...await f.evaluate(() => harmonySinger.log.filter(e => e.type === 'error' && e.name !== 'NotAllowedError').map(e => e.message))); assert.deepEqual(errors, []); console.log(`ok   ${name} (${Math.round((Date.now() - began) / 1000)} s)`); }
            catch (error) { failed++; console.log('FAIL ' + name + '\n     ' + error.message.slice(0, 900) + (errors.length ? '\n     page errors: ' + errors.join('; ') : '')); }
            while (contexts.length) await contexts.pop().close();
        }
    } finally {      // Chrome can take minutes to shut down after using its fake microphone; leaving ends it
        await Promise.race([Promise.all([relaxed.close(), strict.close()]), wait(3000)]);
    }
    process.exit(failed ? 1 : 0);
})();
