# Pace — Real-Time Multiplayer Typing Racer

<div align="center">

![Next.js](https://img.shields.io/badge/Next.js-16.2.10-black?style=for-the-badge&logo=next.js)
![React](https://img.shields.io/badge/React-19.2.4-61DAFB?style=for-the-badge&logo=react)
![Node.js](https://img.shields.io/badge/Node.js-v22+-339933?style=for-the-badge&logo=node.js)
![Socket.IO](https://img.shields.io/badge/Socket.IO-v4.8.3-010101?style=for-the-badge&logo=socketdotio)
![TypeScript](https://img.shields.io/badge/TypeScript-5.0-3178C6?style=for-the-badge&logo=typescript)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4.0-06B6D4?style=for-the-badge&logo=tailwindcss)
![Google Gemini](https://img.shields.io/badge/Google_Gemini-Flash_AI-8E75C2?style=for-the-badge&logo=googlegemini)
![License](https://img.shields.io/badge/License-MIT-amber?style=for-the-badge)

<p align="center">
  <strong>A high-concurrency, server-authoritative multiplayer speed-typing arena featuring synchronized WebSockets, sub-millisecond character alignment, automated timer cleanup, and AI-driven race coaching.</strong>
</p>

[Key Features](#-key-features) • [System Architecture](#-system-architecture) • [Performance & Benchmarks](#-performance--benchmarks) • [Screenshots](#-screenshots) • [Getting Started](#-getting-started) • [API & Socket Reference](#-socket-event-reference)

</div>

---

## 📌 Executive Summary

**Pace** is an ultra-responsive, competitive real-time multiplayer typing race platform engineered with a strict **server-authoritative game model**. Up to four racers compete head-to-head per room across a synchronized passage. 

Unlike traditional browser typing games that trust client-reported metrics (which are prone to client-side tampering, desynchronization, and lag exploits), **Pace independently evaluates raw keystroke streams server-side**. The server calculates true Net/Gross WPM, validates character-by-character alignment, calculates accuracy percentages, manages synchronized countdown lights, and dispatches real-time telemetry to opponents. Upon race completion, racers receive an interactive pacing chart and personalized coaching notes generated asynchronously via the **Google Gemini Flash** API.

In load tests against the deployed Render instance, the server sustained **200 concurrent players in 50 simultaneous 4-player rooms**, delivering **~2,600 updates/sec** at **141 ms median latency** with **zero failed races** across five runs and 98 MB peak memory. See [Performance & Benchmarks](#-performance--benchmarks).

---

## 📸 Screenshots

### 1. Minimalist Dark-Themed Landing Arena & Solo Time Trial
> *Interactive solo practice mode with live WPM/accuracy tracking, Clerk authentication, and one-click multiplayer lobby creation.*

![Landing Page](screenshots/landing-page.png)

---

### 2. Live 4-Player Synchronized Head-to-Head Race
> *Real-time racing tracks showing dynamic opponent progress bars, live WPM broadcasts, mistake highlighting, and synchronized starting pace-lights.*

![Race In Progress](screenshots/race-in-progress.png)

---

### 3. Detailed Post-Race Telemetry & Google Gemini AI Coaching
> *Full leaderboard, per-second WPM and accuracy progression charts (Recharts), and personalized AI coaching notes analyzing pacing trends.*

![Race Stats & AI Coach](screenshots/race-stats.png)

---

## ⚡ Key Features

- **Strict Server-Authoritative Engine**: WPM, progress, finish times, and placement are all computed on the server. Keystroke inputs are streamed over WebSockets; the backend performs index-by-index character comparisons against the source passage, computing verified WPM, accuracy, and completion status.
- **Low-Latency Real-Time Synchronization**: Enforced WebSocket transport (`transports: ["websocket"]`) bypassing HTTP long-polling overhead for instantaneous progress broadcasts.
- **AI-Powered Race Coach (Google Gemini Flash)**: Custom prompt engineering evaluates split metrics (first-half vs. second-half pacing, backspaces, error density, mistyped words) to deliver actionable, concise coaching tips in under 40 words.
- **Robust Room Lifecycle & Memory Protection**:
  - Auto-cleanup timers (`EMPTY_ROOM_TIMEOUT_MS = 5 min`, `ROOM_CLEANUP_DELAY_MS = 60s`) garbage-collect dead rooms and disconnected sockets.
  - Strict timer cancellation prevents dangling intervals or Node.js event-loop exhaustion.
  - Circular reference sanitization (`getPublicRoomState`) protects the Socket.IO binary parser from recursion crashes.
- **Interactive Solo Practice Mode**: Seamless offline/solo time trial widget on the home page with live WPM and accuracy calculations before jumping into multiplayer.
- **Modern Dark UI & "Pace-Light" Design System**: Custom amber (`#F2C14E`) starting grid indicator, high-contrast monospace typography, and smooth CSS transitions built with Tailwind CSS v4.
- **Clerk Authentication**: Seamless guest play with optional Clerk sign-in for persistent identity and personalization.
- **Load Testing Suite**: A custom Node.js harness plays complete 4-player races at increasing concurrency and reports latency percentiles, throughput, failures, and memory. A k6 script covers room creation.

---

## 🏗️ System Architecture

```
┌────────────────────────────────────────────────────────────────────────┐
│                                CLIENT                                  │
│  Next.js 16 (App Router) • React 19 • Tailwind CSS 4 • Recharts        │
│                                                                        │
│   ┌────────────────────┐   HTTP POST /api/rooms   ┌────────────────┐   │
│   │    Landing Page    │ ───────────────────────> │  Room Creation │   │
│   │ (Solo Time Trial)  │                          │  REST Handler  │   │
│   └────────────────────┘                          └────────────────┘   │
│             │                                              │           │
│             │ Redirect: /race/[roomId]                     │           │
│             ▼                                              ▼           │
│   ┌────────────────────────────────────────────────────────────────┐   │
│   │                       Race Room Page                           │   │
│   │   • Waiting Room / Lobby (4 Racers)                            │   │
│   │   • 3-Light Amber Starting Sequence                            │   │
│   │   • Raw Keystroke Capture (Client Unauthoritative)             │   │
│   │   • Real-Time Opponent Progress Animation                      │   │
│   │   • Recharts Telemetry & Gemini AI Coach Display               │   │
│   └────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────▲──────────────────────────────────────┘
                                  │
               WebSocket Protocol │ (Socket.IO v4, Transports: ["websocket"])
                                  │
┌─────────────────────────────────▼──────────────────────────────────────┐
│                                SERVER                                  │
│              Node.js v22+ • Express 5 • Socket.IO Engine               │
│                                                                        │
│   ┌────────────────────────────────────────────────────────────────┐   │
│   │                     Socket Event Dispatcher                    │   │
│   │       join_room │ player_ready │ typing_progress │ disconnect  │   │
│   └────────────────────────────────────────────────────────────────┘   │
│             │                         │                    │           │
│             ▼                         ▼                    ▼           │
│   ┌───────────────────┐    ┌────────────────────┐  ┌───────────────┐   │
│   │   Room Manager    │    │    Race Engine     │  │  Validation   │   │
│   │ • In-Memory Store │    │ • 3s Countdown     │  │ • Char Match  │   │
│   │ • Timer Cleanup   │    │ • 1s Telemetry     │  │ • Net/Gross   │   │
│   │ • State Shield    │    │ • 120s Backstop    │  │   WPM Math    │   │
│   └───────────────────┘    └────────────────────┘  └───────────────┘   │
│                                       │                                │
│                                       ▼ Asynchronous POST              │
│                       ┌──────────────────────────────┐                 │
│                       │   Google Gemini Flash API    │                 │
│                       │   • Pacing Trend Breakdown   │                 │
│                       │   • Error Pattern Analysis   │                 │
│                       └──────────────────────────────┘                 │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 🔄 Race Lifecycle & State Machine

```mermaid
stateDiagram-v2
    [*] --> WAITING: Room Created (POST /api/rooms)
    
    WAITING --> COUNTDOWN: 4 Racers Join & Ready Up
    WAITING --> CLEANUP: All Racers Leave / Inactivity (5m)
    
    COUNTDOWN --> WAITING: Racer Disconnects During Countdown
    COUNTDOWN --> RACING: 3-2-1 Countdown Reaches 0
    
    state RACING {
        [*] --> STREAMING
        STREAMING --> STREAMING: typing_progress (validate & broadcast)
        STREAMING --> FINISHED_INDIVIDUAL: Player Completes Passage
    }
    
    RACING --> FINISHED: All Players Finish OR 120s Backstop Timeout
    
    state FINISHED {
        [*] --> GENERATE_METRICS
        GENERATE_METRICS --> CALL_GEMINI_AI: Async Pacing Analysis
        CALL_GEMINI_AI --> EMIT_FINAL_STATE: Emit race_stats & race_feedback
    }
    
    FINISHED --> CLEANUP: Scheduled Cleanup Delay (60s)
    CLEANUP --> [*]: Clear Timers & Evict from Map
```

---

## 📊 Performance & Benchmarks

A custom harness ([race-load.js](load-tests/race-load.js)) simulates complete 4-player rooms: players join, wait for the countdown, and type the passage at 60-120 WPM with typos. Load increases in stages until one fails. Latency is the time from one player sending a keystroke to an opponent receiving the update.

### Deployed Server (free-tier Render instance, over the internet)

| Players | Rooms | Updates sent/sec | p50 | p95 | p99 | Peak RSS | Failed races |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 40 | 10 | 528 | 127 ms | 224 ms | 268 ms | 88 MB | 0 of 50 |
| 100 | 25 | 1,316 | 128 ms | 190 ms | 223 ms | 92 MB | 0 of 135 |
| **200** | **50** | **2,577** | **141 ms** | **265 ms** | **422 ms** | **98 MB** | **0 of 266** |
| 300 | 75 | 3,244 | 223 ms | 534 ms | 806 ms | 100 MB | 1 of 347 |
| 400 | 100 | 4,115 | 551 ms | 1,471 ms | 2,210 ms | 104 MB | 0 of 263 |

Each figure is the median of five runs (three for 400 players, since a run stops at its first failed stage). Failed races are totals.

A stage passes if p99 is under 1000 ms, no race fails, and no update is lost. 200 players passed all five runs. 300 passed three of five: one run had a connection error and another had a p99 of 1,042 ms. 400 never passed, because p99 was always above 1,400 ms. With a single player typing, median latency was 128 ms, so most of the delay at 200 players is probably network distance.

### Local (server and load generator on one laptop, Ryzen 5 3550H)

| Players | Updates sent/sec | p50 | p99 | Server CPU (one core) | Failed races |
|---:|---:|---:|---:|---:|---:|
| 400 | 6,895 | 3 ms | 9 ms | 56% | 0 of 22 |
| 600 | 8,883 | 4 ms | 13 ms | 66% | 0 of 95 |
| 800 | 13,400 | 12 ms | 105 ms | 90% | 0 of 72 |

The local goal is p99 under 100 ms, which 800 players narrowly missed.

All runs are from December 2026, measured for 15-25 seconds per stage. Local figures come from single runs. Deployed races stop one key before the end to avoid real AI calls. See [load-tests/README.md](load-tests/README.md) for the method and how to reproduce them.

### Key Reliability Fixes Implemented:
1. **Socket.IO Parser Recursion Elimination**: Emitting raw Node.js room objects caused `socket.io-parser` to recursively traverse circular `Timeout._idlePrev` linked lists, triggering `RangeError: Maximum call stack size exceeded`. Solved by introducing `getPublicRoomState()` and custom `.toJSON()` serialization.
2. **Deterministic Lifecycle Cleanup**: Implemented `clearRoomTimers()` invoked on disconnects, early aborts, and post-race cleanup to prevent unreferenced timer leaks in the Node.js event loop.
3. **Temporal Dead Zone (TDZ) Hardening**: Fixed variable scope evaluation in high-frequency `typing_progress` handlers and added strict runtime type guards on incoming socket payloads.

---

## 🛠️ Tech Stack

### Frontend
- **Framework**: [Next.js 16](https://nextjs.org/) (App Router) with [React 19](https://react.dev/)
- **Styling**: [Tailwind CSS v4](https://tailwindcss.com/)
- **Real-Time Client**: [Socket.IO Client v4.8](https://socket.io/)
- **Data Visualization**: [Recharts v3](https://recharts.org/)
- **Authentication**: [Clerk](https://clerk.com/)
- **Icons**: [Lucide React](https://lucide.dev/)

### Backend
- **Runtime**: [Node.js v22+](https://nodejs.org/)
- **Server**: [Express 5](https://expressjs.com/)
- **WebSocket Engine**: [Socket.IO v4.8](https://socket.io/)
- **AI & LLM**: [Google Gemini Flash](https://ai.google.dev/) (via Google Generative Language REST API)
- **ID Generation**: [nanoid v6](https://github.com/ai/nanoid)
- **Testing**: Node.js Built-in Test Runner (`node --test`)

### Testing & Infrastructure
- **Load Testing**: Custom Node.js harness (socket.io-client) & [k6](https://k6.io/); earlier tests used [Artillery](https://www.artillery.io/)
- **Deployment**: [Render](https://render.com/)

---

## 📁 Project Structure

```
multiplayer-typing-racer/
├── client/                           # Next.js 16 Frontend
│   ├── app/
│   │   ├── layout.tsx                # Root layout with Clerk provider & theme
│   │   ├── page.tsx                  # Landing arena & solo time-trial component
│   │   └── race/[roomId]/page.tsx    # Head-to-head race room orchestrator
│   ├── components/
│   │   └── race/
│   │       ├── PaceLights.tsx        # 3-dot amber starting light sequence
│   │       ├── RacerTrack.tsx        # Real-time player progress lane
│   │       ├── TypingPassage.tsx     # Character-by-character input renderer
│   │       └── WaitingRoom.tsx       # 4-player lobby slot visualizer
│   ├── lib/
│   │   ├── socket.ts                 # Singleton typed Socket.IO client
│   │   ├── types.ts                  # Shared client/server event & state contracts
│   │   └── validation.ts             # Client-side typing progress calculations
│   └── package.json
│
├── server/                           # Node.js Express & Socket.IO Backend
│   ├── index.js                      # Express HTTP app & Socket.IO initialization
│   ├── socket/
│   │   └── index.js                  # Socket event handlers (join, ready, progress)
│   ├── server/
│   │   ├── feedback.js               # Google Gemini Flash API integration
│   │   ├── passages.js               # Passage pool & selector
│   │   ├── raceEngine.js             # Countdown, sampling, & race finish logic
│   │   ├── rooms.js                  # Room state, serialization, & cleanup timers
│   │   └── validation.js             # Server-authoritative WPM & character alignment
│   ├── test/                         # Native Node.js Test Suite (18 tests)
│   │   ├── lifecycle.test.js         # Room lifecycle, timer sweeps, disconnects
│   │   └── validation.test.js        # Typo tolerance, WPM math, desync guards
│   └── package.json
│
├── load-tests/                       # Performance & Concurrency Harness
│   ├── start-server.js               # Runs the server with AI stubbed & CPU/memory metrics
│   ├── race-load.js                  # Full 4-player races at increasing concurrency
│   ├── latency-probe.js              # Broadcast latency with no other load
│   ├── room-creation-load.js         # k6 staged VU ramp-up script (POST /api/rooms)
│   ├── poll-memory.js                # Continuous RSS & heap memory monitoring
│   └── race-load-test.yml            # Earlier Artillery scenario, replaced by race-load.js
│
└── screenshots/                      # Architecture & UI Screenshots
```

---

## 🚀 Getting Started

### Prerequisites
- **Node.js**: `v20.x` or `v22.x`
- **npm** or **pnpm**
- **Google Gemini API Key** (Get one at [Google AI Studio](https://aistudio.google.com/))

### 1. Clone the Repository
```bash
git clone https://github.com/satvikxvansh/multiplayer-typing-racer.git
cd multiplayer-typing-racer
```

### 2. Configure Environment Variables

**Backend (`server/.env`):**
```env
PORT=5000
CORS_ORIGIN=http://localhost:3000
GEMINI_API_KEY=your_gemini_api_key_here
DEBUG_KEY=debug_secret_key
```

**Frontend (`client/.env.local`):**
```env
NEXT_PUBLIC_SOCKET_URL=http://localhost:5000
NEXT_PUBLIC_API_URL=http://localhost:5000
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=your_clerk_publishable_key
CLERK_SECRET_KEY=your_clerk_secret_key
```

### 3. Install Dependencies & Run

**Terminal 1 — Backend Server:**
```bash
cd server
npm install
node index.js
# Server listening on http://localhost:5000
```

**Terminal 2 — Frontend Client:**
```bash
cd client
npm install
npm run dev
# Next.js running on http://localhost:3000
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 🧪 Running Tests

### Unit & Integration Tests
The server uses Node.js's native test runner (`node --test`), requiring zero external dependencies:
```bash
cd server
npm test
```
*Executes 18 test cases covering:*
- Room creation and unique ID generation
- Empty room garbage collection timeouts
- 3-second countdown initialization and aborts on player disconnect
- Active race timeout backstops and cleanup delays
- Forged client timestamps, which must not change finish times or placement
- Character-by-character alignment, mistake resilience, and net WPM accuracy

### Load & Stress Tests
```bash
# Install the server's dependencies first (see Getting Started)
cd load-tests
npm install

# Terminal 1: the server with AI calls stubbed
npm run server

# Terminal 2: one at a time
npm run smoke   # quick check
npm run probe   # latency with no other load
npm run races   # find the maximum concurrent players
npm run soak    # memory over 5 minutes
```

To test a deployed server, see [load-tests/README.md](load-tests/README.md).

---

## 📡 Socket Event Reference

### Client → Server

| Event | Payload | Description |
|---|---|---|
| `join_room` | `roomId: string` | Registers a socket into a specific room lobby. |
| `leave_room` | `roomId: string` | Explicitly removes the player from the room. |
| `player_ready` | `roomId: string` | Flags player as ready; triggers countdown once 4 players are ready. |
| `typing_progress` | `{ roomId, typedText, timestamp }` | Streams raw keystrokes to the server for authoritative validation. |

### Server → Client

| Event | Payload | Description |
|---|---|---|
| `room_state` | `RaceState` | Sanitized room snapshot (`status`, `passage`, `racers`, `countdownValue`). |
| `countdown_tick` | `value: number` | Emits current countdown tick (`3` → `2` → `1` → `0`). |
| `race_start` | `{ passage, startTimestamp }` | Signals all clients to enable inputs simultaneously. |
| `opponent_progress`| `{ socketId, progressPercent, wpm }` | Broadcasts validated progress to all opponents in the room. |
| `player_finished` | `{ socketId, finishTimeMs, placement }` | Broadcasts when a specific racer completes the passage. |
| `race_finished` | `{ results: Array }` | Final race rankings and placements for the room. |
| `race_stats` | `RaceStats` | Full race timeline, accuracy breakdown, and backspace counts. |
| `race_feedback` | `{ feedback: string }` | Targeted AI coaching note generated by Google Gemini. |
| `error_message` | `string` | Human-readable error message (e.g., room full, not found). |

---

## 🔒 Security & Anti-Cheat Architecture

- **No Client Trust**: The frontend does not calculate or submit its own WPM or progress percentage. The server compares `typedText` character-by-character against the canonical passage.
- **Server-Side Finish Times**: Finish times and placement use the server clock, so a forged client timestamp has no effect.
- **Known Limitation**: The server does not yet reject impossible typing speeds, so a script could submit the whole passage at once.
- **WebSocket Transport Locking**: Enforcing native WebSocket transports mitigates sticky-session and CORS-polling vulnerabilities.
- **Protected Telemetry Endpoints**: Memory inspection routes (`/debug/memory`) require authentication via `DEBUG_KEY` query parameters.
- **Race Backstop Safeguard**: A strict 120-second timer prevents abandoned games from indefinitely tying up memory or socket connections.

---

## 👤 Author

**Satvik Vansh**
- **GitHub**: [@satvikxvansh](https://github.com/satvikxvansh)
- **Email**: satvikvansh@gmail.com

---

## 📄 License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.