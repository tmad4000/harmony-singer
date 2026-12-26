# Harmony inside a voice assistant

`assistant.html` is a small Harmony page for a voice assistant to embed. It has one Sing/Stop button, a key picker and
the harmony choices by name. It does not record, upload, send analytics or update itself.

Serve this directory from the **same origin** as the assistant and embed the page:

```html
<iframe src="/harmony/assistant.html?theme=dark" allow="microphone; autoplay" title="Harmony"></iframe>
```

A page can only be driven by the page that embeds it, from the same origin. Everything else is ignored.

Its address can choose the theme and, for tests, a made-up tone instead of the microphone. Everything else in it is ignored:
this page starts only when it is told to, and plays only the harmony.

## Messages

| Direction | Message |
|---|---|
| to Harmony | `{ v: 1, id, cmd: 'start' \| 'set' \| 'stop' \| 'get_state', args }` |
| answer | `{ v: 1, re: id, ok: true, state }` or `{ v: 1, re: id, ok: false, error, state }` |
| unasked | `{ v: 1, event: 'ready' }` once, `{ v: 1, event: 'start_requested', args }`, `{ v: 1, event: 'start_cancelled', request }` and `{ v: 1, event: 'stopped', reason }` |

`args` for `start` and `set`, all optional:

| Name | Values |
|---|---|
| `key` | `auto`, or a key such as `Eb`, `F#`, `e flat` |
| `scale` | `major`, `minor` |
| `mode` | `thirds`, `fifths`, `sixths`, `octaves`, `choir`, `barbershop`, `gospel`, `close` |
| `position` | `above`, `below`, `both` |
| `singer` | `you` (your own voice, shifted), `sisters`, `brothers`, `mixed`, `kids`, or a recorded singer's name, see below |
| `output` | `headphones` only. Say it when the person has said they wear headphones: it answers `needs_headphones` and `confirm_headphones`, for the output in use at that moment |
| `request` | the number from `start_requested`, on the `start` that answers it |
| `resume` | `true` on `start` only: go on with the key found before the last stop, for a pause of one command |

- An unknown value is refused (`unknown_key`, `unknown_mode`, `unknown_singer`, …) and **nothing** in that message is applied.
- `start` answers once Harmony is running. `set` answers once the new voices are ready. They run one after the other.
- `stop` is immediate and cancels what is waiting; a cancelled command answers `stopped`.
- `start` can fail with `mic_denied`, `no_microphone`, `mic_busy`, `needs_tap`, `needs_headphones` (the output is
  speakers), `confirm_headphones` (the browser's name for it does not say: ask the person) or `failed`. `set` can fail
  with `could_not_change`, and Harmony has then stopped.
- `stopped` reasons: `user`, `command`, `interrupted` (the microphone went away),
  `needs_headphones` or `confirm_headphones` (the output changed), `error`.
- `state`: `{ running, waitingForKey, keySource, key, scale, mode, position, singer, output }`. `key` is `null` until it is known.
  `output` is `headphones`, `speakers` or `unknown`.
- With `scale: major` a song in A minor is reported as C. Those keys have the same notes, so the harmony is the same.

The Sing button does not open the microphone. It sends `start_requested`, because only the assistant knows whether the
microphone is free, or allowed at all. Answer with `start` and the same `args`, or with `stop` to refuse. If the
person presses Stop first, or nobody answers for 8 seconds, it sends `start_cancelled` and refuses a late answer that
carries that `request` with `stopped`. Stop always works at once.

With `key: auto` Harmony is silent until it has heard enough to know the key. It does not guess
from one long note: it waits for three different notes, or about ten seconds of singing. The person hears their own
voice from the start.

The assistant must release its own microphone (stop the track, not just disable it) before `start`, and may take it back
after a `stopped` event, a failed `start`, or the answer to `stop`. The microphone is already released at that point,
with one exception: after a `stop` while the browser is still asking for permission, saying yes to that question opens
the microphone for a moment. Harmony closes it again at once and does not sing.

## Singers

`sisters`, `brothers`, `mixed` (men and women) and `kids` are still the person's own voice and words, made smaller or
larger so that it sounds like somebody else. After about a second of singing each of them moves by an octave if that is
more comfortable for them. `position: above` still stays above the person, and `below` stays below. The state does not
report the octave.

Somebody else can also sing the harmony, from recordings. Give the page a list, on the same
origin, of recorded vowels: `assistant.html?singers=/voices/singers.json`.

```json
{ "alex": { "label": "Alex", "notes": { "E3": "alex/E3.mp3", "G3": "alex/G3.mp3" } } }
```

- Files are relative to the list. Record a steady "ah" of about 8 seconds, one note every 3 semitones, all equally loud.
- Notes are held by repeating the steady part (from 1.5 s to 0.6 s before the end). Under about 3 seconds it does not repeat.
- Harmony notes outside the recorded range move by octaves.
- A singer holds one vowel; there are no words. Only use a voice you may use.
- `singer_unavailable`: the recordings did not load. Nothing was changed. Without a usable list, these names do not exist.
