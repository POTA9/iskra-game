"use strict";

const path = require("path");
const fs = require("fs");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number(process.env.PORT) || 3000;
const TOKEN_SECRET = process.env.TOKEN_SECRET || crypto.randomBytes(32).toString("hex");
const CORS_ORIGIN = process.env.CORS_ORIGIN || "*";
const DATABASE_URL = (process.env.DATABASE_URL || "").trim();

const DATA_DIR = path.join(__dirname, "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");

const DEFAULT_SAVE = {
  stars: 0,
  prestige: 0,
  bestTime: 0,
  bestWave: 1,
  bestKills: 0,
  pvpWins: 0,
  pvpKills: 0,
  muted: false,
  difficulty: "normal",
  skin: "cyan",
  unlockedSkins: ["cyan"],
  meta: { hp: 0, dmg: 0, spd: 0, mag: 0, xp: 0, crit: 0 }
};

function sanitizeSave(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const metaSrc = src.meta && typeof src.meta === "object" ? src.meta : {};
  const allowedSkins = ["cyan", "crimson", "gold", "violet", "emerald", "eclipse"];
  const unlocked = Array.isArray(src.unlockedSkins)
    ? [...new Set(["cyan", ...src.unlockedSkins.filter(s => allowedSkins.includes(s))])]
    : ["cyan"];
  const skin = unlocked.includes(src.skin) ? src.skin : "cyan";
  const allowedDiffs = ["normal", "veteran", "nightmare", "hell"];
  const clampInt = (v, min, max) => Math.max(min, Math.min(max, Math.floor(Number(v) || 0)));

  return {
    stars: clampInt(src.stars, 0, 9999999),
    prestige: clampInt(src.prestige, 0, 999),
    bestTime: clampInt(src.bestTime, 0, 999999),
    bestWave: clampInt(src.bestWave, 1, 99999),
    bestKills: clampInt(src.bestKills, 0, 9999999),
    pvpWins: clampInt(src.pvpWins, 0, 999999),
    pvpKills: clampInt(src.pvpKills, 0, 9999999),
    muted: Boolean(src.muted),
    difficulty: allowedDiffs.includes(src.difficulty) ? src.difficulty : "normal",
    skin,
    unlockedSkins: unlocked,
    meta: {
      hp: clampInt(metaSrc.hp, 0, 8),
      dmg: clampInt(metaSrc.dmg, 0, 8),
      spd: clampInt(metaSrc.spd, 0, 6),
      mag: clampInt(metaSrc.mag, 0, 6),
      xp: clampInt(metaSrc.xp, 0, 6),
      crit: clampInt(metaSrc.crit, 0, 6)
    }
  };
}

// === STORAGE ADAPTER (PostgreSQL if DATABASE_URL set, else JSON file) ===
let pool = null;
let jsonUsers = {};

async function initStorage() {
  if (DATABASE_URL) {
    pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false }
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        user_key VARCHAR(40) PRIMARY KEY,
        username VARCHAR(40) NOT NULL,
        password_hash TEXT NOT NULL,
        save JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    console.log("Хранилище: PostgreSQL подключен");
    return;
  }

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(USERS_FILE)) fs.writeFileSync(USERS_FILE, "{}", "utf8");
  try {
    jsonUsers = JSON.parse(fs.readFileSync(USERS_FILE, "utf8") || "{}");
  } catch (_) {
    jsonUsers = {};
  }
  console.log("Хранилище: локальный файл data/users.json (укажи DATABASE_URL для PostgreSQL)");
}

function flushJson() {
  const tmp = USERS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(jsonUsers, null, 2), "utf8");
  fs.renameSync(tmp, USERS_FILE);
}

const store = {
  async getUser(key) {
    if (pool) {
      const r = await pool.query("SELECT user_key, username, password_hash, save FROM users WHERE user_key = $1", [key]);
      if (!r.rows.length) return null;
      const row = r.rows[0];
      return { key: row.user_key, username: row.username, passwordHash: row.password_hash, save: sanitizeSave(row.save) };
    }
    const u = jsonUsers[key];
    return u ? { key, username: u.username, passwordHash: u.passwordHash, save: sanitizeSave(u.save) } : null;
  },
  async createUser(key, username, passwordHash, save) {
    const clean = sanitizeSave(save);
    if (pool) {
      await pool.query(
        "INSERT INTO users (user_key, username, password_hash, save) VALUES ($1, $2, $3, $4::jsonb)",
        [key, username, passwordHash, JSON.stringify(clean)]
      );
      return clean;
    }
    jsonUsers[key] = { username, passwordHash, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), save: clean };
    flushJson();
    return clean;
  },
  async updateSave(key, save) {
    const clean = sanitizeSave(save);
    if (pool) {
      await pool.query("UPDATE users SET save = $2::jsonb, updated_at = NOW() WHERE user_key = $1", [key, JSON.stringify(clean)]);
      return clean;
    }
    if (jsonUsers[key]) {
      jsonUsers[key].save = clean;
      jsonUsers[key].updatedAt = new Date().toISOString();
      flushJson();
    }
    return clean;
  },
  async getLeaderboard() {
    if (pool) {
      const r = await pool.query(`
        SELECT username, save FROM users
        ORDER BY
          COALESCE((save->>'prestige')::int, 0) DESC,
          COALESCE((save->>'bestWave')::int, 1) DESC,
          COALESCE((save->>'pvpWins')::int, 0) DESC,
          COALESCE((save->>'bestKills')::int, 0) DESC
        LIMIT 20
      `);
      return r.rows.map(row => ({
        username: row.username,
        prestige: row.save?.prestige || 0,
        bestWave: row.save?.bestWave || 1,
        bestKills: row.save?.bestKills || 0,
        pvpWins: row.save?.pvpWins || 0,
        pvpKills: row.save?.pvpKills || 0
      }));
    }
    return Object.values(jsonUsers)
      .map(u => ({
        username: u.username,
        prestige: u.save?.prestige || 0,
        bestWave: u.save?.bestWave || 1,
        bestKills: u.save?.bestKills || 0,
        pvpWins: u.save?.pvpWins || 0,
        pvpKills: u.save?.pvpKills || 0
      }))
      .sort((a, b) => (b.prestige - a.prestige) || (b.bestWave - a.bestWave) || (b.pvpWins - a.pvpWins) || (b.bestKills - a.bestKills))
      .slice(0, 20);
  }
};

// Password hashing with scrypt + salt
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, keyHex] = stored.split(":");
  const derived = crypto.scryptSync(String(password), salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

// Signed HMAC auth tokens
function signToken(userKey) {
  const payload = Buffer.from(JSON.stringify({ u: userKey, iat: Date.now() })).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("base64url");
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data && data.u ? data.u : null;
  } catch (_) {
    return null;
  }
}

function normalizeUsername(raw) {
  return String(raw || "").trim().toLowerCase();
}

async function authMiddleware(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const key = verifyToken(token);
    if (!key) return res.status(401).json({ error: "Необходима авторизация" });
    const user = await store.getUser(key);
    if (!user) return res.status(401).json({ error: "Пользователь не найден" });
    req.userKey = key;
    req.user = user;
    next();
  } catch (_) {
    res.status(500).json({ error: "Ошибка проверки токена" });
  }
}

// Express App
const app = express();
app.use(cors({ origin: CORS_ORIGIN === "*" ? true : CORS_ORIGIN.split(",").map(s => s.trim()) }));
app.use(express.json({ limit: "64kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    storage: pool ? "postgresql" : "json",
    playersOnline: totalOnlinePlayers(),
    rooms: rooms.size
  });
});

app.post("/api/register", async (req, res) => {
  try {
    const displayName = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const key = normalizeUsername(displayName);

    if (displayName.length < 3 || displayName.length > 20) {
      return res.status(400).json({ error: "Имя должно быть от 3 до 20 символов" });
    }
    if (!/^[a-zA-Z0-9а-яА-ЯёЁ_-]+$/.test(displayName)) {
      return res.status(400).json({ error: "Имя может содержать только буквы, цифры, _ и -" });
    }
    if (password.length < 4 || password.length > 64) {
      return res.status(400).json({ error: "Пароль должен быть от 4 символов" });
    }
    if (await store.getUser(key)) {
      return res.status(409).json({ error: "Такое имя уже занято" });
    }

    const initialSave = req.body?.save ? sanitizeSave(req.body.save) : sanitizeSave(DEFAULT_SAVE);
    await store.createUser(key, displayName, hashPassword(password), initialSave);
    const token = signToken(key);
    res.status(201).json({ token, user: { username: displayName, save: initialSave } });
  } catch (_) {
    res.status(500).json({ error: "Ошибка регистрации" });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const displayName = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const key = normalizeUsername(displayName);
    const record = await store.getUser(key);
    if (!record || !verifyPassword(password, record.passwordHash)) {
      return res.status(401).json({ error: "Неверное имя или пароль" });
    }
    const token = signToken(key);
    res.json({ token, user: { username: record.username, save: sanitizeSave(record.save) } });
  } catch (_) {
    res.status(500).json({ error: "Ошибка входа" });
  }
});

app.get("/api/me", authMiddleware, (req, res) => {
  res.json({ username: req.user.username, save: sanitizeSave(req.user.save) });
});

app.put("/api/save", authMiddleware, async (req, res) => {
  try {
    const clean = await store.updateSave(req.userKey, req.body?.save);
    res.json({ ok: true, save: clean });
  } catch (_) {
    res.status(500).json({ error: "Ошибка сохранения" });
  }
});

app.get("/api/leaderboard", async (_req, res) => {
  try {
    const leaderboard = await store.getLeaderboard();
    res.json({ leaderboard });
  } catch (_) {
    res.status(500).json({ error: "Ошибка загрузки лидеров" });
  }
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// === REAL-TIME MULTIPLAYER WEBSOCKET (/ws) ===
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
const rooms = new Map();

function totalOnlinePlayers() {
  let total = 0;
  for (const r of rooms.values()) total += r.clients.size;
  return total;
}

function getOrCreateRoom(roomId, mode) {
  const cleanId = `${mode}:${String(roomId || "default").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 20) || "default"}`;
  if (!rooms.has(cleanId)) {
    rooms.set(cleanId, { id: cleanId, mode, clients: new Map(), createdAt: Date.now() });
  }
  return rooms.get(cleanId);
}

function broadcast(room, msg, excludeId = null) {
  const raw = JSON.stringify(msg);
  for (const [id, c] of room.clients.entries()) {
    if (id === excludeId) continue;
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(raw);
  }
}

wss.on("connection", (ws) => {
  const clientId = crypto.randomBytes(6).toString("hex");
  let currentRoom = null;

  ws.on("message", (buf) => {
    let msg;
    try { msg = JSON.parse(String(buf)); } catch (_) { return; }

    if (msg.type === "join") {
      if (currentRoom) {
        currentRoom.clients.delete(clientId);
        broadcast(currentRoom, { type: "peer_leave", id: clientId });
      }
      const mode = msg.mode === "coop" ? "coop" : "ffa";
      currentRoom = getOrCreateRoom(msg.room, mode);
      const playerInfo = {
        id: clientId,
        name: String(msg.name || "Игрок").slice(0, 20),
        skin: String(msg.skin || "cyan"),
        prestige: Math.max(0, Math.floor(Number(msg.prestige) || 0)),
        x: 0, y: 0, hp: 100, maxHp: 100, kills: 0, alive: true, ws
      };
      currentRoom.clients.set(clientId, playerInfo);

      const peers = [];
      for (const [id, c] of currentRoom.clients.entries()) {
        if (id === clientId) continue;
        peers.push({ id, name: c.name, skin: c.skin, prestige: c.prestige, x: c.x, y: c.y, hp: c.hp, maxHp: c.maxHp, kills: c.kills, alive: c.alive });
      }
      ws.send(JSON.stringify({ type: "joined", id: clientId, room: currentRoom.id, mode, peers }));
      broadcast(currentRoom, { type: "peer_join", peer: { id: clientId, name: playerInfo.name, skin: playerInfo.skin, prestige: playerInfo.prestige, x: 0, y: 0, hp: 100, maxHp: 100, kills: 0, alive: true } }, clientId);
      return;
    }

    if (!currentRoom) return;
    const me = currentRoom.clients.get(clientId);
    if (!me) return;

    if (msg.type === "state") {
      me.x = Number(msg.x) || 0; me.y = Number(msg.y) || 0;
      me.hp = Number(msg.hp) || 0; me.maxHp = Number(msg.maxHp) || 100;
      me.kills = Number(msg.kills) || 0; me.alive = msg.alive !== false;
      broadcast(currentRoom, { type: "peer_state", id: clientId, x: me.x, y: me.y, hp: me.hp, maxHp: me.maxHp, kills: me.kills, alive: me.alive }, clientId);
    } else if (msg.type === "shoot") {
      broadcast(currentRoom, { type: "peer_shoot", id: clientId, x: Number(msg.x) || 0, y: Number(msg.y) || 0, vx: Number(msg.vx) || 0, vy: Number(msg.vy) || 0, dmg: Number(msg.dmg) || 15, color: String(msg.color || "#38f9d7") }, clientId);
    } else if (msg.type === "hit") {
      const target = currentRoom.clients.get(String(msg.targetId || ""));
      if (target && target.ws.readyState === WebSocket.OPEN) {
        target.ws.send(JSON.stringify({ type: "damaged", fromId: clientId, fromName: me.name, dmg: Number(msg.dmg) || 12 }));
      }
    } else if (msg.type === "kill") {
      broadcast(currentRoom, { type: "kill_feed", killer: String(msg.killer || me.name), victim: String(msg.victim || "Игрок") });
    }
  });

  ws.on("close", () => {
    if (currentRoom) {
      currentRoom.clients.delete(clientId);
      broadcast(currentRoom, { type: "peer_leave", id: clientId });
      if (currentRoom.clients.size === 0) rooms.delete(currentRoom.id);
    }
  });
});

initStorage()
  .then(() => {
    server.listen(PORT, () => console.log(`ИСКРА сервер запущен: http://localhost:${PORT}`));
  })
  .catch((err) => {
    console.error("Ошибка инициализации хранилища:", err);
    process.exit(1);
  });
