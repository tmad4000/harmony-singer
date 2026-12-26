'use strict';
// The sung note, from made-up pitch readings: every vibrato phase, several speeds, frame rates and tunings.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const source = fs.readFileSync(path.join(process.env.HARMONY_SOURCE_ROOT || path.resolve(__dirname, '..'), 'harmony-app.js'), 'utf8');
const NoteTracker = Function(source.match(/class NoteTracker \{[\s\S]*?\n\}/)[0] + '; return NoteTracker;')();
const PHASES = 16, RATES = [4.5, 5.5, 6.5], FRAMES = [0.033, 0.036, 0.045, 0.055];
const each = fn => { for (const dt of FRAMES) for (const rate of RATES) for (let i = 0; i < PHASES; i++) fn(dt, t => Math.sin(2 * Math.PI * (rate * t + i / PHASES))); };

// Steps of 1, 2 and 4 semitones that land in or out of tune, straight or with vibrato: always arrive, then stay.
for (const [off, vibrato] of [[0, 0], [0, 0.5], [-0.35, 0], [-0.4, 0], [-0.4, 0.3], [-0.35, 0.5], [-0.3, 0.5], [-0.2, 0.7], [0, 0.8], [-0.2, 0.8]]) for (const direction of [1, -1]) for (const step of [1, 2, 4]) each((dt, swing) => {
    const t = new NoteTracker(), to = 60 + step * direction; let note, arrived = null, left = 0;
    for (let x = -1; x < 2; x += dt) {
        note = t.update(x < 0 ? 60 + vibrato / 2 * swing(x) : to + off * direction + vibrato * swing(x));
        if (x >= 0 && arrived === null && note === to) arrived = x;
        if (arrived !== null && note !== to) left++;
    }
    assert.equal(left, 0, `left the note again: ${JSON.stringify({ step, direction, off, vibrato, dt })}`);
    assert.ok(arrived !== null && arrived < 1, `too late: ${JSON.stringify({ step, direction, off, vibrato, dt, arrived })}`);
});

// A held note never changes more than once, however far off pitch it is.
for (const [off, vibrato] of [0, 0.2, 0.35, 0.45, 0.5, -0.45].flatMap(o => [0, 0.3, 0.5].filter(v => v < 0.5 || Math.abs(o) < 0.4).map(v => [o, v]))) each((dt, swing) => {
    const t = new NoteTracker(); let last = null, changes = 0;
    for (let x = 0; x < 4; x += dt) { const n = t.update(57 + off + vibrato * swing(x)); if (last !== null && n !== last) changes++; last = n; }
    assert.ok(changes <= 1, `${changes} changes: ${JSON.stringify({ off, vibrato, dt })}`);
});

// Trills and quick scales: every note of 6 a second is heard; of 4 a second also when the upper one is a little flat.
for (const dt of FRAMES) for (const rate of [4, 5, 6]) for (const [step, flat] of [[1, 0], [2, 0], ...(rate === 4 ? [[1, 0.25]] : [])]) for (let phase = 0; phase < 8; phase++) {
    const t = new NoteTracker(); let current = -1, got = true;
    for (let x = phase * 0.01; x < 4; x += dt) {
        const i = Math.floor(x * rate), want = 60 + (i % 2) * step;
        if (i !== current) { assert.ok(got || current < 2, `missed a note: ${JSON.stringify({ dt, rate, step, flat })}`); current = i; got = false; }
        if (t.update(want - (i % 2) * flat) === want) got = true;
    }
}

// A slide ends on its note, however fast; a short rest does not carry the old note over.
for (const dt of FRAMES) for (const [interval, seconds] of [[2, 0.1], [5, 0.15], [7, 0.2], [7, 0.5]]) {
    const t = new NoteTracker(); let note; for (let x = -0.5; x < seconds + 1; x += dt) note = t.update(60 + interval * Math.min(1, Math.max(0, x / seconds)));
    assert.equal(note, 60 + interval);
}
{ const t = new NoteTracker(); for (let i = 0; i < 20; i++) t.update(60); for (let i = 0; i < 12; i++) t.rest(); let n; for (let i = 0; i < 4; i++) n = t.update(60.55); assert.equal(n, 61); }

// An in-tune straight step is quick, and no note is invented on the way.
for (const step of [-7, -4, -2, -1, 1, 2, 4, 7]) {
    const t = new NoteTracker(), heard = []; for (let i = 0; i < 20; i++) t.update(60);
    for (let i = 0; i < 20; i++) heard.push(t.update(60 + step));
    assert.deepEqual([...new Set(heard)], [60, 60 + step]); assert.ok(heard.indexOf(60 + step) <= 2);
}
// With the unsteadiness of a real voice (12 cents from frame to frame) and 50 ms glides. Fixed seed, so it never flickers.
let seed = 7; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647, wobble = () => 0.12 * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
/** Share of the notes never heard. `before`: vibrato on the first note, for a second. */
function missed(steps, seconds, { flat = 0, before = 0, vibrato = 0, dropped = 0 } = {}) {
    let missing = 0; const RUNS = 60, dt = 0.033;
    for (let run = 0; run < RUNS; run++) {
        const t = new NoteTracker(), shift = random() * dt, phase = random() * 7, heard = new Set(), notes = [60]; for (const s of steps) notes.push(notes[notes.length - 1] + s);
        for (let x = shift - 1; x < steps.length * seconds; x += dt) {
            const i = x < 0 ? 0 : Math.floor(x / seconds) + 1, from = notes[Math.max(0, i - 1)], glide = i ? Math.min(1, (x - (i - 1) * seconds) / 0.05) : 1;
            if (dropped && random() < dropped) { t.rest(); continue; }
            const sung = from + (notes[i] - from) * glide - (i ? flat * Math.sign(steps[i - 1]) : 0) + (i ? vibrato : before) * Math.sin(2 * Math.PI * 5.5 * x + phase) + wobble();
            if (t.update(sung) === notes[i] && i) heard.add(i);
        }
        missing += steps.length - heard.size;
    }
    return missing / RUNS / steps.length;
}
const UP = [1, 1, 1, 1, 1], trill = n => [n, -n, n, -n, n, -n];
for (const [what, share, most] of [
    ['half steps, 4 a second', missed(UP, 0.25), 0.01], ['half steps, 6 a second', missed(UP, 1 / 6), 0.02], ['half steps after wide vibrato', missed(UP, 0.25, { before: 0.9 }), 0.02],
    ['quick half steps after wide vibrato', missed(UP, 0.2, { before: 0.9 }), 0.05], ['half steps sung 20 cents flat', missed(UP, 0.25, { flat: 0.2 }), 0.08], ['flat with vibrato, and a third of the readings missing', missed([1], 1.2, { flat: 0.3, vibrato: 0.3, dropped: 0.3 }), 0.02],
    ['half-step trill, 6 a second', missed(trill(1), 1 / 6), 0.03], ['whole-tone trill, 6 a second', missed(trill(2), 1 / 6), 0.05]
]) { if (process.env.SHOW) console.log(what, (100 * share).toFixed(1) + '%'); assert.ok(share <= most, `${what}: ${(100 * share).toFixed(1)}% missed`); }
// One half step sung 40 cents flat while the pitch reader drops frames, regularly or at random: it arrives, and does not stick.
for (const [every, loss] of [[5, 0], [7, 0], [0, 0.3]]) {
    let late = 0; const RUNS = 200;
    for (let run = 0; run < RUNS; run++) {
        const t = new NoteTracker(); let arrived = false, frame = 0;
        for (let x = -1; x < 1.5; x += 0.033) {
            if ((every && ++frame % every === 0) || random() < loss) { t.rest(); continue; }
            if (t.update((x < 0 ? 60 : 60.6) + wobble()) === 61 && x >= 0) arrived = true;
        }
        if (!arrived) late++;
    }
    if (process.env.SHOW) console.log(`40 cents flat, frames dropped ${every ? 'every ' + every : 'at random'}: ${(100 * late / RUNS).toFixed(1)}% stuck`);
    assert.ok(late / RUNS <= 0.05, `${late} of ${RUNS} stuck: ${JSON.stringify({ every, loss })}`);
}
// Wide vibrato, on average over every phase and speed: changes in 4 seconds. Half-way between two notes there is no right
// answer, and it still moves; following every reading, as Harmony used to, changes 3, 9, 24 and 33 times.
for (const [off, vibrato, most] of [[0, 1, 2], [0.2, 0.8, 1], [0.4, 0.5, 2], [0.5, 0.5, 6]]) {
    let changes = 0, runs = 0;
    each((dt, swing) => { const t = new NoteTracker(); let last = null; runs++;
        for (let x = 0; x < 4.5; x += dt) { const n = t.update(60 + off + vibrato * swing(x) + wobble()); if (x > 0.5 && n !== last) changes++; last = n; } });
    if (process.env.SHOW) console.log(`held ${off * 100} cents off with vibrato of ${vibrato * 100}: ${(changes / runs).toFixed(1)} changes`);
    assert.ok(changes / runs <= most, `${(changes / runs).toFixed(1)} changes: ${JSON.stringify({ off, vibrato })}`);
}

console.log('ok');
