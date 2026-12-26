'use strict';
// Runs every suite in this directory against the working tree: `npm ci && npm test` here.
// Pass name fragments to run a subset: `node run-all.cjs audio-session ui-browser`.
const fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { writeVoiceWav } = require('./lib/browser.cjs');

const ROOT = path.resolve(__dirname, '..'), LIMIT_MS = 10 * 60 * 1000;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const only = process.argv.slice(2);
const suites = fs.readdirSync(__dirname).filter(f => f.endsWith('.cjs') && f !== 'run-all.cjs')
    .filter(f => !only.length || only.some(o => f.includes(o))).sort();

const server = http.createServer((req, res) => {
    let file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (file.endsWith(path.sep)) file += 'index.html';
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
});

function run(suite, env) {
    return new Promise(resolve => {
        const started = Date.now(), child = spawn(process.execPath, [path.join(__dirname, suite)], { env });
        let output = '', timedOut = false;
        child.stdout.on('data', d => { output += d; });
        child.stderr.on('data', d => { output += d; });
        const timer = setTimeout(() => { timedOut = true; child.kill(); }, LIMIT_MS);
        child.on('close', code => {
            clearTimeout(timer);
            resolve({ suite, passed: code === 0, seconds: Math.round((Date.now() - started) / 1000), output: output + (timedOut ? '\n(timed out)' : '') });
        });
    });
}

server.listen(0, '127.0.0.1', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-tests-'));
    const env = { ...process.env, HARMONY_TEST_URL: `http://127.0.0.1:${server.address().port}/`,
        SYNTHETIC_MIC_WAV: writeVoiceWav(path.join(out, 'voice.wav')) };
    const failed = [];
    // One at a time: these suites measure real-time audio, and a loaded machine makes them flaky.
    for (const suite of suites) {
        const r = await run(suite, env);
        console.log(`${r.passed ? 'pass' : 'FAIL'}  ${suite}  ${r.seconds}s`);
        if (!r.passed) { failed.push(suite); console.log(r.output.slice(-3000).replace(/^/gm, '      ')); }
    }
    server.close();
    console.log(`\n${suites.length - failed.length} of ${suites.length} suites passed${failed.length ? '. Failed: ' + failed.join(', ') : '.'}`);
    process.exitCode = failed.length ? 1 : 0;
});
