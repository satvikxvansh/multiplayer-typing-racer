// Runs the real, unmodified server for load testing, with three differences:
//   1. Calls to the Gemini API are answered by a local stub. Every finished race
//      makes 4 AI calls, so a load test would otherwise burn through the quota.
//   2. Server logs go to results/server.log, because printing thousands of lines
//      to a terminal is slow enough to distort the results.
//   3. A second port (5001) reports CPU, event loop, memory and room counts.
const fs = require("fs");
const http = require("http");
const path = require("path");
const util = require("util");
const v8 = require("v8");
const vm = require("vm");
const { performance } = require("perf_hooks");

const PORT = (process.env.PORT ||= "5000");
const DEBUG_KEY = (process.env.DEBUG_KEY ||= "loadtest");
const METRICS_PORT = Number(process.env.METRICS_PORT || 5001);
const AI_STUB_MS = 800; // roughly how long a real LLM call keeps a request pending
process.env.NODE_ENV ||= "production";

const resultsDir = path.join(__dirname, "results");
fs.mkdirSync(resultsDir, { recursive: true });

let aiCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).includes("generativelanguage.googleapis.com")) return realFetch(url, options);
  aiCalls++;
  await new Promise((r) => setTimeout(r, AI_STUB_MS));
  return Response.json({ candidates: [{ content: { parts: [{ text: "Stubbed feedback." }] } }] });
};

const print = console.log.bind(console);
const log = fs.createWriteStream(path.join(resultsDir, "server.log"));
console.log = (...args) => log.write(util.format(...args) + "\n");

v8.setFlagsFromString("--expose_gc");
const gc = vm.runInNewContext("gc");

require("../server/index.js");

// CPU and event loop figures cover the time since the previous /metrics call.
let lastTime = performance.now();
let lastCpu = process.cpuUsage();
let lastElu = performance.eventLoopUtilization();

async function snapshot() {
  const now = performance.now();
  const cpu = process.cpuUsage(lastCpu);
  const elu = performance.eventLoopUtilization(lastElu);
  const cpuPct = ((cpu.user + cpu.system) / 1000 / (now - lastTime)) * 100;
  lastTime = now;
  lastCpu = process.cpuUsage();
  lastElu = performance.eventLoopUtilization();

  const mem = process.memoryUsage();
  const debug = await (await realFetch(`http://localhost:${PORT}/debug/memory?key=${DEBUG_KEY}`)).json();
  return {
    rssMB: mem.rss / 1048576,
    heapUsedMB: mem.heapUsed / 1048576,
    cpuPct, // 100 = one full core
    eventLoopPct: elu.utilization * 100,
    rooms: debug.roomCount,
    connections: debug.connections,
    aiCalls,
  };
}

http
  .createServer(async (req, res) => {
    try {
      if (req.url === "/gc") gc();
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(await snapshot()));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: err.message }));
    }
  })
  .listen(METRICS_PORT, "127.0.0.1", () => {
    print(`Server under test: http://localhost:${PORT}`);
    print(`Metrics:           http://localhost:${METRICS_PORT}/metrics`);
    print("Gemini is stubbed. Leave this running and use a second terminal. Ctrl+C to stop.");
  });
