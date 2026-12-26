/*
 * Lets a voice assistant that embeds this page drive Harmony. See ASSISTANT.md for the messages.
 * Everything from outside is checked here, and nothing falls back to a default: an unknown value is refused.
 */
(() => {
    'use strict';
    const VERSION = 1, WAIT_MS = 8000, NO_NAME = 'Not exposed by browser';
    const CHOICES = {
        scale: ['major', 'minor'],
        mode: ['thirds', 'fifths', 'sixths', 'octaves', 'choir', 'barbershop', 'gospel', 'close'],
        position: ['above', 'below', 'both'],
        output: ['headphones']                      // speakers need more testing first
    };
    const fail = code => Object.assign(new Error(code), { code });

    class HarmonyControl {
        /** @param engine a HarmonySinger  @param emit called with every unasked-for event */
        constructor(engine, emit = () => {}) {
            this.h = engine; this.emit = emit; this.queue = Promise.resolve(); this.epoch = 0;
            this.stopReason = null; this.active = false; this.lastKey = this.lastSung = null;
            this.request = null;    // { id } while the person has pressed Sing and the assistant has not answered yet
            this.requests = 0; this.starts = new Set(); this.output = '';
            this.cancelled = new Set();     // how to answer every unfinished command as soon as a stop comes
            this.trusted = null;    // an output that is not plainly headphones, but the person says it is
            engine.holdForKey = true;
            engine.setOutputPosition(0);
            engine.onStop = () => this.stopped();
            engine.onOutputChange = label => this.outputChanged(label);
        }

        /** A start has been accepted and has not been answered or stopped yet. */
        get starting() { return this.starts.size > 0; }

        /** Trust belongs to one output. Without names, any change of devices could be a change of output. */
        outputChanged(label) {
            this.output = label;
            if (label !== this.trusted || label === NO_NAME) this.trusted = null;
            if (this.active && this.outputProblem()) this.stop(this.outputProblem());
        }

        outputProblem() {
            if (this.trusted !== null && this.output === this.trusted) return null;
            return { speakers: 'needs_headphones', unknown: 'confirm_headphones', headphones: null }[window.HarmonyTheory.outputKind(this.output)];
        }

        /** Every setting is checked before any is applied, so a refused command changes nothing. */
        check(args = {}) {
            if (args === null || typeof args !== 'object' || Array.isArray(args)) throw fail('bad_arguments');
            const out = {};
            for (const [name, value] of Object.entries(args)) {
                if (value === undefined || value === null) continue;
                if (name === 'key') { out.key = window.HarmonyTheory.normalizeKeyRoot(value); if (!out.key) throw fail('unknown_key'); }
                else if (name === 'resume') { if (typeof value !== 'boolean') throw fail('unknown_resume'); out.resume = value; }
                else if (name === 'request') { if (!Number.isInteger(value)) throw fail('unknown_request'); out.request = value; }
                else if (name === 'singer') { if (!Object.hasOwn(window.HarmonyTheory.CREWS, value) && !Object.hasOwn(this.h.singers, value)) throw fail('unknown_singer'); out.singer = value; }
                else if (!Object.hasOwn(CHOICES, name)) throw fail('unknown_setting');
                else if (!CHOICES[name].includes(value)) throw fail('unknown_' + name);
                else out[name] = value;
            }
            return out;
        }

        singer() { return Object.hasOwn(this.h.singers, this.h.backing) ? this.h.backing : this.h.crew; }

        /** A stop ends the wait at once, so whatever is asked next does not queue behind it. */
        async untilStopped(work) {
            let cancel; const stopped = new Promise((_, reject) => { cancel = () => reject(fail('stopped')); }); this.cancelled.add(cancel);
            try { return await Promise.race([work, stopped]); } finally { this.cancelled.delete(cancel); }
        }

        async apply(s, epoch = this.epoch) {
            const h = this.h;
            if (s.singer && s.singer !== this.singer()) {       // first, because it can fail: then nothing has changed
                const recorded = Object.hasOwn(h.singers, s.singer);
                if (recorded) await this.untilStopped(h.singers[s.singer].load(window.Tone.getContext().rawContext).catch(() => { throw fail('singer_unavailable'); }));
                if (epoch !== this.epoch) throw fail('stopped');
                h.setCrew(recorded ? 'you' : s.singer);         // a recorded singer has a range of their own
                const backing = recorded ? s.singer : 'voice';
                if (backing !== h.backing) await h.setBacking(backing);
            }
            if (s.scale) h.setScale(s.scale);
            if (s.key) h.setKey(s.key);
            if (s.position) h.setPosition(s.position);
            if (s.mode && s.mode !== h.currentMode) { h.setMode(s.mode); if (h.isRunning && await h.voicesReady === false && !h.isRunning) throw fail('could_not_change'); }
        }

        /** Runs one after the other. A stop overtakes everything already waiting. */
        run(cmd, args) {
            if (cmd === 'get_state') return Promise.resolve(this.state());
            if (cmd === 'stop') { this.stop('command'); return Promise.resolve(this.state()); }
            if (cmd !== 'start' && cmd !== 'set') return Promise.reject(fail('unknown_command'));
            let settings; try { settings = this.check(args); } catch (error) { return Promise.reject(error); }
            if (settings.request !== undefined && settings.request !== this.request?.id) return Promise.reject(fail('stopped'));   // too late: Stop was pressed, or we gave up waiting
            const epoch = this.epoch, token = {};
            if (cmd === 'start') { clearTimeout(this.request?.timer); this.request = null; this.starts.add(token); }     // the person has their answer
            const job = this.queue.then(async () => {
                try {
                    if (epoch !== this.epoch) throw fail('stopped');
                    if (cmd === 'start') return await this.start(settings, epoch);
                    if (settings.output) this.trusted = this.output = await this.h.readOutputLabel();
                    await this.apply(settings, epoch); return this.state();
                } finally { this.starts.delete(token); }
            });
            this.queue = job.catch(() => {});
            // A stop answers at once, even while the browser is still showing its microphone question.
            return new Promise((resolve, reject) => {
                const cancel = () => reject(fail('stopped')); this.cancelled.add(cancel);
                job.then(resolve, reject).finally(() => this.cancelled.delete(cancel));
            });
        }

        async start(settings, epoch) {
            const h = this.h;
            await this.apply(settings, epoch);
            if (h.isRunning) return this.state();
            this.stopReason = null;
            // On speakers Harmony hears itself. `output: 'headphones'` is the person saying what the browser cannot know.
            // Names are hidden until the microphone has been allowed once; then the answer is for whatever turns up.
            this.output = await h.readOutputLabel();
            const hidden = this.output === NO_NAME;
            if (settings.output) this.trusted = this.output;
            if (epoch !== this.epoch) throw fail('stopped');
            if (!hidden && this.outputProblem()) throw fail(this.outputProblem());
            // Without a tap the browser may leave this waiting for ever, so ask first and give up quickly.
            const context = window.Tone.getContext().rawContext;
            if (context.state !== 'running') {
                await Promise.race([Promise.resolve(context.resume()).catch(() => {}), new Promise(done => setTimeout(done, 1000))]);
                if (epoch !== this.epoch) throw fail('stopped');
                if (context.state !== 'running') throw fail('needs_tap');
            }
            await h.start();
            if (epoch !== this.epoch) { if (h.isRunning) h.stop(); throw fail('stopped'); }
            if (!h.isRunning) throw fail({ NotAllowedError: 'mic_denied', SecurityError: 'mic_denied', NotFoundError: 'no_microphone', NotReadableError: 'mic_busy' }[h.lastError?.name] || 'failed');
            if (h.audioContext.state !== 'running') { this.stopReason = 'needs_tap'; h.stop(); throw fail('needs_tap'); }
            this.output = await h.readOutputLabel();
            if (epoch !== this.epoch) { if (h.isRunning) h.stop(); throw fail('stopped'); }
            if (settings.output && hidden) this.trusted = this.output;
            const problem = this.outputProblem();
            if (problem) { h.stop(); throw fail(problem); }
            const track = h.mediaStream?.getAudioTracks()[0];
            if (track?.readyState === 'ended') { h.stop(); throw fail('failed'); }      // lost while starting: 'ended' has been and gone
            this.active = true;
            // After a pause for one spoken command the song is the same, so its key need not be found again.
            if (settings.resume && h.keyRoot === 'auto' && this.lastKey) {
                h.pitchClassHist = this.lastKey.heard; h.detectedKey = this.lastKey.key; h.updateGains(); h.updateKeyStatus();   // with the notes behind it, or one long note would change it
            }
            if (settings.resume && this.lastSung) { h.sungNotes = this.lastSung; h.stableMidi = null; }
            this.lastKey = this.lastSung = null;
            track?.addEventListener('ended', () => { if (h.mediaStream?.getAudioTracks()[0] === track) this.stop('interrupted'); });
            return this.state();
        }

        stop(reason = 'user') {
            this.withdraw();
            this.epoch++; this.starts.clear();
            this.stopReason = reason;
            for (const cancel of [...this.cancelled]) cancel();
            if (this.h.isRunning) this.lastSung = this.h.sungNotes;
            if (this.h.isRunning) this.lastKey = this.h.detectedKey && { key: { ...this.h.detectedKey }, heard: this.h.pitchClassHist.slice() };
            if (this.h.isRunning || this.h.starting) this.h.stop();
        }

        /** Only the assistant knows whether the microphone is free, or allowed at all. It answers with `start` or `stop`. */
        ask(args) {
            this.withdraw();
            const id = ++this.requests;
            this.request = { id, timer: setTimeout(() => { this.withdraw(); this.onFail?.('no_answer'); }, WAIT_MS) };
            this.emit({ event: 'start_requested', args: { ...args, request: id } });
        }

        /** The person changed their mind, or nobody answered. An answer that is already on its way is refused. */
        withdraw() {
            if (!this.request) return;
            const { id, timer } = this.request; clearTimeout(timer); this.request = null;
            this.emit({ event: 'start_cancelled', request: id });
        }

        /** The engine stopped, for whatever reason: say so once, however it happened. */
        stopped() {
            if (!this.active) return;
            this.active = false; this.epoch++;
            this.emit({ event: 'stopped', reason: this.stopReason || (this.h.lastError ? 'error' : 'user') });
            this.stopReason = null;
        }

        state() {
            const h = this.h, k = h.effectiveKey(), waiting = h.waitingForKey(), auto = h.keyRoot === 'auto';
            return {
                running: h.isRunning, waitingForKey: waiting, keySource: auto ? 'auto' : 'set',
                key: waiting ? null : window.HarmonyTheory.keyDisplayName(k.root, k.type).replace(/ .*/, ''),
                scale: h.currentScale, mode: h.currentMode, position: h.harmonyPosition, singer: this.singer(),
                output: this.trusted !== null && this.output === this.trusted ? 'headphones' : window.HarmonyTheory.outputKind(this.output)
            };
        }
    }

    /** Commands are taken only from the page that embeds this one, and only from the same origin. */
    function connect(control, { parent = window.parent, origin = location.origin } = {}) {
        const post = message => { if (parent !== window) parent.postMessage({ v: VERSION, ...message }, origin); };
        control.emit = post;
        window.addEventListener('message', async event => {
            const m = event.data;
            if (event.source !== parent || event.origin !== origin || parent === window || !m || m.v !== VERSION || typeof m.cmd !== 'string') return;
            if (m.cmd !== 'get_state') control.onCommand?.(m.cmd);
            try { const state = await control.run(m.cmd, m.args); if (m.cmd === 'start') control.onStarted?.(); post({ re: m.id, ok: true, state }); }
            catch (error) { if (m.cmd === 'start' && !control.h.isRunning && !control.starting) control.onFail?.(error.code || 'failed'); post({ re: m.id, ok: false, error: error.code || 'failed', state: control.state() }); }
        });
        post({ event: 'ready' });
    }

    window.HarmonyControlLayer = { HarmonyControl, connect, CHOICES, VERSION };
})();
