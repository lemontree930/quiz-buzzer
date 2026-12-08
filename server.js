import express from "express";
import http from "http";
import { Server } from "socket.io";
import crypto from "crypto";

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });
const PORT = process.env.PORT || 3000;
const ADMIN_PIN = process.env.ADMIN_PIN || "2580";

app.use(express.static("public"));
app.get("/health", (_req, res) => res.json({ ok: true }));

const rooms = new Map();
const makeCode = () => crypto.randomBytes(3).toString("hex").toUpperCase();

function publicState(room) {
  return {
    code: room.code,
    status: room.status,
    round: room.round,
    participants: [...room.participants.values()].map(p => ({ id: p.id, name: p.name, connected: p.connected, buzzed: p.buzzed })),
    results: room.results.slice(0, 3)
  };
}
function broadcast(room) {
  io.to(room.code).emit("state", publicState(room));
}
function validAdmin(socket, code) {
  return socket.data.admin === true && socket.data.roomCode === code && rooms.has(code);
}

io.on("connection", socket => {
  socket.on("admin:login", ({ pin }, cb = () => {}) => {
    if (String(pin) !== ADMIN_PIN) return cb({ ok: false, error: "PIN이 올바르지 않습니다." });
    socket.data.admin = true;
    cb({ ok: true });
  });

  socket.on("admin:create", (_payload, cb = () => {}) => {
    if (!socket.data.admin) return cb({ ok: false, error: "먼저 관리자 PIN으로 로그인하세요." });
    let code;
    do { code = makeCode(); } while (rooms.has(code));
    const room = { code, status: "waiting", round: 1, participants: new Map(), results: [] };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    cb({ ok: true, state: publicState(room) });
  });

  socket.on("admin:resume", ({ code }, cb = () => {}) => {
    if (!socket.data.admin || !rooms.has(code)) return cb({ ok: false, error: "방을 찾을 수 없습니다." });
    socket.data.roomCode = code;
    socket.join(code);
    cb({ ok: true, state: publicState(rooms.get(code)) });
  });

  socket.on("admin:start", ({ code }, cb = () => {}) => {
    if (!validAdmin(socket, code)) return cb({ ok: false, error: "관리자 권한이 없습니다." });
    const room = rooms.get(code);
    room.status = "active";
    room.results = [];
    for (const p of room.participants.values()) p.buzzed = false;
    broadcast(room);
    cb({ ok: true });
  });

  socket.on("admin:reset", ({ code }, cb = () => {}) => {
    if (!validAdmin(socket, code)) return cb({ ok: false, error: "관리자 권한이 없습니다." });
    const room = rooms.get(code);
    room.status = "waiting";
    room.round += 1;
    room.results = [];
    for (const p of room.participants.values()) p.buzzed = false;
    broadcast(room);
    cb({ ok: true });
  });

  socket.on("participant:join", ({ code, name }, cb = () => {}) => {
    const room = rooms.get(String(code || "").toUpperCase());
    const cleanName = String(name || "").trim().slice(0, 20);
    if (!room) return cb({ ok: false, error: "방을 찾을 수 없습니다. 진행자에게 QR코드를 다시 요청하세요." });
    if (!cleanName) return cb({ ok: false, error: "이름을 입력해 주세요." });
    const id = socket.id;
    const participant = { id, name: cleanName, connected: true, buzzed: false };
    room.participants.set(id, participant);
    socket.data.roomCode = room.code;
    socket.data.participantId = id;
    socket.join(room.code);
    cb({ ok: true, state: publicState(room), id });
    broadcast(room);
  });

  socket.on("participant:buzz", ({ code }, cb = () => {}) => {
    const room = rooms.get(String(code || "").toUpperCase());
    const p = room?.participants.get(socket.data.participantId);
    if (!room || !p || socket.data.roomCode !== room.code) return cb({ ok: false, error: "참가자 연결을 확인해 주세요." });
    if (room.status !== "active") return cb({ ok: false, error: "아직 부저가 시작되지 않았습니다." });
    if (p.buzzed) return cb({ ok: false, error: "이미 입력했습니다." });
    if (room.results.length >= 3) return cb({ ok: false, error: "상위 3명이 결정되었습니다." });
    p.buzzed = true;
    const place = room.results.length + 1;
    room.results.push({ id: p.id, name: p.name, place, receivedAt: Date.now() });
    broadcast(room);
    cb({ ok: true, place });
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    const p = room?.participants.get(socket.data.participantId);
    if (p) { p.connected = false; broadcast(room); }
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`Quiz buzzer listening on ${PORT}`));
