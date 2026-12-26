/*
 * A voice that sings the harmony instead of a shifted copy of yours: recorded vowels, one every few semitones, held for as
 * long as you hold your note. Any recordings will do; none are in this repository. See ASSISTANT.md, "Singers".
 */
(() => {
    'use strict';
    const ATTACK = 0.07, RELEASE = 0.16;                    // seconds; the two overlap on a step, so it sounds sung, not played
    const LOOP_FROM = 1.5, LOOP_TAIL = 0.6, BLEND = 0.5;    // the steady part of a vowel, repeated without a seam
    const PATIENCE = 10_000;                                // ms for the recordings to arrive; after that the change is refused, not made late
    const REACH = 3;                                        // semitones a recording may be moved before it stops sounding like a person
    const toMidi = name => { const m = /^([A-G])(#|s|b)?(-?\d)$/.exec(name); return m ? { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + ({ '#': 1, s: 1, b: -1 }[m[2]] || 0) + 12 * (Number(m[3]) + 1) : null; };

    /** Blends the end of the steady part into its beginning, so that jumping back cannot be heard. */
    function seamless(buffer) {
        const rate = buffer.sampleRate, from = Math.round(LOOP_FROM * rate), to = buffer.length - Math.round(LOOP_TAIL * rate), n = Math.round(BLEND * rate);
        if (to - from < 2 * n || from < n) return null;     // too short to repeat: it simply ends
        for (let c = 0; c < buffer.numberOfChannels; c++) {
            const x = buffer.getChannelData(c);
            for (let i = 0; i < n; i++) { const a = i / n * Math.PI / 2; x[to - n + i] = x[to - n + i] * Math.cos(a) + x[from - n + i] * Math.sin(a); }
        }
        return { from: from / rate, to: to / rate };
    }

    class Singer {
        constructor(label, files) { this.label = label; this.files = files; this.loading = null; }
        /** Once per page; a failed download is tried again next time. */
        load(context) {
            this.loading ||= Promise.all(this.files.map(async ({ midi, url }) => {
                const answer = await fetch(url, { signal: AbortSignal.timeout(PATIENCE) }); if (!answer.ok) throw new Error(`${answer.status} for a recording`);
                const buffer = await context.decodeAudioData(await answer.arrayBuffer());
                return { midi, buffer, loop: seamless(buffer) };
            })).then(list => { this.recordings = list.sort((a, b) => a.midi - b.midi); }).catch(error => { this.loading = null; throw error; });
            return this.loading;
        }
        create(context) { return new Voices(context, this.recordings); }
    }

    /** Plays a Singer. Speaks the part of Tone's instrument interface that the engine uses. */
    class Voices {
        constructor(context, recordings) { this.context = context; this.recordings = recordings; this.out = context.createGain(); this.held = new Map(); }
        connect(target) { window.Tone.connect(this.out, target); return this; }
        /** Moves a note by octaves into the range this person can sing. */
        inRange(midi) {
            const low = this.recordings[0].midi - REACH, high = this.recordings[this.recordings.length - 1].midi + REACH;
            while (midi < low) midi += 12; while (midi > high && midi - 12 >= low) midi -= 12;
            return midi;
        }
        triggerAttack(names, _when, level = 1) {
            const now = this.context.currentTime;
            for (const name of names) {
                if (this.held.has(name)) continue;          // already singing it
                const midi = toMidi(name), r = this.recordings.reduce((a, b) => Math.abs(b.midi - midi) < Math.abs(a.midi - midi) ? b : a);
                const source = this.context.createBufferSource(), gain = this.context.createGain();
                source.buffer = r.buffer; source.playbackRate.value = 2 ** ((midi - r.midi + (Math.random() - 0.5) * 0.08) / 12);    // nobody is perfectly in tune
                if (r.loop) Object.assign(source, { loop: true, loopStart: r.loop.from, loopEnd: r.loop.to });
                gain.gain.setValueAtTime(0, now); gain.gain.linearRampToValueAtTime(level, now + ATTACK);
                source.connect(gain).connect(this.out); source.start(now, 0.1 + Math.random() * 0.4);
                source.onended = () => gain.disconnect();
                this.held.set(name, { source, gain });
            }
        }
        triggerRelease(names) {
            const now = this.context.currentTime;
            for (const name of names) {
                const v = this.held.get(name); if (!v) continue;
                this.held.delete(name);
                v.gain.gain.cancelAndHoldAtTime ? v.gain.gain.cancelAndHoldAtTime(now) : v.gain.gain.cancelScheduledValues(now);
                v.gain.gain.setTargetAtTime(0, now, RELEASE / 3); v.source.stop(now + RELEASE * 2);
            }
        }
        releaseAll() { this.triggerRelease([...this.held.keys()]); }
        dispose() { for (const { source } of this.held.values()) try { source.stop(); } catch { /* already ended */ } this.held.clear(); this.out.disconnect(); }
    }

    /** Reads a list of singers from the same origin: { "name": { "label": "Name", "notes": { "E3": "name/E3.mp3" } } }. */
    async function loadSingers(address) {
        const list = new URL(address, location.href); if (list.origin !== location.origin) throw new Error('singers must come from this origin');
        const found = {}, answer = await fetch(list, { signal: AbortSignal.timeout(5000) }); if (!answer.ok) throw new Error(`${answer.status} for the list of singers`);
        for (const [name, { label, notes }] of Object.entries(await answer.json())) {
            const files = Object.entries(notes).map(([note, file]) => ({ midi: toMidi(note), url: new URL(file, list) }));
            if (!/^[a-z][a-z0-9-]{0,30}$/.test(name) || name === 'you' || !files.length || files.some(f => f.midi === null || f.url.origin !== location.origin)) throw new Error(`singer "${name}" is not usable`);
            found[name] = new Singer(String(label || name), files);
        }
        return found;
    }
    window.HarmonySingers = { loadSingers, seamless, toMidi };
})();
