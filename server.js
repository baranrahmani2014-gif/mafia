const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const accounts = require('./accounts');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

const MAFIA = ['پدرخوانده', 'ساول گودمن', 'مافیای ساده'];
const NIGHT = ['مافیا', 'دکتر', 'کارآگاه', 'لئون'];
const DESC = {
  'پدرخوانده': 'رئیس مافیا؛ استعلام کارآگاه او را شهروند نشان می‌دهد.',
  'ساول گودمن': 'مافیا؛ یک بار می‌تواند با تأیید گرداننده یک بازیکن را بخرد.',
  'مافیای ساده': 'عضو تیم مافیا. شب‌ها همراه بقیه هدف را انتخاب می‌کنید.',
  'دکتر': 'هر شب یک نفر را نجات می‌دهد؛ یک بار می‌تواند خودش را نجات دهد.',
  'کارآگاه': 'هر شب از هویت یک نفر استعلام می‌گیرد.',
  'لئون': 'حرفه‌ای؛ یک بار در کل بازی شلیک می‌کند. اگر شهروند را بزند خودش می‌میرد.',
  'رویین‌تن': 'یک بار از شلیک شبانه جان سالم به در می‌برد.',
  'شهردار': 'یک بار می‌تواند اعدام روز را لغو کند.',
  'شهروند ساده': 'با بحث و رأی‌گیری مافیا را پیدا کنید.'
};

const tables = new Map();
const clients = new Map();

function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function groupOf(role) {
  return MAFIA.includes(role) ? 'مافیا' : role;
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

function mafiaCount(table) {
  return alivePlayers(table).filter((p) => MAFIA.includes(p.role)).length;
}

function winnerOf(table) {
  if (table.phase !== 'playing') return '';
  const alive = alivePlayers(table);
  const mf = mafiaCount(table);
  if (mf === 0) return 'شهروندان برنده شدند';
  if (mf >= alive.length - mf) return 'مافیا برنده شد';
  return '';
}

function mafiaSeats(n) {
  if (n <= 5) return 1;
  if (n <= 7) return 2;
  if (n <= 9) return 3;
  if (n <= 12) return 4;
  if (n <= 15) return 5;
  if (n <= 18) return 6;
  return 7;
}

function dealRoles(players) {
  const n = players.length;
  const m = mafiaSeats(n);
  let roles = ['پدرخوانده'];
  if (m >= 2) roles.push('ساول گودمن');
  while (roles.length < m) roles.push('مافیای ساده');
  const specials = [];
  if (n >= 4) specials.push('دکتر');
  if (n >= 5) specials.push('کارآگاه');
  if (n >= 7) specials.push('لئون');
  if (n >= 8) specials.push('رویین‌تن');
  if (n >= 9) specials.push('شهردار');
  const townSlots = n - m;
  roles = roles.concat(specials.slice(0, Math.max(0, townSlots - 1)));
  while (roles.length < n) roles.push('شهروند ساده');
  if (roles.length > n) roles = roles.slice(0, n);
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [roles[i], roles[j]] = [roles[j], roles[i]];
  }
  return roles;
}

function roleSummary(roles) {
  const counts = {};
  for (const r of roles) counts[r] = (counts[r] || 0) + 1;
  return Object.keys(counts).map((r) => (counts[r] > 1 ? counts[r] + ' ' : '') + r).join('، ');
}

function beginGame(table) {
  if (table.phase === 'playing' || table.rolesLocked) return 'نقش‌ها قبلاً پخش و قفل شده‌اند.';
  if (table.players.size < 4) return 'حداقل ۴ بازیکن لازم است.';
  if (table.players.size > 20) return 'حداکثر ۲۰ بازیکن مجاز است.';
  const list = [...table.players.values()].sort((a, b) => a.joined - b.joined);
  const roles = dealRoles(list);
  list.forEach((p, i) => {
    p.role = roles[i];
    p.roleLocked = true;
    p.alive = true;
    p.target = '';
    p.vt = '';
    p.used = false;
    p.savedSelf = false;
    p.shot = false;
    p.mayorUsed = false;
    p.bought = false;
    p.hand = false;
    if (p.accountId) accounts.addGame(p.accountId);
  });
  table.phase = 'playing';
  table.rolesLocked = true;
  table.scored = false;
  table.awake = '';
  table.vote = false;
  table.inquiry = null;
  table.floor = null;
  table.composition = roleSummary(roles);
  table.announce = 'نقش‌ها پخش و قفل شد. هیچ‌کس نمی‌تواند نقش خود را عوض کند.';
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
  const mafiaWin = w.includes('مافیا');
  for (const p of table.players.values()) {
    if (!p.accountId) continue;
    const isMafia = MAFIA.includes(p.role);
    if ((mafiaWin && isMafia) || (!mafiaWin && !isMafia)) accounts.addWin(p.accountId);
  }
}

function voteTally(table) {
  const counts = {};
  for (const p of table.players.values()) {
    if (p.alive !== false && p.vt) counts[p.vt] = (counts[p.vt] || 0) + 1;
  }
  return counts;
}

function majorityTarget(table, group) {
  const counts = {};
  for (const p of table.players.values()) {
    if (p.alive !== false && groupOf(p.role) === group && p.target) {
      counts[p.target] = (counts[p.target] || 0) + 1;
    }
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
}

const SPEECH_MS = 45000;
const EXTRA_MS = 20000;

function floorActive(table) {
  return !!(table.floor && table.floor.speakerId && table.floor.endsAt > Date.now());
}

function mediaPolicy(table, viewerId) {
  const host = table.hostId === viewerId;
  const me = seated(table, viewerId);
  const playing = table.phase === 'playing';
  const night = playing && !!table.awake;
  const day = playing && !table.awake;
  const lobby = !playing;
  const myGroup = me ? groupOf(me.role) : '';
  const aliveMe = !me || me.alive !== false;
  const floorOn = day && floorActive(table);

  let canSpeak = false;
  let canShow = false;
  if (host) { canSpeak = true; canShow = true; }
  else if (me && lobby) { canSpeak = true; canShow = true; }
  else if (me && day && me.alive !== false) {
    canShow = true;
    canSpeak = !floorOn || table.floor.speakerId === me.id;
  } else if (me && night && me.alive !== false && myGroup === table.awake) {
    canSpeak = true;
    canShow = true;
  }

  const hear = {};
  const see = {};
  const mark = (id, h, s) => { if (h) hear[id] = true; if (s) see[id] = true; };

  const hearHost = host || lobby || day || night;
  const seeHost = host || lobby || day || (night && me && me.alive !== false && myGroup === table.awake);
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
      const sameCircle = groupOf(p.role) === table.awake && p.alive !== false && myGroup === table.awake;
      mark(p.id, sameCircle, sameCircle);
    }
  }
  return { canSpeak, canShow, hear, see, aliveSpectator: !!(me && playing && me.alive === false) };
}

function viewFor(table, viewerId) {
  const host = table.hostId === viewerId;
  const me = seated(table, viewerId);
  const playing = table.phase === 'playing';
  const myRole = me && me.role;
  const iAmMafia = playing && MAFIA.includes(myRole);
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
        hand: !!p.hand
      };
      if (host) {
        out.role = p.role || '';
        out.target = p.target || '';
        out.targetName = p.target && table.players.get(p.target) ? table.players.get(p.target).name : '';
        out.vt = p.vt || '';
        out.used = !!p.used;
        out.savedSelf = !!p.savedSelf;
        out.shot = !!p.shot;
        out.mayorUsed = !!p.mayorUsed;
        out.bought = !!p.bought;
      } else if (p.id === viewerId) {
        out.role = p.role || '';
        out.desc = DESC[p.role] || '';
        out.target = p.target || '';
        out.vt = p.vt || '';
        out.used = !!p.used;
        out.savedSelf = !!p.savedSelf;
        out.shot = !!p.shot;
        out.mayorUsed = !!p.mayorUsed;
        out.bought = !!p.bought;
        if (playing && p.role === 'کارآگاه' && table.inquiry && table.inquiry.detectiveId === p.id) {
          out.inquiry = table.inquiry;
        }
      } else if (iAmMafia && MAFIA.includes(p.role)) {
        out.mate = true;
        out.role = p.role;
      }
      if (table.vote) out.votes = voteTally(table)[p.id] || 0;
      return out;
    });

  const view = {
    id: table.id,
    name: table.name,
    hostId: table.hostId,
    hostName: table.hostName,
    max: table.max,
    phase: table.phase,
    awake: table.awake || '',
    announce: table.announce || '',
    vote: !!table.vote,
    created: table.created,
    winner: winnerOf(table),
    youAreHost: host,
    youAreSeated: !!me,
    autoStart: table.autoStart !== false,
    rolesLocked: !!table.rolesLocked,
    composition: host ? (table.composition || '') : '',
    hostCall: !!table.hostCall,
    hostCam: !!table.hostCam,
    hostMic: !!table.hostMic,
    floor: table.floor ? { ...table.floor, grants: table.floor.grants } : null,
    now: Date.now(),
    media: mediaPolicy(table, viewerId),
    players
  };

  if (host) {
    view.inquiry = table.inquiry || null;
    view.nightLog = table.nightLog || '';
  }
  if (me && playing && MAFIA.includes(me.role)) {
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
}

function leaveTable(client, { dropSeat } = {}) {
  if (!client.tableId) return;
  const table = tables.get(client.tableId);
  client.tableId = null;
  if (!table) return;
  const player = table.players.get(client.id);
  if (player) {
    player.online = false;
    if (dropSeat && table.phase === 'lobby' && table.hostId !== client.id) table.players.delete(client.id);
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

function resolveNight(table) {
  const kill = majorityTarget(table, 'مافیا');
  const save = majorityTarget(table, 'دکتر');
  const shot = majorityTarget(table, 'لئون');
  const leon = [...table.players.values()].find((p) => p.role === 'لئون' && p.alive !== false);
  const dead = new Set();
  const notes = [];

  if (save) {
    const doc = [...table.players.values()].find((p) => p.role === 'دکتر' && p.alive !== false);
    if (doc && save === doc.id) doc.savedSelf = true;
  }

  if (kill && kill !== save) {
    const victim = table.players.get(kill);
    if (victim && victim.role === 'رویین‌تن' && !victim.used) {
      victim.used = true;
      notes.push(victim.name + ' با رویین‌تنی از حمله جان سالم به در برد');
    } else if (victim) {
      dead.add(kill);
    }
  }

  if (shot && leon && !leon.shot) {
    leon.shot = true;
    const target = table.players.get(shot);
    if (target) {
      if (MAFIA.includes(target.role) && target.role !== 'پدرخوانده') dead.add(shot);
      else dead.add(leon.id);
    }
  }

  for (const p of table.players.values()) p.target = '';
  const names = [];
  for (const id of dead) {
    const p = table.players.get(id);
    if (p) {
      p.alive = false;
      names.push(p.name);
    }
  }
  table.awake = '';
  table.vote = false;
  table.inquiry = null;
  table.floor = null;
  for (const p of table.players.values()) if (p.alive === false) p.hand = false;
  table.announce = names.length ? 'امشب کشته شد: ' + names.join('، ') : 'امشب کسی کشته نشد';
  if (notes.length) table.announce += ' — ' + notes.join('؛ ');
  table.nightLog = table.announce;
}

function executeVote(table) {
  const counts = voteTally(table);
  const ranked = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  let msg = 'تساوی یا بدون رأی؛ کسی اعدام نشد';
  if (ranked.length && (ranked.length === 1 || counts[ranked[0]] > counts[ranked[1]])) {
    const victim = table.players.get(ranked[0]);
    if (victim) {
      victim.alive = false;
      msg = 'اعدام شد: ' + victim.name;
    }
  }
  for (const p of table.players.values()) p.vt = '';
  table.vote = false;
  table.announce = msg;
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
      nightLog: '',
      floor: null,
      hostCall: false,
      hostCam: false,
      hostMic: false,
      autoStart: msg.autoStart !== false,
      rolesLocked: false,
      scored: false,
      composition: '',
      created: Date.now(),
      players: new Map()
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
    if (table.hostId !== client.id) {
      const err = sit(client, table);
      if (err && !table.players.has(client.id) && table.phase === 'lobby') {
        send(client.ws, { t: 'error', message: err });
      } else maybeAutoStart(table);
    }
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
    const role = NIGHT.includes(msg.role) ? msg.role : '';
    for (const p of table.players.values()) {
      if (role && groupOf(p.role) === role) p.target = '';
    }
    table.awake = role;
    table.vote = false;
    table.floor = null;
    for (const p of table.players.values()) p.hand = false;
    table.announce = role ? role + ' بیدار است' : 'شهر به خواب رفته است';
    broadcastTable(table);
    return;
  }

  if (msg.t === 'target' && me && table.phase === 'playing' && me.alive !== false && table.awake) {
    if (groupOf(me.role) !== table.awake) return;
    const target = table.players.get(msg.playerId);
    if (!target || target.alive === false) return;
    if (me.role === 'دکتر' && target.id === me.id && me.savedSelf) {
      return send(client.ws, { t: 'error', message: 'دکتر فقط یک بار می‌تواند خودش را نجات دهد.' });
    }
    if (me.role === 'لئون' && me.shot) {
      return send(client.ws, { t: 'error', message: 'لئون فقط یک بار در کل بازی شلیک می‌کند.' });
    }
    me.target = target.id;
    if (me.role === 'کارآگاه') {
      const shown = target.role === 'پدرخوانده' ? 'شهروند' : MAFIA.includes(target.role) ? 'مافیا' : 'شهروند';
      table.inquiry = { detectiveId: me.id, targetId: target.id, targetName: target.name, result: shown };
    }
    broadcastTable(table);
    return;
  }

  if (msg.t === 'resolveNight' && host && table.phase === 'playing') {
    resolveNight(table);
    noteWinner(table);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'startVote' && host && table.phase === 'playing') {
    for (const p of table.players.values()) p.vt = '';
    table.vote = true;
    table.awake = '';
    table.floor = null;
    table.announce = 'رأی‌گیری روز شروع شد';
    broadcastTable(table);
    return;
  }

  if (msg.t === 'vote' && me && table.vote && me.alive !== false) {
    const target = table.players.get(msg.playerId);
    if (!target || target.alive === false) return;
    me.vt = target.id;
    broadcastTable(table);
    return;
  }

  if (msg.t === 'execute' && host && table.vote) {
    executeVote(table);
    noteWinner(table);
    broadcastTable(table);
    return;
  }

  if (msg.t === 'mayor' && me && me.role === 'شهردار' && !me.mayorUsed && table.phase === 'playing') {
    me.mayorUsed = true;
    table.vote = false;
    for (const p of table.players.values()) p.vt = '';
    table.announce = 'شهردار اعدام امروز را لغو کرد';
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
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server: srv });
wss.on('connection', (ws) => {
  const client = { ws, id: uid('u'), name: '', tableId: null, user: null, token: '' };
  clients.set(ws, client);
  send(ws, { t: 'hello', id: client.id, urls: lanUrls() });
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

srv.listen(PORT, '0.0.0.0', () => {
  console.log('Mafia server: http://localhost:' + PORT);
  for (const url of lanUrls()) console.log('Network: ' + url);
});
