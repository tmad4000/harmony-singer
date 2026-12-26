'use strict';
// The sung note, from made-up pitch readings: every vibrato phase, several speeds, frame rates and tunings.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const source = fs.readFileSync(path.join(process.env.HARMONY_SOURCE_ROOT || path.resolve(__dirname, '..'), 'harmony-app.js'), 'utf8');
const NoteTracker = Function(source.match(/class NoteTracker \{[\s\S]*?\n\}/)[0] + '; return NoteTracker;')();
const PHASES = 16, RATES = [4.5, 5.5, 6.5], FRAMES = [0.033, 0.036, 0.045, 0.055];
const each = fn => { for (const dt of FRAMES) for (const rate of RATES) for (let i = 0; i < PHASES; i++) fn(dt, t => Math.sin(2 * Math.PI * (rate * t + i / PHASES))); };

// Steps of 1, 2 and 4 semitones that land in or out of tune, straight or with vibrato: always arrive, then stay.
for (const [off, vibrato] of [[0, 0], [0, 0.5], [-0.35, 0], [-0.4, 0], [-0.4, 0.3], [-0.35, 0.5], [-0.3, 0.5], [-0.2, 0.7]]) for (const direction of [1, -1]) for (const step of [1, 2, 4]) each((dt, swing) => {
    const t = new NoteTracker(), to = 60 + step * direction; let note, arrived = null;
    for (let x = -1; x < 2; x += dt) {
        note = t.update(x < 0 ? 60 + vibrato / 2 * swing(x) : to + off * direction + vibrato * swing(x));
        if (x >= 0 && arrived === null && note === to) arrived = x;
        if (arrived !== null) assert.equal(note, to, `left the note again: ${JSON.stringify({ step, direction, off, vibrato, dt })}`);
    }
    assert.ok(arrived !== null && arrived < 0.8, `too late: ${JSON.stringify({ step, direction, off, vibrato, dt, arrived })}`);
});

// A held note never changes more than once, however far off pitch it is.
for (const off of [0, 0.2, 0.35, 0.45, 0.5, -0.45]) for (const vibrato of [0, 0.3, 0.5]) each((dt, swing) => {
    const t = new NoteTracker(); let last = null, changes = 0;
    for (let x = 0; x < 4; x += dt) { const n = t.update(57 + off + vibrato * swing(x)); if (last !== null && n !== last) changes++; last = n; }
    assert.ok(changes <= 1, `${changes} changes: ${JSON.stringify({ off, vibrato, dt })}`);
});

// An in-tune straight step is quick, and no note is invented on the way.
for (const step of [-7, -4, -2, -1, 1, 2, 4, 7]) {
    const t = new NoteTracker(), heard = []; for (let i = 0; i < 20; i++) t.update(60);
    for (let i = 0; i < 20; i++) heard.push(t.update(60 + step));
    assert.deepEqual([...new Set(heard)], [60, 60 + step]); assert.ok(heard.indexOf(60 + step) <= 2);
}
console.log('ok');
