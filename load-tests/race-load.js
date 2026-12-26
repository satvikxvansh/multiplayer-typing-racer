// Plays complete 4-player races at increasing concurrency and finds where the server
// stops meeting its latency target.
//
//   node race-load.js --stages 25,50,100 --hold 45
//
// Each simulated room is: create room -> 4 sockets join -> countdown -> everyone types
// the real passage at human speed (with typos) -> race_finished -> disconnect -> repeat.
//
// Against a deployed server (--allow-remote) players stop one key before the end, so no
// race finishes and no real AI calls are made. Pass --finish to play to the end.
//
// Latency is measured from the moment one player sends a keystroke to the moment an
// opponent's client receives the resulting progress update. Players in a room share a
// process, so both ends use the same clock.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fork } = require("child_process");
const { performance } = require("perf_hooks");
const { parseArgs } = require("util");
const { io } = require("socket.io-client");

const PLAYERS = 4;
const BIN_MS = 0.1; // latency histogram resolution
const STEP_TIMEOUT_MS = 20_000;
const RACE_TIMEOUT_MS = 90_000;
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) process.loadEnvFile(envPath); // for DEBUG_KEY

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { values: args } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:5000" },
    metrics: { type: "string", default: "http://localhost:5001" },
    stages: { type: "string", default: "25,50,100" }, // concurrent rooms per stage
    ramp: { type: "string", default: "15" }, // seconds to add rooms before measuring
    hold: { type: "string", default: "45" }, // seconds measured per stage
    slo: { type: "string", default: "100" }, // p99 latency target, ms
    workers: { type: "string", default: String(Math.max(1, Math.min(4, os.cpus().length >> 1))) },
    "allow-remote": { type: "boolean", default: false },
    finish: { type: "boolean", default: false },
  },
});
const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(args.url).hostname);
const finishRaces = isLocal || args.finish;

if (process.send) runWorker();
else runPrimary().catch((err) => {
  console.error(`\nLoad test failed: ${err.message}`);
  process.exit(1);
});

// ------------------------------------------------------------------ worker

function runWorker() {
  let target = 0; // rooms this worker should keep busy
  let running = 0;
  let windowStart = Infinity;
  let stats = newStats();
  let elu = performance.eventLoopUtilization();

  function newStats() {
    return { bins: {}, sent: 0, received: 0, completed: 0, failed: 0, lost: 0, reasons: {} };
  }

  function recordLatency(sentAt) {
    if (sentAt < windowStart) return;
    const bin = Math.floor((performance.now() - sentAt) / BIN_MS);
    stats.bins[bin] = (stats.bins[bin] ?? 0) + 1;
    stats.received++;
  }

  async function slot(startDelay) {
    await sleep(startDelay);
    while (running <= target) {
      try {
        const lost = await playRace();
        stats.completed++;
        stats.lost += lost;
      } catch (err) {
        stats.failed++;
        stats.reasons[err.message] = (stats.reasons[err.message] ?? 0) + 1;
        await sleep(500);
      }
    }
    running--;
  }

  async function playRace() {
    const res = await fetch(`${args.url}/api/rooms`, { method: "POST" });
    if (!res.ok) throw new Error(`create room: HTTP ${res.status}`);
    const { roomId } = await res.json();

    const players = Array.from({ length: PLAYERS }, () => ({
      socket: io(args.url, { transports: ["websocket"], forceNew: true, reconnection: false }),
      sent: [],
      received: 0,
      seenFrom: {},
    }));
    let done = false;
    let abort;
    const aborted = new Promise((_, reject) => (abort = (why) => reject(new Error(why))));
    aborted.catch(() => {});

    const once = (player, event, test = () => true) =>
      new Promise((resolve) => {
        const handler = (data) => {
          if (!test(data)) return;
          player.socket.off(event, handler);
          resolve(data);
        };
        player.socket.on(event, handler);
      });
    const all = (event, ms, test) => {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timeout: ${event}`)), ms);
      });
      timeout.catch(() => {});
      return Promise.race([Promise.all(players.map((p) => once(p, event, test))), timeout, aborted])
        .finally(() => clearTimeout(timer));
    };

    for (const p of players) {
      p.socket.on("connect_error", () => abort("connect_error"));
      p.socket.on("error_message", (msg) => abort(`server: ${msg}`));
      p.socket.on("disconnect", (why) => !done && abort(`disconnected: ${why}`));
      p.socket.on("opponent_progress", ({ socketId }) => {
        // The payload has no timestamp, but delivery is ordered, so the nth update
        // from a player belongs to the nth keystroke that player sent.
        const sender = players.find((q) => q.id === socketId);
        const n = (p.seenFrom[socketId] = (p.seenFrom[socketId] ?? 0) + 1);
        p.received++;
        if (sender) recordLatency(sender.sent[n - 1]);
      });
    }

    try {
      await all("connect", STEP_TIMEOUT_MS);
      const full = all("room_state", STEP_TIMEOUT_MS, (room) => room.racers.length === PLAYERS);
      for (const p of players) {
        p.id = p.socket.id;
        p.socket.emit("join_room", roomId);
      }
      await full;

      const started = all("race_start", STEP_TIMEOUT_MS);
      for (const p of players) p.socket.emit("player_ready", roomId);
      const [{ passage }] = await started;

      const missing = () => {
        const sent = players.reduce((n, p) => n + p.sent.length, 0);
        return sent * (PLAYERS - 1) - players.reduce((n, p) => n + p.received, 0);
      };
      const text = finishRaces ? passage : passage.slice(0, -1);
      const finished = finishRaces && all("race_finished", RACE_TIMEOUT_MS);
      await Promise.race([Promise.all(players.map((p) => type(p, roomId, text, () => done))), aborted]);

      // race_finished follows every progress update on the same ordered connection, so
      // anything missing after it was really lost. Without it, allow 5s for stragglers.
      if (finished) await finished;
      else for (let i = 0; i < 50 && missing() > 0; i++) await Promise.race([sleep(100), aborted]);
      return missing();
    } finally {
      done = true;
      for (const p of players) p.socket.disconnect();
    }
  }

  async function type(player, roomId, passage, stopped) {
    const wpm = 60 + Math.random() * 60;
    const keyDelay = 60_000 / (wpm * 5);
    const send = (typedText) => {
      const now = performance.now();
      player.sent.push(now);
      if (now >= windowStart) stats.sent++;
      player.socket.emit("typing_progress", { roomId, typedText, timestamp: Date.now() });
    };
    for (let i = 1; i <= passage.length; i++) {
      await sleep(keyDelay * (0.6 + Math.random() * 0.8));
      if (stopped()) return;
      // 3% typos: wrong key, backspace, then the right key below.
      if (Math.random() < 0.03 && i < passage.length - 10) {
        send(passage.slice(0, i - 1) + "#");
        await sleep(keyDelay);
        send(passage.slice(0, i - 1));
        await sleep(keyDelay);
        if (stopped()) return;
      }
      send(passage.slice(0, i));
    }
  }

  process.on("message", async (msg) => {
    if (msg.type === "rooms") {
      const add = msg.rooms - target;
      target = msg.rooms;
      for (let i = 0; i < add; i++) {
        running++;
        slot((msg.rampMs * i) / add);
      }
    } else if (msg.type === "start") {
      stats = newStats();
      elu = performance.eventLoopUtilization();
      windowStart = performance.now();
    } else if (msg.type === "collect") {
      windowStart = Infinity;
      process.send({ ...stats, generatorPct: performance.eventLoopUtilization(elu).utilization * 100 });
    } else if (msg.type === "drain") {
      target = 0;
      while (running > 0) await sleep(100);
      process.send({ drained: true });
    }
  });
  process.on("disconnect", () => process.exit());
}

// ----------------------------------------------------------------- primary

async function runPrimary() {
  const stages = args.stages.split(",").map(Number);
  const [ramp, hold, slo, workerCount] = [args.ramp, args.hold, args.slo, args.workers].map(Number);
  if ([...stages, ramp, hold, slo, workerCount].some((n) => !(n > 0))) {
    throw new Error("stages, ramp, hold, slo and workers must be positive numbers");
  }

  if (!isLocal && !args["allow-remote"]) {
    throw new Error(
      "target is not localhost. Only load test a server you own, then pass --allow-remote."
    );
  }

  const getMetrics = async (route = "/metrics") => {
    if (!isLocal) return getRemoteMetrics();
    const res = await fetch(args.metrics + route);
    if (!res.ok) throw new Error(`metrics endpoint: HTTP ${res.status}`);
    return res.json();
  };
  if (!isLocal) {
    console.log("Waking the server up (a sleeping free instance can take a minute)...");
    const res = await fetch(args.url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`${args.url} answered HTTP ${res.status}`);
  }
  const before = await getMetrics("/gc").catch(() => {
    throw new Error("can't reach the test server. Run `npm run server` in another terminal first.");
  });
  if (!before) console.log("No memory figures: DEBUG_KEY is missing from load-tests/.env or doesn't match the server's.");

  const workers = Array.from({ length: workerCount }, () => fork(__filename, process.argv.slice(2)));
  const ask = (msg) =>
    Promise.all(
      workers.map(
        (w) =>
          new Promise((resolve, reject) => {
            w.once("message", resolve);
            w.once("exit", () => reject(new Error("a load generator worker crashed")));
            w.send(msg);
          })
      )
    );
  const share = (total, i) => Math.floor(total / workerCount) + (i < total % workerCount ? 1 : 0);

  console.log(`Target ${args.url} | ${workerCount} generator processes | goal: p99 < ${slo} ms, no failures\n`);
  const rows = [];

  for (const rooms of stages) {
    workers.forEach((w, i) => w.send({ type: "rooms", rooms: share(rooms, i), rampMs: ramp * 1000 }));
    process.stdout.write(`${rooms} rooms (${rooms * PLAYERS} players): ramping ${ramp}s, measuring ${hold}s...\n`);
    await sleep(ramp * 1000);

    await getMetrics(); // resets the CPU counters
    workers.forEach((w) => w.send({ type: "start" }));
    const startedAt = performance.now();
    const samples = [];
    while (performance.now() - startedAt < hold * 1000) {
      await sleep(1000);
      const sample = await getMetrics();
      if (sample) samples.push(sample);
    }
    const seconds = (performance.now() - startedAt) / 1000;
    const row = summarize(rooms, seconds, await ask({ type: "collect" }), samples, slo);
    rows.push(row);
    console.log(
      `  p50 ${row.p50} ms, p95 ${row.p95} ms, p99 ${row.p99} ms | ${row.racesCompleted} races played, ` +
        `${row.racesFailed} failed | ${row.pass ? "PASS" : "FAIL"}`
    );
    if (Object.keys(row.failureReasons).length) console.log("  failures:", row.failureReasons);
    if (row.generatorPct > 80) {
      console.log("  WARNING: the load generator itself is near its limit, so this latency is overstated.");
    }
    if (!row.pass) break;
  }

  console.log("\nFinishing the races in progress, then checking for leaks...");
  await ask({ type: "drain" });
  let after = null;
  if (before) {
    for (let i = 0; i < 20; i++) {
      await sleep(500);
      after = (await getMetrics("/gc")) ?? after;
      if (after?.rooms === 0 && after.connections === 0) break;
    }
  }
  workers.forEach((w) => w.disconnect());

  report({ rows, before, after, slo });
}

// A deployed server only exposes memory and counts, not CPU.
async function getRemoteMetrics() {
  if (!process.env.DEBUG_KEY) return null;
  try {
    const key = encodeURIComponent(process.env.DEBUG_KEY);
    const res = await fetch(`${args.url}/debug/memory?key=${key}`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const { rssMB, heapUsedMB, roomCount, connections } = await res.json();
    return { rssMB, heapUsedMB, rooms: roomCount, connections };
  } catch {
    return null; // one missed sample shouldn't end the run
  }
}

function summarize(rooms, seconds, parts, samples, slo) {
  const sum = (key) => parts.reduce((n, p) => n + p[key], 0);
  const bins = {};
  const failureReasons = {};
  for (const p of parts) {
    for (const [bin, n] of Object.entries(p.bins)) bins[bin] = (bins[bin] ?? 0) + n;
    for (const [why, n] of Object.entries(p.reasons)) failureReasons[why] = (failureReasons[why] ?? 0) + n;
  }
  const sorted = Object.entries(bins).map(([b, n]) => [Number(b), n]).sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((n, [, count]) => n + count, 0);
  const percentile = (q) => {
    let seen = 0;
    for (const [bin, n] of sorted) if ((seen += n) >= total * q) return round((bin + 1) * BIN_MS);
    return null;
  };
  const measured = samples.length > 0;
  const avg = (key) =>
    measured && key in samples[0] ? round(samples.reduce((n, s) => n + s[key], 0) / samples.length) : null;
  const max = (key) => (measured ? round(Math.max(...samples.map((s) => s[key]))) : null);

  const row = {
    rooms,
    players: rooms * PLAYERS,
    avgConnections: avg("connections"),
    keystrokesPerSec: Math.round(sum("sent") / seconds),
    broadcastsPerSec: Math.round(sum("received") / seconds),
    latencySamples: total,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    racesCompleted: sum("completed"),
    racesFailed: sum("failed"),
    updatesLost: sum("lost"),
    failureReasons,
    serverCpuPct: avg("cpuPct"),
    serverEventLoopPct: avg("eventLoopPct"),
    startRssMB: samples.length ? round(samples[0].rssMB) : null,
    endRssMB: samples.length ? round(samples.at(-1).rssMB) : null,
    peakRssMB: max("rssMB"),
    generatorPct: round(Math.max(...parts.map((p) => p.generatorPct))),
  };
  row.pass =
    row.p99 !== null && row.p99 < slo && row.racesFailed === 0 && row.updatesLost === 0 && row.racesCompleted > 0;
  return row;
}

function round(n) {
  return Math.round(n * 10) / 10;
}

function report({ rows, before, after, slo }) {
  console.log("\n================ RESULTS ================");
  console.table(
    Object.fromEntries(
      rows.map((r) => [
        `${r.players} players`,
        {
          "conns avg": r.avgConnections,
          "keys/s": r.keystrokesPerSec,
          "broadcasts/s": r.broadcastsPerSec,
          p50: r.p50,
          p95: r.p95,
          p99: r.p99,
          races: r.racesCompleted,
          failed: r.racesFailed,
          lost: r.updatesLost,
          "CPU %": r.serverCpuPct,
          "loop %": r.serverEventLoopPct,
          "peak RSS MB": r.peakRssMB,
          result: r.pass ? "PASS" : "FAIL",
        },
      ])
    )
  );

  const best = rows.filter((r) => r.pass).at(-1);
  const failed = rows.find((r) => !r.pass);
  const finished = rows.reduce((n, r) => n + r.racesCompleted, 0);
  const attempted = finished + rows.reduce((n, r) => n + r.racesFailed, 0);

  if (best) {
    console.log(`Largest passing load : ${best.players} players in ${best.rooms} simultaneous rooms`);
    console.log(`  Latency            : p50 ${best.p50} ms, p95 ${best.p95} ms, p99 ${best.p99} ms`);
    console.log(`  Throughput         : ${best.keystrokesPerSec} keystrokes/s in, ${best.broadcastsPerSec} updates/s out`);
    if (best.serverCpuPct !== null) console.log(`  Server CPU         : ${best.serverCpuPct}% of one core`);
    if (best.peakRssMB !== null) {
      console.log(`  Peak RSS           : ${best.peakRssMB} MB`);
      console.log(`  RSS during stage   : ${best.startRssMB} MB -> ${best.endRssMB} MB`);
    }
  }
  console.log(
    failed
      ? `Limit found          : ${failed.players} players missed the goal (p99 < ${slo} ms, no failures)`
      : "Limit found          : no, every stage passed. Add bigger --stages to find it."
  );
  console.log(`Races played         : ${finished} of ${attempted} during measurement`);
  if (after) {
    console.log(`After everyone left  : ${after.rooms} rooms, ${after.connections} connections still open`);
    if (isLocal) console.log(`Heap after GC        : ${round(before.heapUsedMB)} MB before, ${round(after.heapUsedMB)} MB after`);
  }

  const dir = path.join(__dirname, "results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `race-load-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const machine = { cpu: os.cpus()[0].model.trim(), logicalCores: os.cpus().length, node: process.version };
  fs.writeFileSync(file, JSON.stringify({ args, machine, stages: rows, before, after }, null, 2));
  console.log(`\nSaved ${file}`);
}
