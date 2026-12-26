/* The page an assistant shows while Harmony has the microphone: one Sing/Stop button and the choices by name. */
window.addEventListener('DOMContentLoaded', async () => {
    'use strict';
    const $ = id => document.getElementById(id), h = window.harmonySinger, { HarmonyControl, connect } = window.HarmonyControlLayer;
    const query = new URLSearchParams(location.search);
    const wanted = query.get('singers'), offer = () => { for (const [name, { label }] of Object.entries(h.singers)) $('singerPick').add(new Option(label, name)); $('singerRow').hidden = !Object.keys(h.singers).length; };
    const fetchSingers = async (tries = 6) => { try { h.singers = await window.HarmonySingers.loadSingers(wanted); offer(); } catch (error) { console.warn('No singers:', error.message); if (tries > 1) setTimeout(fetchSingers, 10_000, tries - 1); } };
    if (wanted) await fetchSingers();
    const control = new HarmonyControl(h), chips = [...document.querySelectorAll('.chips button')];
    const theme = query.get('theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    const PROBLEMS = {
        mic_denied: 'The microphone is blocked. Allow it for this page, then press Sing.', no_microphone: 'No microphone was found.',
        mic_busy: 'Another app is using the microphone.', needs_tap: 'Press Sing to start.', singer_unavailable: 'That voice could not be loaded.', could_not_change: 'Could not change the harmony. Press Sing to start again.',
        needs_headphones: 'The sound is going to speakers. Connect headphones, or press Sing if you are wearing them.',
        confirm_headphones: 'Are you wearing headphones? If you are, press Sing.', no_answer: 'The assistant did not answer. Press Sing to try again.',
        failed: 'Harmony could not start. Press Sing to try again.', error: 'Harmony stopped because of a problem. Press Sing to start again.', interrupted: 'The microphone was taken away. Press Sing to start again.'
    };
    let problem = '';
    const said = () => problem === PROBLEMS.needs_headphones || problem === PROBLEMS.confirm_headphones ? { output: 'headphones' } : {};

    connect(control);
    control.onFail = code => { if (code !== 'stopped') problem = PROBLEMS[code] || PROBLEMS.failed; render(); };
    control.onCommand = () => { problem = ''; };
    control.onStarted = () => { problem = ''; };
    const busy = () => h.isRunning || control.starting || !!control.request;
    const tell = control.emit;
    control.emit = message => { if (message.event === 'stopped') problem = PROBLEMS[message.reason] || ''; tell(message); render(); };
    const ask = (cmd, args) => {
        problem = ''; render();
        return control.run(cmd, args).catch(error => { if (error.code !== 'stopped') problem = PROBLEMS[error.code] || PROBLEMS.failed; }).finally(render);
    };
    $('sing').onclick = () => { if (busy()) { control.stop('user'); render(); } else { control.ask(said()); problem = ''; render(); } };
    $('keyPick').onchange = e => ask('set', { key: e.target.value });
    $('scalePick').onchange = e => ask('set', { scale: e.target.value });
    $('singerPick').onchange = e => ask('set', { singer: e.target.value });
    chips.forEach(c => { c.onclick = () => ask('set', { mode: c.dataset.mode, ...(c.dataset.position ? { position: c.dataset.position } : {}) }); });

    function render() {
        const s = control.state(), on = busy();
        document.body.classList.toggle('singing', on);
        $('singLabel').textContent = on ? 'Stop' : 'Sing';
        $('keyPick').value = h.keyRoot; $('scalePick').value = s.scale; $('singerPick').value = s.singer;
        $('keyPick').options[0].textContent = h.keyRoot === 'auto' && s.key && s.running ? `Auto · ${s.key}` : 'Auto';
        chips.forEach(c => c.setAttribute('aria-pressed', String(c.dataset.mode === s.mode && (!c.dataset.position || c.dataset.position === s.position))));
        const say = problem || (s.running ? (s.waitingForKey ? 'Sing a little. The harmony joins once it knows your key.' : 'Singing with you.') : on ? 'Starting…' : 'Use headphones.');
        if ($('say').textContent !== say) $('say').textContent = say;
        $('say').classList.toggle('problem', !!problem);
    }

    // The picture: your pitch as a line that bends, the harmony as steps.
    const canvas = $('stage'), g = canvas.getContext('2d'), SECONDS = 6, trail = [];
    function draw() {
        const now = performance.now() / 1000, note = $('currentNote');
        const heard = h.isRunning && note.classList.contains('singing') && h.voicePresent && h.smoothedPitch ? HarmonyTheory.freqToMidi(h.smoothedPitch) : null;
        const playing = heard !== null && !h.waitingForKey() ? h.instrumentKind() ? h.instNotes.slice() : h.voiceNames().filter(v => h.gains[v]?.gain.value > 0).map(v => h.voiceTargets[v]) : [];
        trail.push({ t: now, heard, playing });
        while (trail.length && now - trail[0].t > SECONDS) trail.shift();
        $('hello').hidden = h.isRunning; $('note').hidden = !h.isRunning; $('note').textContent = heard === null ? '–' : note.textContent;
        const w = canvas.clientWidth, H = canvas.clientHeight, dpr = devicePixelRatio || 1;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(H * dpr); }
        g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, H);
        const style = getComputedStyle(document.documentElement), values = trail.flatMap(p => p.heard === null ? [] : [p.heard, ...p.playing]);
        const mid = values.length ? (Math.min(...values) + Math.max(...values)) / 2 : 60, span = Math.max(14, values.length ? Math.max(...values) - Math.min(...values) + 4 : 14);
        const x = t => w - (now - t) / SECONDS * w, y = m => H / 2 - (m - mid) / span * H;
        g.strokeStyle = style.getPropertyValue('--line'); g.lineWidth = 1;
        for (let m = Math.ceil(mid - span / 2); m < mid + span / 2; m++) if (m % 12 === 0 || m % 12 === 7) { g.beginPath(); g.moveTo(0, y(m)); g.lineTo(w, y(m)); g.stroke(); }
        const line = (pick, colour, width) => { g.strokeStyle = colour; g.lineWidth = width; g.beginPath(); let last = null;
            for (const p of trail) { const v = pick(p); if (v === null || v === undefined) { last = null; continue; } if (last === null || Math.abs(v - last) > 7) g.moveTo(x(p.t), y(v)); else g.lineTo(x(p.t), y(v)); last = v; } g.stroke(); };
        for (let i = 0; i < 4; i++) line(p => p.playing[i], style.getPropertyValue('--accent'), 3);
        line(p => p.heard, style.getPropertyValue('--ink'), 2);
    }
    setInterval(() => { render(); if (!document.hidden) draw(); }, 50);
    window.harmonyControl = control;
    render();
});
