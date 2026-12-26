# Harmony inside a voice assistant

`assistant.html` is a small Harmony page for a voice assistant to embed. It has one Sing/Stop button, a key picker and
the harmony choices by name. It does not record, upload, send analytics or update itself.

Serve this directory from the **same origin** as the assistant and embed the page:

```html
<iframe src="/harmony/assistant.html?theme=dark" allow="microphone; autoplay" title="Harmony"></iframe>
```

A page can only be driven by the page that embeds it, from the same origin. Everything else is ignored.

## Messages

| Direction | Message |
|---|---|
| to Harmony | `{ v: 1, id, cmd: 'start' \| 'set' \| 'stop' \| 'get_state', args }` |
| answer | `{ v: 1, re: id, ok: true, state }` or `{ v: 1, re: id, ok: false, error, state }` |
| unasked | `{ v: 1, event: 'ready' }` once, `{ v: 1, event: 'start_requested', args }`, and `{ v: 1, event: 'stopped', reason }` |

`args` for `start` and `set`, all optional:

| Name | Values |
|---|---|
| `key` | `auto`, or a key such as `Eb`, `F#`, `e flat` |
| `scale` | `major`, `minor` |
| `mode` | `thirds`, `fifths`, `sixths`, `octaves`, `choir`, `barbershop`, `gospel`, `close` |
| `position` | `above`, `below`, `both` |
| `output` | `headphones` only. Say it when the person has said they wear headphones: it overrides `needs_headphones` |
| `resume` | `true` on `start` only: go on with the key found before the last stop, for a pause of one command |

- An unknown value is refused (`unknown_key`, `unknown_mode`, …) and **nothing** in that message is applied.
- `start` answers once Harmony is running. `set` answers once the new voices are ready. They run one after the other.
- `stop` is immediate and cancels what is waiting; a cancelled command answers `stopped`.
- `start` can fail with `mic_denied`, `no_microphone`, `mic_busy`, `needs_tap`, `needs_headphones` or `failed`.
- `stopped` reasons: `user`, `command`, `interrupted` (the microphone went away),
  `needs_headphones` (they were unplugged), `error`.
- `state`: `{ running, waitingForKey, keySource, key, scale, mode, position, output }`. `key` is `null` until it is known.

The Sing button does not open the microphone. It sends `start_requested`, because only the assistant knows whether the
microphone is free, or allowed at all. Answer with `start` and the same `args`, or with `stop` to refuse. Stop always works at once.

With `key: auto` Harmony is silent until it has heard enough to know the key. It does not guess
from one long note: it waits for three different notes, or about ten seconds of singing.

The assistant must release its own microphone (stop the track, not just disable it) before `start`, and may take it back
after a `stopped` event, a failed `start`, or the answer to `stop`. The microphone is already released at that point.
