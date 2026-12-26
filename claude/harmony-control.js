/*
 * Lets a voice assistant that embeds this page drive Harmony. See ASSISTANT.md for the messages.
 * Everything from outside is checked here, and nothing falls back to a default: an unknown value is refused.
 */
(() => {
    'use strict';
    const VERSION = 1;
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
            this.stopReason = null; this.active = false; this.lastKey = null;
            this.requested = 0;     // when the person pressed Sing and the assistant was asked for the microphone
            engine.holdForKey = true;
            engine.setOutputPosition(0);
            engine.onStop = () => this.stopped();
            engine.onHeadphonesGone = label => { if (label !== this.trusted) { this.trusted = null; this.stop('needs_headphones'); } };
            this.trusted = null;    // an output that looks like speakers, but the person says it is headphones
        }

        /** Every setting is checked before any is applied, so a refused command changes nothing. */
        check(args = {}) {
            if (args === null || typeof args !== 'object' || Array.isArray(args)) throw fail('bad_arguments');
            const out = {};
            for (const [name, value] of Object.entries(args)) {
                if (value === undefined || value === null) continue;
                if (name === 'key') { out.key = window.HarmonyTheory.normalizeKeyRoot(value); if (!out.key) throw fail('unknown_key'); }
                else if (name === 'resume') { if (typeof value !== 'boolean') throw fail('unknown_resume'); out.resume = value; }
                else if (!Object.hasOwn(CHOICES, name)) throw fail('unknown_setting');
                else if (!CHOICES[name].includes(value)) throw fail('unknown_' + name);
                else out[name] = value;
            }
            return out;
        }

        async apply(s) {
            const h = this.h;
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
            const epoch = this.epoch, job = this.queue.then(async () => {
                if (epoch !== this.epoch) throw fail('stopped');
                if (cmd === 'set') { await this.apply(settings); return this.state(); }
                return this.start(settings, epoch);
            });
            this.queue = job.catch(() => {});
            return job;
        }

        async start(settings, epoch) {
            const h = this.h;
            this.requested = 0;
            await this.apply(settings);
            if (h.isRunning) return this.state();
            this.stopReason = null;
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
            // On speakers Harmony hears itself. `output: 'headphones'` is the person saying the browser has it wrong.
            if (window.HarmonyTheory.soundsLikeSpeakers(h.outputLabel || '') && h.outputLabel !== this.trusted) {
                if (settings.output !== 'headphones') { h.stop(); throw fail('needs_headphones'); }
                this.trusted = h.outputLabel;
            }
            this.active = true;
            // After a pause for one spoken command the song is the same, so its key need not be found again.
            if (settings.resume && h.keyRoot === 'auto' && this.lastKey) { h.detectedKey = { ...this.lastKey }; h.updateGains(); h.updateKeyStatus(); }
            this.lastKey = null;
            const track = h.mediaStream?.getAudioTracks()[0];
            track?.addEventListener('ended', () => { if (h.mediaStream?.getAudioTracks()[0] === track) this.stop('interrupted'); });
            return this.state();
        }

        stop(reason = 'user') {
            this.epoch++; this.requested = 0;
            this.stopReason = reason;
            if (this.h.isRunning) this.lastKey = this.h.detectedKey;
            if (this.h.isRunning || this.h.starting) this.h.stop();
        }

        /** Only the assistant knows whether the microphone is free, or allowed at all. It answers with `start` or `stop`. */
        request(args) { this.requested = performance.now(); this.emit({ event: 'start_requested', args }); }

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
                scale: h.currentScale, mode: h.currentMode, position: h.harmonyPosition, output: h.speakerMode ? 'speakers' : 'headphones'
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
            try { post({ re: m.id, ok: true, state: await control.run(m.cmd, m.args) }); }
            catch (error) { if (m.cmd === 'start') control.onFail?.(error.code || 'failed'); post({ re: m.id, ok: false, error: error.code || 'failed', state: control.state() }); }
        });
        post({ event: 'ready' });
    }

    window.HarmonyControlLayer = { HarmonyControl, connect, CHOICES, VERSION };
})();
