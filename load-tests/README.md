# Load Tests

## Setup (once)

    cd server && npm install
    cd ../load-tests && npm install

## Run order

Terminal 1, from `load-tests/`. Leave it running:

    npm run server

This starts the real server with Gemini calls stubbed (each finished race makes 4)
and a CPU/memory metrics port.

Terminal 2, from `load-tests/`, one at a time:

| # | Command | Time | What it tells you |
|---|---|---|---|
| 1 | `npm run smoke` | ~45 s | Everything works: 5 rooms play full races |
| 2 | `npm run probe` | ~15 s | Keystroke latency with no other load |
| 3 | `npm run races` | ~2 min | Max concurrent players, p50/p95/p99, throughput, CPU, memory |
| 4 | `npm run soak` | ~6 min | Memory over 5 minutes of steady load, and leaked rooms or sockets |
| 5 | `k6 run room-creation-load.js` | ~2 min | `POST /api/rooms` latency (needs [k6](https://k6.io)) |

Run k6 last: the thousands of empty rooms it creates stay in memory for 5 minutes.
Results from steps 1, 3 and 4 are saved as JSON in `results/`.

## How race-load.js measures

- Every room has 4 sockets that join, wait for the countdown, type the whole passage at
  60-120 WPM with typos, and wait for `race_finished`. Then the room starts again.
- Latency runs from one player sending a keystroke to an opponent receiving the update.
- A stage passes if p99 is under 100 ms, no race fails and no update is lost. The run
  stops at the first stage that fails.
- Change the load with flags: `node race-load.js --stages 100,120,140 --hold 30`.
  Stages are rooms, so multiply by 4 for players. Keep `--hold` at 20 or more, since a
  race takes about 20 seconds.
- Server and load generator share one machine, so results exclude internet latency and
  the two compete for CPU. Close other apps and plug in a laptop before measuring.

## Against the deployed server

Don't start the local server for this. To get memory and connection figures, create
`load-tests/.env` (git-ignored) with the same key the deployed server uses:

    DEBUG_KEY=the-value-set-on-render

Then, from `load-tests/`, one at a time:

| # | Command | Time | What it tells you |
|---|---|---|---|
| 1 | `npm run cloud:probe` | ~30 s | Keystroke latency with no other load, mostly network delay |
| 2 | `npm run cloud:smoke` | ~1 min | Everything works: 2 rooms |
| 3 | `npm run cloud:races` | ~4 min | Max concurrent players, p50/p95/p99, throughput, memory |

- The deployed address is in `package.json`. Only load test a server you own.
- Players stop one key before the end, so no race finishes and no real Gemini calls are
  made. `--finish` changes that, at 4 calls per race.
- The goal is p99 under 1000 ms, because distance to the server alone takes hundreds.
- CPU isn't reported. Read it from the host's dashboard for the minutes of the run.
- Players all connect from your machine, so a slow or busy connection affects the result.
  Turn off any VPN.

## Older Artillery scripts

`race-load-test.yml`, `setup-rooms.js`, `summarize-report.js` and `processor.js` are
replaced by `race-load.js`. They measure open connections, not races: users pick rooms at
random, type text that doesn't match the passage, never finish, and record no latency.
