# Can an assistant and Harmony share one Mac?

Measured 2026-12-25 on an M3 MacBook, Chrome 159, with a generated voice. Repeat with `node handover/measure.cjs`.

**Yes, on headphones.** The microphone changes hands in well under a second, and leakage from headphones dies out.

## Who has the microphone

The assistant stops its track and removes it from the call. Then Harmony opens its own, without the browser's voice
processing. The call itself stays up. 12 handovers each way, no failures. The first one
also loads the engine, so the first three rows leave it out (11). Milliseconds:

| | Median | Slowest |
|---|---|---|
| Assistant's microphone released | 1 | 1 |
| Harmony listening | 47 | 52 |
| First harmony heard (first time: 178) | 158 | 166 |
| Harmony's microphone released | 3 | 5 |
| Assistant's new microphone attached | 17 | 21 |
| Assistant's far end hears the singer | 513 | 936 |

- The last row is the call's own audio buffer: sound is late, not lost. On a heavily loaded M3 (repeated 2026-12-26) it was 1.1 s while
  the other rows stayed within 15 ms. On an M5 under a much higher load they rose too: listening 127, first harmony 239,
  assistant's microphone attached 85. The buffer also keeps playing what it already has for about a second after the release.
- Harmony's track had ended every time before the assistant opened a new one.

## Delay

Voice in to harmony out: **67 ms** in the engine, the same in all 10 measurements. The sound device adds to it (5 ms
reported by the browser here; Bluetooth headphones add far more). A new note takes
about 90–200 ms to get its new harmony (up to 250 on a loaded Mac), as printed by `control-safety-browser.cjs`.

## Feedback

The harmony leaks back into the microphone, 40 ms late. The singer stops after 3 s; is it quiet 4 s later? One run each.

| Leak | Headphone setting | Speaker setting |
|---|---|---|
| −30 to −6 dB | quiet | quiet |
| −3 dB | **keeps sounding** | quiet |
| 0 dB (as loud as it was played) | **keeps sounding** | quiet |

Thirds and unison gave the same answers. The limit is somewhere between −6 and −3 dB.

The headphone setting is safe with headphones and not with loud speakers, so the assistant must refuse speakers. The
speaker setting is not proven either: with a longer delay, unison on loud speakers can feed itself (see `near-end-room-browser.cjs`).

## Not measured

- A real microphone and real headphones: `--real` (muted), and `--real --sound` for the room, which plays sound.
- Whether speech recognition can listen for a wake word while Harmony has the microphone. The test browser cannot reach
  any outside server, and Chrome's recognition needs one, so this has to be tried by hand in the assistant.
