const { rooms, getRoom, deleteRoom, addRacerToRoom, EMPTY_ROOM_TIMEOUT_MS, getPublicRoomState } = require("../server/rooms");
const { startCountdown, cancelCountdown, checkRaceComplete } = require("../server/raceEngine");
const { calculateProgress, calculateWpm, getMistypedWords } = require("../server/validation");

function handleRacerLeave(io, socket, roomId) {
  const room = getRoom(roomId);
  if (!room) return;

  socket.leave(roomId);

  const racer = room.racers.find((r) => r.socketId === socket.id);
  if (!racer) return;

  if (room.status === "waiting") {
    // Remove racer from waiting room list
    room.racers = room.racers.filter((r) => r.socketId !== socket.id);

    // If no racers left in waiting room, schedule empty room cleanup rather than deleting immediately
    if (room.racers.length === 0) {
      if (!room.emptyTimeout) {
        room.emptyTimeout = setTimeout(() => {
          deleteRoom(roomId);
        }, EMPTY_ROOM_TIMEOUT_MS);
      }
      return;
    }

    io.to(roomId).emit("room_state", getPublicRoomState(room));
    return;
  }

  if (room.status === "countdown") {
    racer.disconnected = true;
    const connectedRacers = room.racers.filter((r) => !r.disconnected);

    // If everyone left during countdown, delete room immediately (cancels countdown timer)
    if (connectedRacers.length === 0) {
      deleteRoom(roomId);
      return;
    }

    // If racers remain in countdown, abort countdown back to waiting room
    cancelCountdown(io, roomId);
    room.racers = connectedRacers;
    io.to(roomId).emit("room_state", getPublicRoomState(room));
    return;
  }

  if (room.status === "racing") {
    if (!racer.finished) {
      racer.disconnected = true;
    }

    const connectedRacers = room.racers.filter((r) => !r.disconnected);

    // If all racers disconnected while racing, abort and delete room immediately!
    if (connectedRacers.length === 0) {
      deleteRoom(roomId);
      return;
    }

    // Otherwise notify remaining racers and check if the race is completed
    io.to(roomId).emit("room_state", getPublicRoomState(room));
    checkRaceComplete(io, roomId);
    return;
  }

  if (room.status === "finished") {
    racer.disconnected = true;
    const anyConnected = room.racers.some((r) => !r.disconnected);

    // If all racers have left the finished room, delete room immediately
    if (!anyConnected) {
      deleteRoom(roomId);
    }
    return;
  }
}

function initSocket(io) {
  io.on("connection", (socket) => {

    socket.on("join_room", (roomId) => {
      try {
        if (typeof roomId !== "string") return;
        const room = getRoom(roomId);
        if (!room) {
          socket.emit("error_message", "Room does not exist");
          return;
        }

        if (room.status === "finished") {
          socket.emit("error_message", "Race in this room has already finished");
          return;
        }

        if (room.status !== "waiting" && !room.racers.some((r) => r.socketId === socket.id)) {
          socket.emit("error_message", "Race has already started");
          return;
        }

        const isExistingRacer = room.racers.some((r) => r.socketId === socket.id);
        if (room.racers.length >= (room.maxRacers || 4) && !isExistingRacer) {
          socket.emit("error_message", "Room is full (max 4 racers)");
          return;
        }

        socket.join(roomId);
        addRacerToRoom(roomId, socket.id);
        console.log(`${socket.id} joined room ${roomId}`);
        io.to(roomId).emit("room_state", getPublicRoomState(room));
      } catch (err) {
        console.error("join_room failed:", err);
      }
    });

    socket.on("leave_room", (roomId) => {
      try {
        if (typeof roomId !== "string") return;
        handleRacerLeave(io, socket, roomId);
      } catch (err) {
        console.error("leave_room failed:", err);
      }
    });

    socket.on("player_ready", (roomId) => {
      try {
        if (typeof roomId !== "string") return;
        const room = getRoom(roomId);
        if (!room || room.status !== "waiting") return;
  
        const joined = room.racers.length;
        console.log("Racers joined ", joined);
  
        // Start countdown once 4 racers have joined
        if (joined === (room.maxRacers || 4)) {
          startCountdown(io, roomId);
        }
      } catch(err) {
        console.error("player_ready failed:", err);
      }
    });

    socket.on("typing_progress", (payload) => {
      try {
        const { roomId, typedText } = payload ?? {};
        if (typeof roomId !== "string" || typeof typedText !== "string") return;

        const room = getRoom(roomId);
        if (!room || room.status !== "racing") return;

        // Reject oversized input (DoS protection) while allowing reasonable margin for trailing characters
        if (typedText.length > room.passage.length + 50) return;

        const racer = room.racers.find((r) => r.socketId === socket.id);
        if (!racer || racer.finished) return;

        if (typedText.length < (racer.lastTypedLength ?? 0)) {
          racer.backspaces = (racer.backspaces ?? 0) + 1;
        }
        racer.lastTypedLength = typedText.length;

        const { progressPercent, isFinished, correctChars, incorrectChars } =
          calculateProgress(typedText, room.passage);

        racer.progressPercent = progressPercent;
        racer.correctChars = correctChars;
        racer.incorrectChars = incorrectChars;
        racer.wpm = calculateWpm(correctChars, room.startTimestamp);

        socket.to(roomId).emit("opponent_progress", {
          socketId: socket.id,
          progressPercent,
          wpm: racer.wpm,
        });

        if (isFinished) {
          racer.finished = true;
          racer.finishTimeMs = Date.now(); // server clock: a client timestamp could be forged
          racer.mistypedWords = getMistypedWords(typedText, room.passage);

          io.to(roomId).emit("player_finished", {
            socketId: socket.id,
            finishTimeMs: racer.finishTimeMs,
            placement: room.racers.filter((r) => r.finished).length,
          });

          checkRaceComplete(io, roomId);
        }
      } catch (err) {
        console.error("typing_progress failed:", err);
      }
    });

    socket.on("message", (data) => {
      io.emit("message", data);
    });

    socket.on("disconnect", () => {
      try {
        const snapshot = Array.from(rooms.values());
        for (const room of snapshot) {
          const hasRacer = room.racers.some((r) => r.socketId === socket.id);
          if (hasRacer) {
            handleRacerLeave(io, socket, room.roomId);
          }
        }
        console.log(socket.id, "Disconnected");
      } catch (err) {
        console.error("disconnect failed:", err);
      }
    });
  });
}

process.on("uncaughtException", (err) => console.error("uncaughtException:", err));
process.on("unhandledRejection", (err) => console.error("unhandledRejection:", err));

module.exports = initSocket;
module.exports.handleRacerLeave = handleRacerLeave;