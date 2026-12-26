/*
 * A voice that sings the harmony instead of a shifted copy of yours: recorded vowels, one every few semitones, held for as
 * long as you hold your note. Any recordings will do; none are in this repository. See ASSISTANT.md, "Singers".
 */
(() => {
    'use strict';
    const ATTACK = 0.07, RELEASE = 0.16;                    // seconds; the two overlap on a step, so it sounds sung, not played
    const LOOP_FROM = 1.5, LOOP_TAIL = 0.6, BLEND = 0.5;    // the steady part of a vowel, repeated without a seam
    const LONG_WAVE = 0.013;                                // seconds: one wave of the lowest note a person sings (E2 is 12 ms)
    const PATIENCE = 10_000;                                // ms for the recordings to arrive; after that the change is refused, not made late
    const REACH = 3;                                        // semitones a recording may be moved before it stops sounding like a person
    const toMidi = name => { const m = /^([A-G])(#|s|b)?(-?\d)$/.exec(name); return m ? { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + ({ '#': 1, s: 1, b: -1 }[m[2]] || 0) + 12 * (Number(m[3]) + 1) : null; };

    /**
     * Blends the end of the steady part into its beginning, so that jumping back cannot be heard. The beginning is first
     * moved by up to one long wave, to where the two agree best, and the blend is levelled for how well they agree:
     * two waves in step add up to more than two that are not.
     */
    function seamless(buffer) {
        const rate = buffer.sampleRate, to = buffer.length - Math.round(LOOP_TAIL * rate), n = Math.round(BLEND * rate), first = Math.round(LOOP_FROM * rate), x = buffer.getChannelData(0);
        if (to - first < 2 * n + LONG_WAVE * rate || first < n) return null;     // too short to repeat: it simply ends
        const agreement = (from, step) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < n; i += step) { const a = x[to - n + i], b = x[from - n + i]; ab += a * b; aa += a * a; bb += b * b; } return aa && bb ? ab / Math.sqrt(aa * bb) : 0; };
        let from = first, best = -Infinity;
        for (let f = first; f < first + LONG_WAVE * rate; f++) { const r = agreement(f, 7); if (r > best) { best = r; from = f; } }
        const r = Math.max(0, agreement(from, 1));
        for (let c = 0; c < buffer.numberOfChannels; c++) {
            const y = buffer.getChannelData(c);
            for (let i = 0; i < n; i++) { const a = i / n * Math.PI / 2, out = Math.cos(a), into = Math.sin(a); y[to - n + i] = (y[to - n + i] * out + y[from - n + i] * into) / Math.sqrt(1 + 2 * r * out * into); }
        }
        return { from: from / rate, to: to / rate };
    }

    class Singer {
        constructor(label, files) { this.label = label; this.files = files; this.loading = null; }
        /** Once per page; a failed download is tried again next time. */
        load(context) {
            this.loading ||= Promise.all(this.files.map(async ({ midi, url }) => {
                const answer = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(PATIENCE) }); if (!answer.ok) throw new Error(`${answer.status} for a recording`);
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
        const found = {}, answer = await fetch(list, { redirect: 'error', signal: AbortSignal.timeout(5000) }); if (!answer.ok) throw new Error(`${answer.status} for the list of singers`);
        for (const [name, { label, notes }] of Object.entries(await answer.json())) {
            const files = Object.entries(notes).map(([note, file]) => ({ midi: toMidi(note), url: new URL(file, list) }));
            if (!/^[a-z][a-z0-9-]{0,30}$/.test(name) || Object.hasOwn(window.HarmonyTheory.CREWS, name) || !files.length || files.some(f => f.midi === null || f.url.origin !== location.origin)) throw new Error(`singer "${name}" is not usable`);
            found[name] = new Singer(String(label || name), files);
        }
        return found;
    }
    window.HarmonySingers = { loadSingers, seamless, toMidi };
})();
