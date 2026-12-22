const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const accounts = require('./accounts');
const { ROLES, SETUPS, dealForCount, compositionSummary, setupPreview, validateCustom, roleById } = require('./roles');
const {
  isMafia,
  winnerOf,
  resolveNight,
  voteTally,
  nightGroupsPresent,
  playerInGroup,
  mediaGroupLabel,
  aliveList
} = require('./gameLogic');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const TABLES_FILE = path.join(DATA_DIR, 'tables.json');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};
const NIGHT_STEP_MS = 12000;

const tables = new Map();
const clients = new Map();

function roleCatalog() {
  return Object.values(ROLES).map((r) => ({
    id: r.id,
    name: r.name,
    team: r.team,
    description: r.description,
    phase: r.phase
  }));
}

function clearNightAuto(table) {
  if (!table) return;
  if (table.nightAutoTimer) {
    clearTimeout(table.nightAutoTimer);
    table.nightAutoTimer = null;
  }
  table.nightAuto = false;
}

function advanceNightWake(table) {
  const groups = nightGroupsPresent(table);
  if (!groups.length) {
    table.awake = '';
    table.announce = 'نقشی برای بیدار شدن در شب باقی نمانده است';
    return 'empty';
  }
  if (!table.awake) {
    table.awake = groups[0].id;
    table.announce = mediaGroupLabel(table.awake) + ' بیدار است';
    return 'awake';
  }
  const idx = groups.findIndex((g) => g.id === table.awake);
  if (idx < 0 || idx >= groups.length - 1) {
    table.awake = '';
    table.announce = 'همه نقش‌های شب بیدار شدند. نتیجه شب را اعلام کنید.';
    return 'done';
  }
  table.awake = groups[idx + 1].id;
  table.announce = mediaGroupLabel(table.awake) + ' بیدار است';
  return 'awake';
}

function scheduleNightAuto(table) {
  if (!table || !table.nightAuto) return;
  if (table.nightAutoTimer) clearTimeout(table.nightAutoTimer);
  table.nightAutoTimer = setTimeout(() => {
    if (!tables.has(table.id) || table.phase !== 'playing' || !table.nightAuto) return;
    const result = advanceNightWake(table);
    if (result === 'awake') runBots(table);
    broadcastTable(table);
    persistSoon();
    if (result === 'awake') scheduleNightAuto(table);
    else table.nightAuto = false;
  }, NIGHT_STEP_MS);
}

function serializeTable(table) {
  return {
    id: table.id,
    name: table.name,
    max: table.max,
    hostId: table.hostId,
    hostName: table.hostName,
    phase: table.phase,
    awake: table.awake || '',
    announce: table.announce || '',
    vote: !!table.vote,
    inquiry: table.inquiry || null,
    reporterResult: table.reporterResult || null,
    nightLog: table.nightLog || '',
    hostNotes: table.hostNotes || '',
    floor: null,
    autoStart: table.autoStart !== false,
    rolesLocked: !!table.rolesLocked,
    scored: !!table.scored,
    jokerWin: !!table.jokerWin,
    composition: table.composition || '',
    customRoles: table.customRoles || null,
    pendingLynch: table.pendingLynch || null,
    defense: table.defense || null,
    lastMafiaTarget: table.lastMafiaTarget || '',
    startedAt: table.startedAt || 0,
    nightHistory: table.nightHistory || [],
    chat: (table.chat || []).slice(-40),
    stats: table.stats || null,
    created: table.created,
    players: [...table.players.values()].map((p) => ({
      ...p,
      online: false,
      call: false,
      cam: false,
      mic: false,
      hand: false
    })),
    spectators: table.spectators ? [...table.spectators.values()] : []
  };
}

function hydrateTable(raw) {
  const table = { ...raw };
  table.players = new Map((raw.players || []).map((p) => [p.id, { ...p }]));
  table.spectators = new Map((raw.spectators || []).map((s) => [s.id, s]));
  table.hostCall = false;
  table.hostCam = false;
  table.hostMic = false;
  table.hostOnline = false;
  table.floor = null;
  table.nightAuto = false;
  table.nightAutoTimer = null;
  table.voteTimer = null;
  table.defenseTimer = null;
  table.forgeInquiry = null;
  table.chat = table.chat || [];
  table.nightHistory = table.nightHistory || [];
  return table;
}

let persistTimer = null;
function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(saveTables, 800);
}

function saveTables() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const list = [...tables.values()].map(serializeTable);
    fs.writeFileSync(TABLES_FILE, JSON.stringify(list, null, 2));
  } catch (e) {}
}

function loadTables() {
  try {
    if (!fs.existsSync(TABLES_FILE)) return;
    const list = JSON.parse(fs.readFileSync(TABLES_FILE, 'utf8'));
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (!raw || !raw.id || !raw.name) continue;
      tables.set(raw.id, hydrateTable(raw));
    }
  } catch (e) {}
}

function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function lanUrls() {
  const urls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) urls.push('http://' + net.address + ':' + PORT);
    }
  }
  return urls;
}

function publicTables() {
  return [...tables.values()]
    .map((t) => ({
      id: t.id,
      name: t.name,
      hostName: t.hostName,
      max: t.max,
      phase: t.phase,
      count: t.players.size,
      created: t.created,
      open: t.phase === 'lobby' && t.players.size < t.max
    }))
    .sort((a, b) => b.created - a.created);
}

function findTableByName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return null;
  for (const t of tables.values()) {
    if (t.name.trim().toLowerCase() === n) return t;
  }
  return null;
}

function seated(table, id) {
  return table.players.get(id) || null;
}

function alivePlayers(table) {
  return [...table.players.values()].filter((p) => p.alive !== false);
}

function resetPlayerFlags(p) {
  p.roleLocked = true;
  p.alive = true;
  p.target = '';
  p.vt = '';
  p.hand = false;
  p.savedSelf = false;
  p.armorUsed = false;
  p.silenced = false;
  p.poisoned = false;
  p.poisonTicks = 0;
  p.poisonUsed = false;
  p.sniperUsed = false;
  p.negotiateUsed = false;
  p.forgeUsed = false;
  p.reporterUsed = false;
  p.judgeUsed = false;
  p.lastHealId = '';
  p.lastGuardId = '';
  p.lastSilenceId = '';
  p.willText = '';
  p.willPending = '';
}

function beginGame(table) {
  if (table.phase === 'playing' || table.rolesLocked) return 'نقش‌ها قبلاً پخش و قفل شده‌اند.';
  if (table.players.size < 4) return 'حداقل ۴ بازیکن لازم است.';
  if (table.players.size > 20) return 'حداکثر ۲۰ بازیکن مجاز است.';
  clearNightAuto(table);
  const list = [...table.players.values()].sort((a, b) => a.joined - b.joined);
  const n = list.length;
  if (table.customRoles && table.customRoles.length && table.customRoles.length !== n) {
    return 'ترکیب سفارشی ' + table.customRoles.length + ' نقش دارد ولی ' + n + ' بازیکن نشسته‌اند. ترکیب را اصلاح کنید یا به پیش‌فرض برگردید.';
  }
  const custom = table.customRoles && table.customRoles.length === n ? table.customRoles : null;
  const err = custom ? validateCustom(custom) : '';
  if (err) return err;
  let roleIds;
  try { roleIds = dealForCount(n, custom); } catch (e) { return 'ترکیب نقش برای این تعداد تعریف نشده است.'; }
  list.forEach((p, i) => {
    const def = roleById(roleIds[i]);
    p.roleId = roleIds[i];
    p.role = def.name;
    p.desc = def.description;
    p.team = def.team;
    resetPlayerFlags(p);
    if (p.accountId) accounts.addGame(p.accountId);
  });
  table.phase = 'playing';
  table.rolesLocked = true;
  table.scored = false;
  table.jokerWin = false;
  table.awake = '';
  table.vote = false;
  table.inquiry = null;
  table.reporterResult = null;
  table.floor = null;
  table.pendingLynch = null;
  table.defense = null;
  table.lastMafiaTarget = '';
  table.startedAt = Date.now();
  table.stats = null;
  table.nightHistory = [];
  table.chat = table.chat || [];
  table.lastPollSnapshot = null;
  table.voteEndsAt = 0;
  clearVoteTimer(table);
  clearDefenseTimer(table);
  table.composition = compositionSummary(roleIds);
  table.announce = 'نقش‌ها پخش و قفل شد. هر کس فقط نقش خودش را می‌بیند.';
  pushChat(table, { id: uid('c'), scope: 'system', name: 'سیستم', text: table.announce, at: Date.now() });
  return '';
}

function maybeAutoStart(table) {
  if (table.phase !== 'lobby') return;
  if (table.autoStart === false) return;
  if (table.players.size >= table.max && table.players.size >= 4) beginGame(table);
}

function noteWinner(table) {
  const w = winnerOf(table);
  if (!w || table.scored) return;
  table.scored = true;
  table.stats = buildGameStats(table);
  const mafiaWin = w.includes('مافیا');
  const jokerWin = w.includes('جوکر');
  const serialWin = w.includes('قاتل');
  for (const p of table.players.values()) {
    if (!p.accountId) continue;
    if (jokerWin && p.roleId === 'joker') accounts.addWin(p.accountId);
    else if (serialWin && p.roleId === 'serialKiller') accounts.addWin(p.accountId);
    else if (mafiaWin && isMafia(p)) accounts.addWin(p.accountId);
    else if (!mafiaWin && !jokerWin && !serialWin && p.team === 'town') accounts.addWin(p.accountId);
  }
  pushChat(table, { id: uid('c'), scope: 'system', name: 'سیستم', text: 'پایان بازی: ' + w, at: Date.now() });
}

const SPEECH_MS = 45000;
const EXTRA_MS = 20000;
const POLL_MS = 45000;
const DEFENSE_MS = 30000;
const BOT_NAMES = ['آریا', 'نیما', 'سارا', 'کیان', 'هستی', 'رادین', 'مهرسا', 'پویا', 'یسنا', 'آرمین', 'باران', 'کسری'];

function floorActive(table) {
  return !!(table.floor && table.floor.speakerId && table.floor.endsAt > Date.now());
}

function clearVoteTimer(table) {
  if (!table) return;
  if (table.voteTimer) {
    clearTimeout(table.voteTimer);
    table.voteTimer = null;
  }
}

function clearDefenseTimer(table) {
  if (!table) return;
  if (table.defenseTimer) {
    clearTimeout(table.defenseTimer);
    table.defenseTimer = null;
  }
}

function pushChat(table, entry) {
  table.chat = table.chat || [];
  table.chat.push(entry);
  if (table.chat.length > 100) table.chat = table.chat.slice(-100);
}

function chatVisibleTo(table, clientId, msg) {
  if (table.hostId === clientId) return true;
  if (msg.scope === 'system') return true;
  const me = seated(table, clientId);
  const spec = (table.spectators || new Map()).get(clientId);
  if (msg.scope === 'day') {
    if (spec) return true;
    if (!me) return false;
    if (table.phase !== 'playing') return true;
    if (table.awake) return false;
    return true;
  }
  if (msg.scope === 'night') {
    if (!me || me.alive === false) return false;
    return !!(table.awake && playerInGroup(me, table.awake));
  }
  return !!me || !!spec;
}

function broadcastChat(table, entry) {
  for (const c of clients.values()) {
    if (c.tableId !== table.id) continue;
    if (!chatVisibleTo(table, c.id, entry)) continue;
    send(c.ws, { t: 'chat', msg: entry });
  }
}

function buildGameStats(table) {
  const alive = [...table.players.values()];
  const durationMs = table.startedAt ? (Date.now() - table.startedAt) : 0;
  const reveal = alive.map((p) => ({
    name: p.name,
    role: p.role || '',
    team: p.team || '',
    alive: p.alive !== false,
    bot: !!p.bot
  }));
  let correctTownVotes = 0;
  let townVoters = 0;
  if (table.lastPollSnapshot) {
    for (const v of table.lastPollSnapshot) {
      const voter = table.players.get(v.voterId);
      const target = table.players.get(v.targetId);
      if (!voter || voter.team !== 'town') continue;
      townVoters++;
      if (target && (target.team === 'mafia' || target.roleId === 'serialKiller' || target.roleId === 'joker')) correctTownVotes++;
    }
  }
  return {
    winner: winnerOf(table) || table.announce || '',
    durationMs,
    durationLabel: Math.floor(durationMs / 60000) + ' دقیقه و ' + Math.floor((durationMs % 60000) / 1000) + ' ثانیه',
    reveal,
    nightCount: (table.nightHistory || []).length,
    townVoteAccuracy: townVoters ? Math.round((correctTownVotes * 100) / townVoters) : null,
    correctTownVotes,
    townVoters
  };
}

function closePollToResult(table) {
  clearVoteTimer(table);
  if (!table.vote || table.pendingLynch) return;
  const counts = voteTally(table);
  const ranked = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  table.lastPollSnapshot = [...table.players.values()]
    .filter((p) => p.alive !== false && p.vt)
    .map((p) => ({ voterId: p.id, targetId: p.vt }));
  if (!ranked.length || (ranked.length > 1 && counts[ranked[0]] <= counts[ranked[1]])) {
    table.vote = false;
    table.pendingLynch = null;
    table.defense = null;
    table.voteEndsAt = 0;
    table.announce = 'نظرسنجی بدون نتیجه تمام شد (تساوی یا بدون رأی).';
    pushChat(table, { id: uid('c'), scope: 'system', name: 'سیستم', text: table.announce, at: Date.now() });
    broadcastTable(table);
    return;
  }
  const victim = table.players.get(ranked[0]);
  if (!victim) return;
  table.vote = false;
  table.pendingLynch = { id: victim.id, name: victim.name, votes: counts[ranked[0]] };
  table.voteEndsAt = 0;
  startDefense(table, victim);
  table.announce = 'نتیجه نظرسنجی: ' + victim.name + ' (' + counts[ranked[0]] + ' رأی). وقت دفاع ۳۰ ثانیه.';
  pushChat(table, { id: uid('c'), scope: 'system', name: 'سیستم', text: table.announce, at: Date.now() });
  broadcastTable(table);
}

function startDefense(table, victim) {
  clearDefenseTimer(table);
  const endsAt = Date.now() + DEFENSE_MS;
  table.defense = { id: victim.id, name: victim.name, endsAt };
  table.floor = {
    speakerId: victim.id,
    speakerName: victim.name,
    endsAt,
    startedAt: Date.now(),
    grants: {},
    extraCount: 0,
    defense: true
  };
  table.defenseTimer = setTimeout(() => {
    if (!tables.has(table.id) || !table.pendingLynch) return;
    table.announce = 'وقت دفاع ' + victim.name + ' تمام شد. گرداننده می‌تواند اعدام را تأیید کند.';
    broadcastTable(table);
  }, DEFENSE_MS);
}

function schedulePollTimer(table) {
  clearVoteTimer(table);
  table.voteEndsAt = Date.now() + POLL_MS;
  table.voteTimer = setTimeout(() => {
    if (!tables.has(table.id) || !table.vote) return;
    closePollToResult(table);
  }, POLL_MS);
}

function runBots(table) {
  if (!table || table.phase !== 'playing') return;
  const alive = [...table.players.values()].filter((p) => p.bot && p.alive !== false);
  if (!alive.length) return;
  if (table.vote) {
    for (const bot of alive) {
      if (bot.vt) continue;
      const targets = alivePlayers(table).filter((p) => p.id !== bot.id);
      if (!targets.length) continue;
      bot.vt = targets[Math.floor(Math.random() * targets.length)].id;
    }
  }
  if (table.awake) {
    for (const bot of alive) {
      if (!playerInGroup(bot, table.awake) || bot.target) continue;
      let targets = alivePlayers(table).filter((p) => p.id !== bot.id);
      if (bot.roleId === 'mafiaDoctor') targets = targets.filter(isMafia);
      if (bot.roleId === 'negotiator') targets = targets.filter((p) => p.roleId === 'citizen');
      if (bot.roleId === 'forger') targets = targets.filter(isMafia);
      if (!targets.length) continue;
      bot.target = targets[Math.floor(Math.random() * targets.length)].id;
    }
  }
}

function addBots(table, count) {
  const need = Math.max(0, Math.min(count, table.max - table.players.size));
  const used = new Set([...table.players.values()].map((p) => p.name));
  let added = 0;
  for (let i = 0; i < BOT_NAMES.length && added < need; i++) {
    const name = 'ربات ' + BOT_NAMES[i];
    if (used.has(name)) continue;
    const id = uid('bot');
    table.players.set(id, {
      id,
      name,
      joined: Date.now() + added,
      alive: true,
      online: true,
      bot: true,
      role: '',
      roleId: '',
      team: '',
      desc: '',
      target: '',
      vt: '',
      hand: false,
      cam: false,
      mic: false,
      call: false,
      accountId: ''
    });
    used.add(name);
    added++;
  }
  return added;
}

function mediaPolicy(table, viewerId) {
  const host = table.hostId === viewerId;
  const me = seated(table, viewerId);
  const spectator = !!(table.spectators && table.spectators.get(viewerId));
  const playing = table.phase === 'playing';
  const night = playing && !!table.awake;
  const day = playing && !table.awake;
  const lobby = !playing;
  const floorOn = day && floorActive(table);
  const inAwake = !!(me && table.awake && playerInGroup(me, table.awake));

  let canSpeak = false;
  let canShow = false;
  if (host) { canSpeak = true; canShow = true; }
  else if (spectator) { canSpeak = false; canShow = false; }
  else if (me && lobby) { canSpeak = true; canShow = true; }
  else if (me && day && me.alive !== false) {
    canShow = true;
    canSpeak = (!floorOn || table.floor.speakerId === me.id) && !me.silenced;
  } else if (me && night && me.alive !== false && inAwake) {
    canSpeak = true;
    canShow = true;
  }

  const hear = {};
  const see = {};
  const mark = (id, h, s) => { if (h) hear[id] = true; if (s) see[id] = true; };

  const hearHost = host || lobby || day || night || (spectator && day);
  const seeHost = host || lobby || day || (night && inAwake) || (spectator && day);
  mark(table.hostId, hearHost, seeHost);

  for (const p of table.players.values()) {
    if (p.id === viewerId) {
      mark(p.id, true, true);
      continue;
    }
    if (host) {
      mark(p.id, true, true);
      continue;
    }
    if (lobby) {
      mark(p.id, true, true);
      continue;
    }
    if (spectator) {
      const living = p.alive !== false;
      mark(p.id, day && living, day && living);
      continue;
    }
    if (day) {
      const living = p.alive !== false;
      mark(p.id, living, living || p.id === viewerId);
      continue;
    }
    if (night) {
      if (!me || me.alive === false) {
        mark(p.id, false, false);
        continue;
      }
      const same = playerInGroup(p, table.awake) && p.alive !== false && inAwake;
      mark(p.id, same, same);
    }
  }
  return {
    canSpeak,
    canShow,
    hear,
    see,
    aliveSpectator: !!(me && playing && me.alive === false),
    spectator
  };
}

function viewFor(table, viewerId) {
  const host = table.hostId === viewerId;
  const me = seated(table, viewerId);
  const playing = table.phase === 'playing';
  const iAmMafia = !!(me && playing && isMafia(me));
  const players = [...table.players.values()]
    .sort((a, b) => a.joined - b.joined)
    .map((p) => {
      const out = {
        id: p.id,
        name: p.name,
        joined: p.joined,
        alive: p.alive !== false,
        online: !!p.online,
        cam: !!p.cam,
        mic: !!p.mic,
        call: !!p.call,
        hand: !!p.hand,
        silenced: !!p.silenced,
        poisoned: !!(host && p.poisoned),
        bot: !!p.bot,
        voteWeight: p.roleId === 'mayor' ? 2 : 1
      };
      if (host) {
        out.role = p.role || '';
        out.roleId = p.roleId || '';
        out.team = p.team || '';
        out.target = p.target || '';
        out.targetName = p.target && table.players.get(p.target) ? table.players.get(p.target).name : '';
        out.vt = p.vt || '';
        out.armorUsed = !!p.armorUsed;
        out.judgeUsed = !!p.judgeUsed;
        out.sniperUsed = !!p.sniperUsed;
      } else if (p.id === viewerId) {
        out.role = p.role || '';
        out.roleId = p.roleId || '';
        out.team = p.team || '';
        out.desc = p.desc || (roleById(p.roleId) && roleById(p.roleId).description) || '';
        out.target = p.target || '';
        out.vt = p.vt || '';
        out.judgeUsed = !!p.judgeUsed;
        out.sniperUsed = !!p.sniperUsed;
        out.reporterUsed = !!p.reporterUsed;
        out.willPending = p.willPending || '';
        if (playing && p.roleId === 'detective' && table.inquiry && table.inquiry.detectiveId === p.id) out.inquiry = table.inquiry;
        if (playing && p.roleId === 'reporter' && table.reporterResult && table.reporterResult.reporterId === p.id) out.reporterResult = table.reporterResult;
      } else if (iAmMafia && isMafia(p)) {
        out.mate = true;
        out.role = p.role;
        out.roleId = p.roleId;
      }
      if (table.vote || table.pendingLynch) out.votes = voteTally(table)[p.id] || 0;
      if (table.vote && p.alive !== false) {
        out.hasVoted = !!p.vt;
        if (p.vt) {
          const tgt = table.players.get(p.vt);
          out.votedFor = tgt ? tgt.name : '';
          out.votedForId = p.vt;
        }
      }
      return out;
    });

  const aliveNow = players.filter((p) => p.alive);
  const votedNow = aliveNow.filter((p) => p.hasVoted);
  const weightCast = aliveNow.reduce((s, p) => s + ((p.hasVoted ? (p.voteWeight || 1) : 0)), 0);
  const poll = table.vote ? {
    open: true,
    voted: votedNow.length,
    total: aliveNow.length,
    abstain: aliveNow.length - votedNow.length,
    weightCast,
    endsAt: table.voteEndsAt || 0,
    byTarget: aliveNow
      .map((p) => ({
        id: p.id,
        name: p.name,
        votes: p.votes || 0,
        pct: weightCast ? Math.round(((p.votes || 0) * 100) / weightCast) : 0,
        voters: aliveNow.filter((v) => v.votedForId === p.id).map((v) => v.name)
      }))
      .sort((a, b) => b.votes - a.votes),
    pending: aliveNow.filter((p) => !p.hasVoted).map((p) => p.name)
  } : null;

  const specs = table.spectators ? [...table.spectators.values()] : [];
  const chatAll = table.chat || [];
  const chat = chatAll.filter((m) => chatVisibleTo(table, viewerId, m)).slice(-60);

  const view = {
    id: table.id,
    name: table.name,
    hostId: table.hostId,
    hostName: table.hostName,
    max: table.max,
    phase: table.phase,
    awake: table.awake || '',
    awakeLabel: mediaGroupLabel(table.awake || ''),
    announce: table.announce || '',
    hostNotes: table.hostNotes || '',
    vote: !!table.vote,
    poll,
    pendingLynch: table.pendingLynch || null,
    defense: table.defense || null,
    created: table.created,
    startedAt: table.startedAt || 0,
    winner: winnerOf(table),
    stats: table.stats || null,
    youAreHost: host,
    youAreSeated: !!me,
    youAreSpectator: !!(table.spectators && table.spectators.get(viewerId)),
    autoStart: table.autoStart !== false,
    rolesLocked: !!table.rolesLocked,
    composition: host ? (table.composition || '') : '',
    setupPreview: setupPreview(Math.min(20, Math.max(4, table.players.size || table.max))),
    defaultSetup: host ? (SETUPS[Math.min(20, Math.max(4, table.players.size || table.max))] || []) : [],
    customRoles: host ? (table.customRoles || null) : null,
    nightGroups: playing ? nightGroupsPresent(table) : [],
    nightAuto: !!table.nightAuto,
    roleCatalog: host && !playing ? roleCatalog() : undefined,
    hostCall: !!table.hostCall,
    hostCam: !!table.hostCam,
    hostMic: !!table.hostMic,
    floor: table.floor ? { ...table.floor, grants: table.floor.grants } : null,
    now: Date.now(),
    media: mediaPolicy(table, viewerId),
    chat,
    spectators: specs.map((s) => ({ id: s.id, name: s.name })),
    botCount: [...table.players.values()].filter((p) => p.bot).length,
    players
  };

  if (host) {
    view.inquiry = table.inquiry || null;
    view.nightLog = table.nightLog || '';
    view.nightHistory = table.nightHistory || [];
  } else if (playing && !table.awake) {
    view.nightHistory = (table.nightHistory || []).map((h) => ({ at: h.at, text: h.text, dead: h.dead }));
  }
  if (me && playing && isMafia(me)) {
    view.mates = players.filter((p) => p.mate && p.id !== viewerId).map((p) => p.name);
  }
  return view;
}

function broadcastLobby() {
  const payload = { t: 'tables', tables: publicTables(), urls: lanUrls() };
  for (const c of clients.values()) send(c.ws, payload);
}

function broadcastTable(table) {
  for (const c of clients.values()) {
    if (c.tableId === table.id) send(c.ws, { t: 'state', table: viewFor(table, c.id) });
  }
  broadcastLobby();
  persistSoon();
}

function leaveTable(client, { dropSeat } = {}) {
  if (!client.tableId) return;
  const table = tables.get(client.tableId);
  client.tableId = null;
  if (!table) return;
  if (table.spectators) table.spectators.delete(client.id);
  const player = table.players.get(client.id);
  if (player) {
    player.online = false;
    if (dropSeat && table.phase === 'lobby' && table.hostId !== client.id && !player.bot) table.players.delete(client.id);
  }
  if (table.hostId === client.id) table.hostOnline = false;
  if (table.players.size === 0 && !table.hostOnline) {
    tables.delete(table.id);
    broadcastLobby();
    return;
  }
  broadcastTable(table);
}

function attach(client, table) {
  client.tableId = table.id;
  if (table.hostId === client.id) {
    table.hostOnline = true;
    table.hostName = client.name || table.hostName;
  }
  const player = table.players.get(client.id);
  if (player) {
    player.online = true;
    player.name = client.name || player.name;
  }
}

function sit(client, table) {
  if (table.hostId === client.id) return 'گرداننده نقش بازی نمی‌کند و ناظر میز است.';
  if (!client.name) return 'اول اسمت را بنویس.';
  if (table.spectators) table.spectators.delete(client.id);
  if (table.players.has(client.id)) {
    const p = table.players.get(client.id);
    p.online = true;
    p.name = client.name;
    if (client.user) p.accountId = client.user.id;
    return '';
  }
  if (table.phase !== 'lobby') return 'بازی شروع شده و دیگر نمی‌توان نشست.';
  if (table.players.size >= table.max) return 'میز پر است.';
  if (!table.players.has(client.id)) {
    table.players.set(client.id, {
      id: client.id,
      name: client.name,
      joined: Date.now(),
      alive: true,
      online: true,
      role: '',
      target: '',
      vt: '',
      used: false,
      savedSelf: false,
      shot: false,
      mayorUsed: false,
      bought: false,
      cam: false,
      mic: false,
      call: false,
      hand: false,
      roleLocked: false,
      accountId: client.user && client.user.id
    });
  }
  return '';
}

function executeVote(table) {
  const counts = voteTally(table);
  const ranked = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  let msg = 'تساوی یا بدون رأی؛ کسی اعدام نشد';
  if (ranked.length && (ranked.length === 1 || counts[ranked[0]] > counts[ranked[1]])) {
    const victim = table.players.get(ranked[0]);
    if (victim) {
      if (victim.roleId === 'joker') {
        table.jokerWin = true;
        msg = 'جوکر با رأی روز حذف شد و برنده مستقل شد: ' + victim.name;
      } else {
        msg = 'اعدام شد: ' + victim.name;
        if (victim.roleId === 'willmaker' && victim.willPending) {
          msg += ' — وصیت: ' + victim.willPending;
        }
      }
      victim.alive = false;
    }
  }
  for (const p of table.players.values()) p.vt = '';
  table.vote = false;
  table.pendingLynch = null;
  table.defense = null;
  if (table.floor && table.floor.defense) table.floor = null;
  table.announce = msg;
  pushChat(table, { id: uid('c'), scope: 'system', name: 'سیستم', text: msg, at: Date.now() });
}

function sendAccount(client) {
  send(client.ws, { t: 'account', user: client.user || null, token: client.token || '' });
}

function handle(client, msg) {
  if (msg.t === 'hello') {
    if (msg.id) client.id = String(msg.id).slice(0, 64);
    if (msg.token) {
      const user = accounts.fromToken(msg.token);
      if (user) {
        client.user = user;
        client.token = msg.token;
        client.name = user.displayName;
      }
    }
    if (!client.name) client.name = String(msg.name || '').trim().slice(0, 20);
    send(client.ws, { t: 'hello', id: client.id, urls: lanUrls(), account: client.user || null });
    if (client.user) sendAccount(client);
    send(client.ws, { t: 'tables', tables: publicTables(), urls: lanUrls() });
    if (client.tableId && tables.has(client.tableId)) {
      attach(client, tables.get(client.tableId));
      send(client.ws, { t: 'entered', tableId: client.tableId });
      broadcastTable(tables.get(client.tableId));
    }
    return;
  }

  if (msg.t === 'register') {
    const res = accounts.register(msg.username, msg.password, msg.displayName || client.name);
    if (res.error) return send(client.ws, { t: 'error', message: res.error });
    client.user = res.user;
    client.token = res.token;
    client.name = res.user.displayName;
    sendAccount(client);
    return;
  }

  if (msg.t === 'login') {
    const res = accounts.login(msg.username, msg.password);
    if (res.error) return send(client.ws, { t: 'error', message: res.error });
    client.user = res.user;
    client.token = res.token;
    client.name = res.user.displayName;
    sendAccount(client);
    return;
  }

  if (msg.t === 'logout') {
    accounts.logout(client.token);
    client.user = null;
    client.token = '';
    sendAccount(client);
    return;
  }

  if (msg.t === 'name') {
    client.name = String(msg.name || '').trim().slice(0, 20);
    if (client.user && client.name) accounts.setDisplayName(client.user.id, client.name);
    if (client.tableId && tables.has(client.tableId)) {
      const table = tables.get(client.tableId);
      const p = table.players.get(client.id);
      if (p && client.name) p.name = client.name;
      if (table.hostId === client.id && client.name) table.hostName = client.name;
      broadcastTable(table);
    }
    return;
  }

  if (msg.t === 'create') {
    if (!client.name) return send(client.ws, { t: 'error', message: 'اول اسمت را بنویس.' });
    const name = String(msg.name || '').trim().slice(0, 30) || ('میز ' + client.name);
    if (findTableByName(name)) return send(client.ws, { t: 'error', message: 'میزی با این نام از قبل باز است. نام دیگری انتخاب کن.' });
    const max = Math.min(20, Math.max(4, Number(msg.max) || 12));
    leaveTable(client, { dropSeat: true });
    const table = {
      id: uid('t'),
      name,
      max,
      hostId: client.id,
      hostName: client.name,
      hostOnline: true,
      phase: 'lobby',
      awake: '',
      announce: '',
      vote: false,
      inquiry: null,
      reporterResult: null,
      nightLog: '',
      hostNotes: '',
      nightHistory: [],
      chat: [],
      floor: null,
      hostCall: false,
      hostCam: false,
      hostMic: false,
      autoStart: msg.autoStart !== false,
      rolesLocked: false,
      scored: false,
      jokerWin: false,
      composition: '',
      customRoles: null,
      pendingLynch: null,
      defense: null,
      lastMafiaTarget: '',
      nightAuto: false,
      nightAutoTimer: null,
      voteTimer: null,
      defenseTimer: null,
      voteEndsAt: 0,
      startedAt: 0,
      stats: null,
      created: Date.now(),
      players: new Map(),
      spectators: new Map()
    };
    tables.set(table.id, table);
    attach(client, table);
    send(client.ws, { t: 'entered', tableId: table.id });
    broadcastTable(table);
    return;
  }

  if (msg.t === 'join') {
    if (!client.name) return send(client.ws, { t: 'error', message: 'اول اسمت را بنویس.' });
    const table = msg.tableId ? tables.get(msg.tableId) : findTableByName(msg.name);
    if (!table) return send(client.ws, { t: 'error', message: 'میزی با این نام پیدا نشد.' });
    leaveTable(client, { dropSeat: false });
    attach(client, table);
    if (!table.spectators) table.spectators = new Map();
    if (msg.spectate) {
      table.players.delete(client.id);
      table.spectators.set(client.id, { id: client.id, name: client.name });
    } else if (table.hostId !== client.id) {
      table.spectators.delete(client.id);
      const err = sit(client, table);
      if (err && !table.players.has(client.id) && table.phase === 'lobby') {
        send(client.ws, { t: 'error', message: err });
      } else maybeAutoStart(table);
    }
    send(client.ws, { t: 'entered', tableId: table.id });
    broadcastTable(table);
    return;
  }

  if (msg.t === 'spectate') {
    if (!client.name) return send(client.ws, { t: 'error', message: 'اول اسمت را بنویس.' });
    const table = msg.tableId ? tables.get(msg.tableId) : findTableByName(msg.name);
    if (!table) return send(client.ws, { t: 'error', message: 'میزی با این نام پیدا نشد.' });
    leaveTable(client, { dropSeat: true });
    attach(client, table);
    if (!table.spectators) table.spectators = new Map();
    if (table.players.has(client.id) && table.hostId !== client.id) table.players.delete(client.id);
    table.spectators.set(client.id, { id: client.id, name: client.name });
    send(client.ws, { t: 'entered', tableId: table.id });
    broadcastTable(table);
    return;
  }

  if (msg.t === 'sit') {
    const table = tables.get(client.tableId);
    if (!table) return send(client.ws, { t: 'error', message: 'اول وارد یک میز شو.' });
    const err = sit(client, table);
    if (err) return send(client.ws, { t: 'error', message: err });
    maybeAutoStart(table);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'leave') {
    leaveTable(client, { dropSeat: true });
    send(client.ws, { t: 'left' });
    send(client.ws, { t: 'tables', tables: publicTables(), urls: lanUrls() });
    return;
  }

  const table = tables.get(client.tableId);
  if (!table) return;
  const host = table.hostId === client.id;
  const me = seated(table, client.id);

  if (msg.t === 'kick' && host && table.phase === 'lobby') {
    table.players.delete(msg.playerId);
    for (const c of clients.values()) {
      if (c.id === msg.playerId && c.tableId === table.id) {
        c.tableId = null;
        send(c.ws, { t: 'left' });
        send(c.ws, { t: 'error', message: 'از میز اخراج شدید.' });
      }
    }
    broadcastTable(table);
    return;
  }

  if (msg.t === 'close' && host) {
    clearNightAuto(table);
    clearVoteTimer(table);
    clearDefenseTimer(table);
    tables.delete(table.id);
    for (const c of clients.values()) {
      if (c.tableId === table.id) {
        c.tableId = null;
        send(c.ws, { t: 'left' });
        send(c.ws, { t: 'error', message: 'میز بسته شد.' });
      }
    }
    broadcastLobby();
    return;
  }

  if (msg.t === 'start' && host) {
    const err = beginGame(table);
    if (err) return send(client.ws, { t: 'error', message: err });
    broadcastTable(table);
    return;
  }

  if (msg.t === 'setRole' || msg.t === 'changeRole') {
    return send(client.ws, { t: 'error', message: 'نقش‌ها قفل است و قابل تغییر نیست.' });
  }

  if (msg.t === 'wake' && host && table.phase === 'playing') {
    clearNightAuto(table);
    const role = String(msg.role || '');
    const valid = !role || nightGroupsPresent(table).some((g) => g.id === role);
    if (!valid) return send(client.ws, { t: 'error', message: 'گروه شب نامعتبر است.' });
    for (const p of table.players.values()) {
      if (role && playerInGroup(p, role)) p.target = '';
    }
    table.awake = role;
    table.vote = false;
    table.pendingLynch = null;
    table.floor = null;
    for (const p of table.players.values()) p.hand = false;
    table.announce = role ? (mediaGroupLabel(role) + ' بیدار است') : 'شهر به خواب رفته است';
    if (role) {
      runBots(table);
      setTimeout(() => { runBots(table); broadcastTable(table); }, 800);
    }
    broadcastTable(table);
    return;
  }

  if (msg.t === 'wakeNext' && host && table.phase === 'playing') {
    clearNightAuto(table);
    table.vote = false;
    table.pendingLynch = null;
    table.floor = null;
    for (const p of table.players.values()) p.hand = false;
    advanceNightWake(table);
    if (table.awake) {
      runBots(table);
      setTimeout(() => { runBots(table); broadcastTable(table); }, 800);
    }
    broadcastTable(table);
    return;
  }

  if (msg.t === 'autoNight' && host && table.phase === 'playing') {
    clearNightAuto(table);
    table.vote = false;
    table.pendingLynch = null;
    table.floor = null;
    for (const p of table.players.values()) p.hand = false;
    table.awake = '';
    table.nightAuto = true;
    advanceNightWake(table);
    broadcastTable(table);
    scheduleNightAuto(table);
    return;
  }

  if (msg.t === 'stopAutoNight' && host) {
    clearNightAuto(table);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'target' && me && table.phase === 'playing' && me.alive !== false && table.awake) {
    if (!playerInGroup(me, table.awake)) return;
    const target = table.players.get(msg.playerId);
    if (!target || target.alive === false) return;
    if (me.roleId === 'doctor' && target.id === me.id && me.savedSelf) {
      return send(client.ws, { t: 'error', message: 'پزشک فقط یک بار می‌تواند خودش را نجات دهد.' });
    }
    if (me.roleId === 'sniper' && me.sniperUsed) {
      return send(client.ws, { t: 'error', message: 'تک‌تیرانداز فقط یک بار شلیک می‌کند.' });
    }
    if (me.roleId === 'poisoner' && me.poisonUsed) {
      return send(client.ws, { t: 'error', message: 'سم‌ساز قبلاً استفاده شده است.' });
    }
    if (me.roleId === 'reporter' && me.reporterUsed) {
      return send(client.ws, { t: 'error', message: 'خبرنگار قبلاً استفاده شده است.' });
    }
    if (me.roleId === 'negotiator' && me.negotiateUsed) {
      return send(client.ws, { t: 'error', message: 'مذاکره‌کننده قبلاً استفاده شده است.' });
    }
    if (me.roleId === 'forger' && me.forgeUsed) {
      return send(client.ws, { t: 'error', message: 'جاعل قبلاً استفاده شده است.' });
    }
    if (me.roleId === 'mafiaDoctor' && !isMafia(target)) {
      return send(client.ws, { t: 'error', message: 'دکتر مافیا فقط عضو مافیا را نجات می‌دهد.' });
    }
    if (me.roleId === 'negotiator' && target.roleId !== 'citizen') {
      return send(client.ws, { t: 'error', message: 'مذاکره‌کننده فقط شهروند ساده را می‌تواند جذب کند.' });
    }
    if (me.roleId === 'forger' && !isMafia(target)) {
      return send(client.ws, { t: 'error', message: 'جاعل فقط برای عضو مافیا کار می‌کند.' });
    }
    if (me.roleId === 'doctor' && me.lastHealId === target.id) {
      return send(client.ws, { t: 'error', message: 'پزشک نمی‌تواند دو شب متوالی یک نفر را نجات دهد.' });
    }
    if (me.roleId === 'bodyguard' && me.lastGuardId === target.id) {
      return send(client.ws, { t: 'error', message: 'محافظ نمی‌تواند دو شب متوالی از یک نفر محافظت کند.' });
    }
    if (me.roleId === 'silencer' && me.lastSilenceId === target.id) {
      return send(client.ws, { t: 'error', message: 'سایلنسر نمی‌تواند دو شب متوالی یک نفر را ساکت کند.' });
    }
    me.target = target.id;
    broadcastTable(table);
    return;
  }

  if (msg.t === 'resolveNight' && host && table.phase === 'playing') {
    clearNightAuto(table);
    resolveNight(table);
    noteWinner(table);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'startVote' && host && table.phase === 'playing') {
    clearNightAuto(table);
    clearDefenseTimer(table);
    for (const p of table.players.values()) p.vt = '';
    table.vote = true;
    table.awake = '';
    table.pendingLynch = null;
    table.defense = null;
    table.floor = null;
    table.announce = 'نظرسنجی اعدام شروع شد — ' + (POLL_MS / 1000) + ' ثانیه فرصت رأی';
    schedulePollTimer(table);
    runBots(table);
    pushChat(table, { id: uid('c'), scope: 'system', name: 'سیستم', text: table.announce, at: Date.now() });
    broadcastTable(table);
    setTimeout(() => { runBots(table); broadcastTable(table); }, 1200);
    return;
  }

  if (msg.t === 'vote' && me && table.vote && me.alive !== false) {
    if (msg.abstain || msg.clear || msg.playerId === '') {
      me.vt = '';
      broadcastTable(table);
      return;
    }
    const target = table.players.get(msg.playerId);
    if (!target || target.alive === false) return;
    if (target.id === me.id) return send(client.ws, { t: 'error', message: 'نمی‌توانی به خودت رأی بدهی.' });
    me.vt = target.id;
    broadcastTable(table);
    return;
  }

  if (msg.t === 'cancelVote' && host && (table.vote || table.pendingLynch)) {
    clearVoteTimer(table);
    clearDefenseTimer(table);
    for (const p of table.players.values()) p.vt = '';
    table.vote = false;
    table.pendingLynch = null;
    table.defense = null;
    table.voteEndsAt = 0;
    if (table.floor && table.floor.defense) table.floor = null;
    table.announce = 'نظرسنجی اعدام لغو شد';
    broadcastTable(table);
    return;
  }

  if (msg.t === 'execute' && host && (table.vote || table.pendingLynch)) {
    if (table.vote && !table.pendingLynch) {
      closePollToResult(table);
      return;
    }
    if (table.pendingLynch && table.defense && Date.now() < table.defense.endsAt && !msg.force) {
      return send(client.ws, { t: 'error', message: 'هنوز وقت دفاع تمام نشده. صبر کن یا «اعدام فوری» بزن.' });
    }
    clearDefenseTimer(table);
    table.defense = null;
    executeVote(table);
    noteWinner(table);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'judge' && me && me.roleId === 'judge' && !me.judgeUsed && table.pendingLynch) {
    me.judgeUsed = true;
    clearDefenseTimer(table);
    table.pendingLynch = null;
    table.defense = null;
    table.vote = false;
    if (table.floor && table.floor.defense) table.floor = null;
    for (const p of table.players.values()) p.vt = '';
    table.announce = 'قاضی رأی‌گیری را باطل کرد';
    pushChat(table, { id: uid('c'), scope: 'system', name: 'سیستم', text: table.announce, at: Date.now() });
    broadcastTable(table);
    return;
  }

  if (msg.t === 'chat') {
    const text = String(msg.text || '').trim().slice(0, 200);
    if (!text) return;
    const spectator = table.spectators && table.spectators.get(client.id);
    let scope = 'day';
    if (table.phase === 'playing' && table.awake) {
      if (host) scope = 'night';
      else if (me && me.alive !== false && playerInGroup(me, table.awake)) scope = 'night';
      else return send(client.ws, { t: 'error', message: 'شب فقط گروه بیدار می‌تواند در چت شب بنویسد.' });
    } else {
      scope = 'day';
      if (!host && !me && !spectator) return;
      if (me && me.alive === false) {
        /* dead can write in day chat as ghost */
      }
    }
    const entry = {
      id: uid('c'),
      scope,
      from: client.id,
      name: client.name || (me && me.name) || (spectator && spectator.name) || 'بازیکن',
      text,
      at: Date.now(),
      ghost: !!(me && me.alive === false)
    };
    pushChat(table, entry);
    broadcastChat(table, entry);
    return;
  }

  if (msg.t === 'addBots' && host && table.phase === 'lobby') {
    const n = Math.min(12, Math.max(1, Number(msg.count) || 1));
    const added = addBots(table, n);
    if (!added) return send(client.ws, { t: 'error', message: 'ظرفیت میز پر است یا ربات بیشتری نمی‌شود اضافه کرد.' });
    maybeAutoStart(table);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'clearBots' && host && table.phase === 'lobby') {
    for (const [id, p] of [...table.players.entries()]) {
      if (p.bot) table.players.delete(id);
    }
    broadcastTable(table);
    return;
  }

  if (msg.t === 'setWill' && me && me.roleId === 'willmaker' && me.alive !== false) {
    me.willPending = String(msg.text || '').trim().slice(0, 120);
    send(client.ws, { t: 'error', message: me.willPending ? 'وصیت ذخیره شد.' : 'وصیت پاک شد.' });
    return;
  }

  if (msg.t === 'setNotes' && host) {
    table.hostNotes = String(msg.text || '').slice(0, 2000);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'setComposition' && host && table.phase === 'lobby') {
    if (msg.clear) {
      table.customRoles = null;
      table.composition = '';
      broadcastTable(table);
      return;
    }
    const ids = Array.isArray(msg.roles) ? msg.roles.map(String) : [];
    const err = validateCustom(ids);
    if (err) return send(client.ws, { t: 'error', message: err });
    table.customRoles = ids;
    table.composition = compositionSummary(ids);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'toggleAlive' && host && table.phase === 'playing') {
    const p = table.players.get(msg.playerId);
    if (p) p.alive = p.alive === false;
    if (p && p.alive === false) {
      p.hand = false;
      if (table.floor && table.floor.speakerId === p.id) table.floor = null;
    }
    broadcastTable(table);
    return;
  }

  if (msg.t === 'endGame' && host) {
    clearNightAuto(table);
    clearVoteTimer(table);
    clearDefenseTimer(table);
    for (const p of table.players.values()) {
      p.role = '';
      p.roleLocked = false;
      p.alive = true;
      p.target = '';
      p.vt = '';
      p.used = false;
      p.savedSelf = false;
      p.shot = false;
      p.mayorUsed = false;
      p.bought = false;
      p.hand = false;
    }
    table.phase = 'lobby';
    table.awake = '';
    table.announce = '';
    table.vote = false;
    table.inquiry = null;
    table.floor = null;
    table.pendingLynch = null;
    table.defense = null;
    table.stats = null;
    table.voteEndsAt = 0;
    table.startedAt = 0;
    table.rolesLocked = false;
    table.scored = false;
    table.composition = '';
    broadcastTable(table);
    return;
  }

  if (msg.t === 'media') {
    if (host) {
      table.hostCall = !!msg.call;
      table.hostCam = !!msg.cam;
      table.hostMic = !!msg.mic;
    } else if (me) {
      me.call = !!msg.call;
      me.cam = !!msg.cam;
      me.mic = !!msg.mic;
    }
    broadcastTable(table);
    return;
  }

  if (msg.t === 'giveFloor' && host && table.phase === 'playing' && !table.awake) {
    const p = table.players.get(msg.playerId);
    if (!p || p.alive === false) return send(client.ws, { t: 'error', message: 'این بازیکن نمی‌تواند صحبت کند.' });
    p.hand = false;
    table.floor = {
      speakerId: p.id,
      speakerName: p.name,
      endsAt: Date.now() + SPEECH_MS,
      requested: false,
      grants: {},
      extraCount: 0
    };
    table.announce = 'نوبت صحبت: ' + p.name;
    broadcastTable(table);
    return;
  }

  if (msg.t === 'endFloor' && host) {
    table.floor = null;
    table.announce = 'بحث آزاد صبح';
    broadcastTable(table);
    return;
  }

  if (msg.t === 'raiseHand' && me && table.phase === 'playing' && !table.awake && me.alive !== false) {
    me.hand = !me.hand;
    broadcastTable(table);
    return;
  }

  if (msg.t === 'requestExtra' && table.floor && table.floor.speakerId === client.id) {
    table.floor.requested = true;
    table.announce = (table.floor.speakerName || 'ناطق') + ' وقت اضافه می‌خواهد';
    broadcastTable(table);
    return;
  }

  if (msg.t === 'grantExtra' && table.floor && table.floor.speakerId) {
    const speakerId = table.floor.speakerId;
    const canGrant = host || (me && me.alive !== false && me.id !== speakerId);
    if (!canGrant) return;
    if (!host && table.floor.grants[client.id]) {
      return send(client.ws, { t: 'error', message: 'هر نفر فقط یک بار می‌تواند وقت اضافه بدهد.' });
    }
    if (!host) table.floor.grants[client.id] = true;
    table.floor.endsAt = Math.max(table.floor.endsAt, Date.now()) + EXTRA_MS;
    table.floor.extraCount = (table.floor.extraCount || 0) + 1;
    table.floor.requested = false;
    const giver = host ? table.hostName : me.name;
    table.announce = giver + ' به ' + table.floor.speakerName + ' وقت اضافه داد';
    broadcastTable(table);
    return;
  }

  if (msg.t === 'sig') {
    for (const c of clients.values()) {
      if (c.tableId === table.id && c.id !== client.id) send(c.ws, { t: 'ev', topic: 'sig', data: msg.data });
    }
    return;
  }

  if (msg.t === 'av' && (msg.kind === 'audio' || msg.kind === 'video') && typeof msg.data === 'string') {
    if (msg.data.length > 180000) return;
    const speaking = host || (me && (
      table.phase !== 'playing'
      || (me.alive !== false && !table.awake)
      || (me.alive !== false && table.awake && playerInGroup(me, table.awake))
    ));
    if (table.phase === 'playing' && !table.awake && floorActive(table) && !host) {
      if (!me || table.floor.speakerId !== me.id) return;
    }
    if (!speaking && !(host && msg.kind === 'video')) return;
    if (table.phase === 'playing' && me && me.alive === false) return;
    for (const c of clients.values()) {
      if (c.tableId !== table.id || c.id === client.id) continue;
      const policy = mediaPolicy(table, c.id);
      if (msg.kind === 'audio' && !policy.hear[client.id]) continue;
      if (msg.kind === 'video' && !policy.see[client.id]) continue;
      send(c.ws, {
        t: 'av',
        kind: msg.kind,
        data: msg.data,
        from: client.id,
        mime: msg.mime || '',
        rate: msg.rate || 0,
      });
    }
  }
}

const srv = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = url === '/' ? '/index.html' : url;
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('not found');
    }
    const headers = { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' };
    if (/\.(js|css|html)$/i.test(full)) headers['Cache-Control'] = 'no-store';
    res.writeHead(200, headers);
    res.end(data);
  });
});

const wss = new WebSocketServer({ server: srv });
wss.on('connection', (ws) => {
  const client = { ws, id: uid('u'), name: '', tableId: null, user: null, token: '' };
  clients.set(ws, client);
  send(ws, {
    t: 'hello',
    id: client.id,
    urls: lanUrls(),
    roles: roleCatalog(),
    setups: Object.keys(SETUPS).map((n) => setupPreview(+n))
  });
  send(ws, { t: 'tables', tables: publicTables(), urls: lanUrls() });
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    try { handle(client, msg); } catch (err) {
      send(ws, { t: 'error', message: 'خطای سرور رخ داد.' });
    }
  });
  ws.on('close', () => {
    leaveTable(client, { dropSeat: false });
    clients.delete(ws);
  });
});

loadTables();
srv.listen(PORT, '0.0.0.0', () => {
  console.log('Mafia server: http://localhost:' + PORT);
  for (const url of lanUrls()) console.log('Network: ' + url);
  console.log('Tables restored: ' + tables.size);
});

process.on('SIGINT', () => { saveTables(); process.exit(0); });
process.on('SIGTERM', () => { saveTables(); process.exit(0); });
