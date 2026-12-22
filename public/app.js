const $ = (s) => document.getElementById(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TARGET_PROMPTS = {
  mafia: 'چه کسی را هدف می‌گیرید؟',
  doctor: 'چه کسی را نجات می‌دهی؟',
  bodyguard: 'از چه کسی محافظت می‌کنی؟',
  detective: 'از چه کسی استعلام می‌گیری؟',
  mafiaDoctor: 'کدام عضو مافیا را نجات می‌دهی؟',
  silencer: 'چه کسی را ساکت می‌کنی؟',
  poisoner: 'چه کسی را مسموم می‌کنی؟',
  negotiator: 'کدام شهروند ساده را جذب می‌کنی؟',
  forger: 'استعلام کدام مافیا جعل شود؟',
  reporter: 'آیا این نفر شب قبل هدف مافیا بوده؟',
  sniper: 'به چه کسی شلیک می‌کنی؟',
  serialKiller: 'چه کسی را حذف می‌کنی؟'
};

let ws, queue = [], reconnectTimer;
let me = { id: '', name: '' };
let account = null, token = '';
let tables = [], table = null, urls = [];
let roleCatalog = [];
let setupPreviews = [];
let compositionDraft = null; // null = follow server; array = host is editing
let toastTimer, tickTimer;
let inCall = false, wantCam = true, wantMic = true, media = null, peers = {};
let micMeter = null, micRaf = 0;
let relayRecorder = null, relayVideoTimer = 0, relayCanvas = null;
let relayAudioLoop = 0, relayAudioStop = false;
let pcmSendCtx = null, pcmProcessor = null, pcmSource = null, pcmSilent = null;
let sfxOn = true;
let lastFxKey = '';
let chatDraft = '';
const remoteAudio = {};
const relayAudioQueue = {};
const pcmPlay = {}; // fromId -> { nextTime }
let audioUnlockCtx = null;
const PCM_TARGET_RATE = 16000;
try { sfxOn = localStorage.getItem('mf_sfx') !== '0'; } catch (e) {}
const ICE_SERVERS = [
  { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];

try { me.name = localStorage.getItem('mf_name') || ''; } catch (e) {}
try { me.id = sessionStorage.getItem('mf_uid') || ''; } catch (e) {}
try { token = localStorage.getItem('mf_token') || ''; } catch (e) {}
$('nm').value = me.name;

for (let i = 4; i <= 20; i++) {
  const o = document.createElement('option');
  o.value = i;
  o.textContent = 'حداکثر ' + i + ' نفر';
  if (i === 12) o.selected = true;
  $('tm').appendChild(o);
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hide');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hide'), 2800);
}

function syncSfxBtn() {
  const b = $('sfxBtn');
  if (b) b.textContent = sfxOn ? 'صدا روشن' : 'صدا خاموش';
}

function playSfx(kind) {
  if (!sfxOn) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!playSfx.ctx) playSfx.ctx = new Ctx();
    const ctx = playSfx.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g);
    g.connect(ctx.destination);
    const now = ctx.currentTime;
    const map = {
      night: [180, 0.08, 0.22],
      day: [420, 0.06, 0.18],
      vote: [520, 0.05, 0.12],
      hang: [140, 0.12, 0.35],
      win: [660, 0.08, 0.28],
      chat: [880, 0.03, 0.06]
    };
    const [freq, attack, dur] = map[kind] || map.chat;
    o.frequency.value = freq;
    o.type = kind === 'hang' ? 'triangle' : 'sine';
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.08, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    o.start(now);
    o.stop(now + dur + 0.02);
  } catch (e) {}
}

function maybePlayStateSfx(prev, next) {
  if (!next) return;
  const key = [
    next.phase,
    next.awake || '',
    next.vote ? 'v' : '',
    next.pendingLynch ? next.pendingLynch.id : '',
    next.winner || ''
  ].join('|');
  if (key === lastFxKey) return;
  const was = lastFxKey;
  lastFxKey = key;
  if (!was) return;
  if (next.winner) return playSfx('win');
  if (next.pendingLynch && !(prev && prev.pendingLynch)) return playSfx('hang');
  if (next.vote && !(prev && prev.vote)) return playSfx('vote');
  if (next.awake && !(prev && prev.awake)) return playSfx('night');
  if (!next.awake && prev && prev.awake) return playSfx('day');
}

function inviteUrl(name) {
  const u = new URL(location.href);
  u.searchParams.set('table', name || '');
  return u.toString();
}

function fmtLeft(endsAt, now) {
  const ms = Math.max(0, (endsAt || 0) - (now || Date.now()));
  const s = Math.ceil(ms / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function setConn(ok) {
  $('conn').textContent = ok ? 'متصل' : 'قطع شده؛ تلاش دوباره…';
  $('conn').className = 'pill ' + (ok ? 'ok' : 'bad');
  if (!ok && /netlify\.app|netlify\.com/i.test(location.host)) {
    toast('این سایت روی Netlify بالا نمی‌آید. باید روی Render با npm start دیپلوی شود.');
  }
}

function saveName() {
  me.name = $('nm').value.trim();
  try { localStorage.setItem('mf_name', me.name); } catch (e) {}
  $('who').textContent = me.name || 'مهمان';
  if (ws && ws.readyState === 1) send({ t: 'name', name: me.name });
}

function nameOk() {
  saveName();
  if (!me.name) {
    toast('اول اسمت را بنویس.');
    $('nm').focus();
    return false;
  }
  return true;
}

function send(obj) {
  const raw = JSON.stringify(obj);
  if (ws && ws.readyState === 1) ws.send(raw);
  else queue.push(raw);
}

function publishMedia() {
  send({ t: 'media', call: inCall, cam: !!(inCall && wantCam), mic: !!(inCall && wantMic) });
}

function connect() {
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onopen = () => {
    setConn(true);
    send({ t: 'hello', id: me.id, name: me.name, token });
    queue.forEach((m) => ws.send(m));
    queue = [];
    try {
      const params = new URLSearchParams(location.search);
      const qTable = params.get('table');
      if (qTable && me.name) {
        $('jt').value = qTable;
        send({ t: 'join', name: qTable });
      } else {
        const saved = sessionStorage.getItem('mf_table');
        if (saved && me.name) send({ t: 'join', tableId: saved });
      }
    } catch (e) {}
  };
  ws.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.t === 'hello') {
      me.id = msg.id;
      try { sessionStorage.setItem('mf_uid', me.id); } catch (err) {}
      urls = msg.urls || urls;
      if (Array.isArray(msg.roles)) roleCatalog = msg.roles;
      if (Array.isArray(msg.setups)) setupPreviews = msg.setups;
      if (msg.account) setAccount(msg.account, token);
      else if (token && !msg.account) setAccount(null, '');
      renderNet();
    } else if (msg.t === 'account') {
      setAccount(msg.user, msg.token);
    } else if (msg.t === 'tables') {
      tables = msg.tables || [];
      urls = msg.urls || urls;
      renderNet();
      if (!table) renderTables();
    } else if (msg.t === 'entered') {
      try { sessionStorage.setItem('mf_table', msg.tableId); } catch (e) {}
      showRoom();
    } else if (msg.t === 'state') {
      const prev = table;
      table = msg.table;
      maybePlayStateSfx(prev, table);
      try { sessionStorage.setItem('mf_table', table.id); } catch (e) {}
      document.body.classList.toggle('night', !!(table.phase === 'playing' && table.awake));
      document.body.classList.toggle('day-phase', !!(table.phase === 'playing' && !table.awake));
      showRoom();
      renderRoom();
      renderStage();
      applyMedia();
    } else if (msg.t === 'chat') {
      if (!table) return;
      table.chat = table.chat || [];
      if (!table.chat.some((m) => m.id === msg.msg.id)) table.chat.push(msg.msg);
      playSfx('chat');
      renderRoom();
    } else if (msg.t === 'left') {
      table = null;
      compositionDraft = null;
      lastFxKey = '';
      try { sessionStorage.removeItem('mf_table'); } catch (e) {}
      mediaOff();
      $('stage').innerHTML = '';
      document.body.classList.remove('night', 'day-phase');
      $('room').classList.add('hide');
      $('lobby').classList.remove('hide');
      renderTables();
    } else if (msg.t === 'error') {
      toast(msg.message || 'خطایی رخ داد.');
    } else if (msg.t === 'av') {
      onRelayPacket(msg);
    } else if (msg.t === 'ev' && msg.topic === 'sig') {
      onSignal(msg.data);
    }
  };
  ws.onclose = () => {
    setConn(false);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 1200);
  };
}

function setAccount(user, tok) {
  account = user || null;
  if (tok) {
    token = tok;
    try { localStorage.setItem('mf_token', token); } catch (e) {}
  }
  if (!account) {
    token = '';
    try { localStorage.removeItem('mf_token'); } catch (e) {}
  }
  if (account) {
    me.name = account.displayName;
    $('nm').value = me.name;
    try { localStorage.setItem('mf_name', me.name); } catch (e) {}
    $('who').textContent = account.username;
    $('authGuest').classList.add('hide');
    $('authIn').classList.remove('hide');
    $('logoutBtn').classList.remove('hide');
    $('acctInfo').textContent = 'وارد شده‌اید: ' + account.displayName + ' (@' + account.username + ') · بازی‌ها: ' + (account.games || 0) + ' · برد: ' + (account.wins || 0);
  } else {
    $('who').textContent = me.name || 'مهمان';
    $('authGuest').classList.remove('hide');
    $('authIn').classList.add('hide');
    $('logoutBtn').classList.add('hide');
  }
}

function renderNet() {
  const hint = $('netHint');
  const secureNote = mediaSecure()
    ? '<div style="margin-top:8px;color:var(--ok)">آدرس فعلی امن است؛ وب‌کم و صدا باید کار کند.</div>'
    : '<div class="ghost-banner" style="margin-top:10px">برای وب‌کم/میکروفون لینک https تانل Cloudflare را باز کنید. آدرس‌های http مثل ۱۹۲.۱۶۸ توسط مرورگر مسدود می‌شوند.</div>';
  if (!urls.length) {
    hint.innerHTML = 'برای ورود از دستگاه دیگر از لینک https تانل استفاده کنید.' + secureNote;
    return;
  }
  hint.innerHTML = 'فقط برای شبکهٔ خانگی (بدون وب‌کم): ' + urls.map((u) => '<b>' + esc(u) + '</b>').join(' یا ') +
    '<br>برای وب‌کم و اینترنت: لینک https تانل Cloudflare را بدهید.' + secureNote;
}

function showRoom() {
  $('lobby').classList.add('hide');
  $('room').classList.remove('hide');
}

function hue(name) {
  let h = 0;
  for (const c of name || '?') h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function avatar(name) {
  return `<span class="av" style="background:hsl(${hue(name)} 48% 38%)">${esc([...(name || '?')][0] || '?')}</span>`;
}

function renderTables() {
  const el = $('tables');
  if (!tables.length) {
    el.innerHTML = '<div class="card muted">هنوز میزی باز نیست. اولین میز را بسازید یا نام میز را از گرداننده بگیرید.</div>';
    return;
  }
  el.innerHTML = tables.map((t) => `
    <div class="table-item">
      <div>
        <b>${esc(t.name)}</b>
        <div class="muted">گرداننده: ${esc(t.hostName)} · ${t.count} از ${t.max} نفر · ظرفیت ۴ تا ۲۰ · ${t.open ? 'پذیرش بازیکن' : 'بسته یا در حال بازی'}</div>
      </div>
      <div class="row" style="flex:0">
        <span class="badge ${t.phase === 'playing' ? 'live' : ''}">${t.phase === 'playing' ? 'در حال بازی' : 'میز ' + t.max + ' نفره'}</span>
        <button data-join="${esc(t.id)}" ${t.phase === 'playing' && t.count >= t.max ? 'disabled' : ''}>ورود با نام میز</button>
      </div>
    </div>`).join('');
  el.querySelectorAll('[data-join]').forEach((b) => {
    b.onclick = () => {
      if (!nameOk()) return;
      send({ t: 'join', tableId: b.dataset.join });
    };
  });
}

function remainMs() {
  if (!table || !table.floor || !table.floor.endsAt) return 0;
  return Math.max(0, table.floor.endsAt - Date.now());
}

function fmtTime(ms) {
  const s = Math.ceil(ms / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function seats() {
  if (!table) return [];
  const list = [{
    id: table.hostId,
    name: table.hostName,
    host: true,
    alive: true,
    call: table.hostCall,
    cam: table.hostCam,
    mic: table.hostMic,
    online: true
  }];
  return list.concat(table.players.map((p) => ({ ...p, host: false })));
}

function renderStage() {
  if (!table) return;
  const stage = $('stage');
  const ids = new Set();
  const speakerId = table.floor && remainMs() > 0 ? table.floor.speakerId : '';
  const policy = table.media || { hear: {}, see: {} };
  for (const p of seats()) {
    ids.add(p.id);
    let tile = stage.querySelector(`[data-pid="${CSS.escape(p.id)}"]`);
    if (!tile) {
      tile = document.createElement('div');
      tile.className = 'tile';
      tile.dataset.pid = p.id;
      tile.innerHTML = `<video playsinline autoplay muted></video>
        <img class="relay-cam" alt="">
        <div class="sleep-label">شهر خواب است</div>
        <div class="tile-meta"><span class="tile-name"></span><span class="tile-flags"></span></div>`;
      stage.appendChild(tile);
    }
    const video = tile.querySelector('video');
    const img = tile.querySelector('.relay-cam');
    video.muted = true;
    video.volume = 0;
    tile.classList.toggle('me', p.id === me.id);
    tile.classList.toggle('speak', speakerId === p.id);
    tile.classList.toggle('dead', !p.host && table.phase === 'playing' && p.alive === false);
    const canSee = !!policy.see[p.id];
    tile.classList.toggle('sleep', table.phase === 'playing' && !!table.awake && !canSee);
    tile.classList.toggle('hidden-cam', !canSee && !(table.phase === 'playing' && table.awake));
    tile.querySelector('.tile-name').textContent = p.name + (p.host ? ' · گرداننده' : '') + (p.id === me.id ? ' (شما)' : '');
    const flags = [];
    if (!p.host && table.phase === 'playing' && p.alive === false) flags.push('روح');
    if (p.hand) flags.push('دست');
    if (p.call && p.cam && canSee) flags.push('دوربین');
    if (p.call && p.mic && policy.hear[p.id]) flags.push('صدا');
    if (speakerId === p.id) flags.push('صحبت');
    tile.querySelector('.tile-flags').innerHTML = flags.map((f) => `<span class="badge">${esc(f)}</span>`).join('');
    if (p.id === me.id && media) {
      const vt = media.getVideoTracks()[0];
      if (vt) {
        const cur = video.srcObject && video.srcObject.getVideoTracks()[0];
        if (cur !== vt) video.srcObject = new MediaStream([vt]);
        video.style.display = 'block';
        img.style.display = 'none';
      }
    } else if (peerHasLiveVideo(peers[p.id]) || (peers[p.id] && peers[p.id].stream && peers[p.id].stream.getVideoTracks().length)) {
      const vt = peers[p.id].stream.getVideoTracks()[0];
      const cur = video.srcObject && video.srcObject.getVideoTracks()[0];
      if (vt && cur !== vt) video.srcObject = new MediaStream([vt]);
      video.style.display = 'block';
      img.style.display = 'none';
    } else if (img.dataset.hasFrame === '1') {
      video.style.display = 'none';
      img.style.display = 'block';
    }
    video.style.visibility = canSee ? 'visible' : 'hidden';
    img.style.visibility = canSee ? 'visible' : 'hidden';
  }
  [...stage.children].forEach((el) => {
    if (!ids.has(el.dataset.pid)) el.remove();
  });
}

function iAmAwake(mine) {
  if (!table || !mine || !table.awake) return false;
  const groups = table.nightGroups || [];
  // سرور فقط به کسانی که در گروه بیدارند canSpeak/canShow می‌دهد؛ نقش خود بازیکن را با awake چک می‌کنیم
  if (mine.team === 'mafia' && table.awake === 'mafia') return true;
  return mine.roleId === table.awake;
}

function targetPrompt(awakeId, roleId) {
  return TARGET_PROMPTS[awakeId] || TARGET_PROMPTS[roleId] || 'چه کسی را هدف می‌گیری؟';
}

function getCompositionDraft() {
  if (compositionDraft) return compositionDraft;
  if (table.customRoles && table.customRoles.length) return table.customRoles.slice();
  return (table.defaultSetup || []).slice();
}

function renderCompositionEditor() {
  const catalog = table.roleCatalog || roleCatalog;
  if (!catalog.length) return '<p class="muted">فهرست نقش‌ها هنوز نیامده است.</p>';
  const n = Math.max(4, table.players.length || table.max);
  const draft = getCompositionDraft();
  const counts = {};
  for (const id of draft) counts[id] = (counts[id] || 0) + 1;
  let html = `<div class="card"><h2>ترکیب نقش‌ها</h2>
    <p class="muted">کلیک = اضافه · راست‌کلیک = کم. تعداد نقش‌ها باید با بازیکن‌های نشسته‌شده یکی باشد (پیش‌نویس: ${draft.length} · نشسته: ${table.players.length} · ظرفیت: ${table.max}).</p>
    <div class="muted" style="margin-bottom:8px">پیش‌نویس: ${esc((() => {
      const c = {};
      for (const id of draft) {
        const r = catalog.find((x) => x.id === id);
        const name = r ? r.name : id;
        c[name] = (c[name] || 0) + 1;
      }
      return Object.keys(c).map((k) => (c[k] > 1 ? c[k] + '× ' : '') + k).join('، ') || 'خالی';
    })())}</div>
    <div class="choice-grid">`;
  for (const r of catalog) {
    const cnt = counts[r.id] || 0;
    html += `<button type="button" class="ghost small" data-role-add="${esc(r.id)}" title="${esc(r.description)}">${esc(r.name)}${cnt ? ' · ' + cnt : ''}</button>`;
  }
  html += `</div>
    <div class="choice-grid" style="margin-top:10px">
      <button id="compDefault" class="ghost">ترکیب پیش‌فرض ${n} نفر</button>
      <button id="compClear" class="ghost">پاک کردن</button>
      <button id="compSave" class="wine">ذخیره ترکیب</button>
      <button id="compUseServerDefault" class="ghost">بازگشت به پیش‌فرض سرور</button>
    </div></div>`;
  return html;
}

function renderRoom() {
  if (!table) return;
  $('rt').textContent = table.name;
  $('shareName').textContent = table.name;
  $('rmeta').textContent = 'گرداننده: ' + table.hostName + ' · ' + table.players.length + ' از ' + table.max + ' نفر';
  const host = table.youAreHost;
  const mine = table.players.find((p) => p.id === me.id);
  const playing = table.phase === 'playing';
  const alive = table.players.filter((p) => p.alive);
  const night = playing && !!table.awake;
  document.body.classList.toggle('night', night);

  let html = '';
  if (table.youAreSpectator) {
    html += `<div class="ghost-banner">حالت تماشاگر: نقش ندارید، رأی نمی‌دهید، شب‌های مخفی را نمی‌شنوید؛ فقط روز و آمار عمومی را می‌بینید.</div>`;
  }
  if (mine && playing && mine.alive === false) {
    html += `<div class="ghost-banner">شما روح هستید. بقیهٔ بازی را می‌بینید، اما حرف نمی‌زنید و رأی نمی‌دهید. شب جلسهٔ مخفی را نمی‌شنوید.</div>`;
  }
  if (mine && playing && mine.silenced && !night) {
    html += `<div class="ghost-banner">امروز ساکت هستید و نمی‌توانید صحبت کنید.</div>`;
  }
  if (playing) {
    const left = remainMs();
    html += `<div class="phase ${night ? 'night' : 'day'} phase-anim">${night ? ('شب' + (table.awakeLabel ? ' · ' + esc(table.awakeLabel) : '')) : 'روز'}
      ${table.announce ? `<div class="sub">${esc(table.announce)}</div>` : ''}
      ${table.floor && !night ? `<div class="sub">${table.floor.defense ? 'دفاع' : 'ناطق'}: ${esc(table.floor.speakerName || '')} · <span id="speechTimer" class="timer">${fmtTime(left)}</span></div>` : ''}
      ${table.winner ? `<div class="win">${esc(table.winner)}</div>` : ''}
    </div>`;
  } else {
    html += `<div class="card muted">نام این میز را به بازیکن‌ها بدهید یا لینک دعوت را بفرستید. از ۴ تا ${table.max} نفر. با شروع بازی نقش‌ها قفل می‌شوند.${table.autoStart ? ' با پر شدن میز نقش‌ها خودکار پخش می‌شوند.' : ''}</div>`;
  }
  if (table.stats && table.winner) {
    const st = table.stats;
    html += `<div class="card stats-card"><h2>آمار پایان بازی</h2>
      <p class="muted">${esc(st.winner)} · مدت: ${esc(st.durationLabel)} · شب‌ها: ${st.nightCount}</p>
      ${st.townVoteAccuracy != null ? `<p class="muted">دقت رأی شهروندان در آخرین نظرسنجی: ${st.townVoteAccuracy}٪ (${st.correctTownVotes} از ${st.townVoters})</p>` : ''}
      <div class="players">` + (st.reveal || []).map((p) => `
        <div class="player ${p.alive ? '' : 'dead'}">
          <div class="who">${avatar(p.name)}<div><b>${esc(p.name)}</b>${p.bot ? ' · ربات' : ''}
            <div class="muted">${esc(p.role)} · ${esc(p.team)} · ${p.alive ? 'زنده' : 'حذف‌شده'}</div></div></div>
        </div>`).join('') + `</div></div>`;
  }

  html += '<div class="layout"><div>';

  if (mine && playing && mine.role) {
    const mafia = mine.team === 'mafia';
    html += `<div class="role-card ${mafia ? 'mafia' : ''}">
      <div class="kicker">${mine.alive === false ? 'نقش شما (روح ناظر)' : 'نقش مخفی شما — قفل‌شده'}</div>
      <div class="role-name">${esc(mine.role)}</div>
      <div class="muted">${esc(mine.desc || '')}</div>
      ${table.mates && table.mates.length ? `<div class="muted">هم‌تیمی‌ها: ${table.mates.map(esc).join('، ')}</div>` : ''}
      <div class="muted">${mine.alive ? 'زنده‌اید' : 'روح ناظر'} ${mine.silenced ? '· ساکت' : ''}${mine.roleId === 'mayor' ? ' · رأی شما دو رأی است' : ''}</div>
      ${mine.inquiry ? `<div class="muted">استعلام ${esc(mine.inquiry.targetName)}: ${esc(mine.inquiry.result)}</div>` : ''}
      ${mine.reporterResult ? `<div class="muted">خبرنگار درباره ${esc(mine.reporterResult.targetName)}: ${esc(mine.reporterResult.answer)}</div>` : ''}
    </div>`;
    if (mine.roleId === 'willmaker' && mine.alive) {
      html += `<div class="card"><h2>وصیت</h2>
        <p class="muted">اگر با رأی روز حذف شوید این متن برای همه خوانده می‌شود.</p>
        <div class="field"><input id="willText" maxlength="120" value="${esc(mine.willPending || '')}" placeholder="پیام کوتاه وصیت"></div>
        <button id="saveWill" class="wine">ذخیره وصیت</button></div>`;
    }
  } else if (host && playing) {
    html += `<div class="role-card"><div class="kicker">نمای گرداننده</div><div class="role-name">ناظر میز</div>
      <div class="muted">صوت و تصویر همه را می‌شنوید و می‌بینید؛ از جمله جلسهٔ شب مافیا.</div>
      ${table.composition ? `<div class="muted">ترکیب این دست: ${esc(table.composition)}</div>` : ''}
      ${table.inquiry ? `<div class="muted">استعلام کارآگاه از ${esc(table.inquiry.targetName)}: ${esc(table.inquiry.result)}</div>` : ''}
      ${table.nightLog ? `<div class="muted">آخرین شب: ${esc(table.nightLog)}</div>` : ''}
    </div>`;
  }

  if (playing && !night) {
    html += `<div class="card"><h2>صحبت صبح</h2>
      <p class="muted">در روز همهٔ زنده‌ها همدیگر را می‌بینند و می‌شنوند. اگر گرداننده نوبت بدهد، فقط ناطق میکروفون دارد.</p>`;
    if (table.floor) {
      html += `<div class="muted">وقت باقی‌مانده: <b id="speechTimer2">${fmtTime(remainMs())}</b> · وقت اضافه: ${table.floor.extraCount || 0}</div>`;
      if (host) html += `<div class="choice-grid" style="margin-top:8px"><button id="grantExtra" class="wine">وقت اضافه +۲۰ثانیه</button><button id="endFloor" class="ghost">بحث آزاد</button></div>`;
      else if (mine && mine.alive && table.floor.speakerId === me.id) html += `<div class="choice-grid" style="margin-top:8px"><button id="requestExtra" class="wine">درخواست وقت اضافه</button></div>`;
      else if (mine && mine.alive && table.floor.speakerId !== me.id && !mine.silenced) html += `<div class="choice-grid" style="margin-top:8px"><button id="grantExtra" ${table.floor.grants && table.floor.grants[me.id] ? 'disabled' : ''}>وقت اضافه به ${esc(table.floor.speakerName)}</button></div>`;
    } else if (host) {
      html += `<p class="muted">برای دفاع یا نطق، نوبت را به یک بازیکن بدهید.</p>`;
    } else if (mine && mine.alive && !mine.silenced) {
      html += `<button id="raiseHand" class="${mine.hand ? 'wine' : 'ghost'}">${mine.hand ? 'دست پایین' : 'دست بلند کن'}</button>`;
    }
    if (host && !table.vote && !table.pendingLynch) {
      html += `<div class="choice-grid" style="margin-top:12px"><button id="voteStart" class="wine">شروع نظرسنجی اعدام</button></div>
        <p class="muted">وقتی شهر روی یک نفر شک دارد، نظرسنجی را باز کنید تا همه رأی بدهند.</p>`;
    }
    html += `</div>`;
  } else if (playing && table.awake === 'mafia' && (host || (mine && mine.alive && mine.team === 'mafia'))) {
    html += `<div class="card"><h2>جلسهٔ شب مافیا</h2><p class="muted">فقط اعضای مافیا و گرداننده همدیگر را می‌شنوند.</p></div>`;
  }

  if (table.pendingLynch) {
    const defLeft = table.defense ? fmtLeft(table.defense.endsAt, table.now) : '';
    html += `<div class="card poll-card"><h2>نتیجه نظرسنجی · دفاع</h2>
      <p class="muted">بیشترین رأی: <b>${esc(table.pendingLynch.name)}</b> با ${table.pendingLynch.votes} رأی.
      ${table.defense ? ` وقت دفاع باقی‌مانده: <b id="defenseTimer">${defLeft}</b>.` : ' وقت دفاع تمام شده.'}</p>`;
    if (mine && mine.roleId === 'judge' && mine.alive && !mine.judgeUsed) {
      html += `<button id="judgeVeto" class="wine">قاضی: ابطال این نظرسنجی</button>`;
    }
    if (host) html += `<div class="choice-grid" style="margin-top:8px">
      <button id="exec" class="wine">تأیید اعدام</button>
      <button id="execForce" class="ghost">اعدام فوری</button>
      <button id="cancelVote" class="ghost">لغو</button>
    </div>`;
    html += `</div>`;
  }

  if (table.vote && table.poll) {
    const poll = table.poll;
    const lead = poll.byTarget[0];
    html += `<div class="card poll-card">
      <h2>نظرسنجی اعدام</h2>
      <p class="muted">چه کسی امروز از شهر حذف شود؟ بعد از تایمر یا با بستن گرداننده، نفر پیشتاز وقت دفاع می‌گیرد.</p>
      <div class="poll-meta">
        <span>زمان: <b id="pollTimer">${fmtLeft(poll.endsAt, table.now)}</b></span>
        <span>رأی داده‌اند: <b>${poll.voted}</b> از <b>${poll.total}</b></span>
        <span>بدون رأی: <b>${poll.abstain}</b></span>
        ${lead && lead.votes ? `<span>پیشتاز: <b>${esc(lead.name)}</b> (${lead.votes} · ${lead.pct}٪)</span>` : '<span>هنوز رأیی ثبت نشده</span>'}
      </div>`;
    if (mine && mine.alive) {
      html += `<div class="choice-grid" style="margin-bottom:10px">
        <button id="abstainVote" class="ghost small ${!mine.vt ? 'wine' : ''}">بدون رأی / انصراف</button>
      </div>`;
    }
    html += poll.byTarget.map((row) => {
      const p = alive.find((x) => x.id === row.id);
      const isMine = mine && mine.vt === row.id;
      return `<div class="vote-row poll-row ${isMine ? 'picked' : ''}">
        <div class="who">${avatar(row.name)}
          <div>
            <span>${esc(row.name)}${p && p.voteWeight === 2 ? ' · شهردار' : ''}</span>
            ${row.voters && row.voters.length ? `<div class="muted poll-voters">${row.voters.map(esc).join('، ')}</div>` : ''}
          </div>
        </div>
        <div class="poll-score">
          <div class="bar"><i style="width:${row.pct}%"></i></div>
          <b>${row.votes}</b>
          <span class="muted">${row.pct}٪</span>
        </div>
        <div class="row" style="flex:0">
          ${mine && mine.alive && row.id !== me.id
            ? `<button class="small ${isMine ? 'wine' : 'ghost'}" data-vote="${esc(row.id)}">${isMine ? 'رأی شما' : 'رأی به حذف'}</button>`
            : ''}
        </div>
      </div>`;
    }).join('');
    if (poll.pending && poll.pending.length) {
      html += `<p class="muted" style="margin-top:10px">هنوز رأی نداده‌اند: ${poll.pending.map(esc).join('، ')}</p>`;
    }
    if (host) {
      html += `<div class="choice-grid" style="margin-top:12px">
        <button id="exec" class="wine">بستن نظرسنجی و اعلام نتیجه</button>
        <button id="cancelVote" class="ghost">لغو نظرسنجی</button>
      </div>`;
    }
    html += `</div>`;
  }

  if (playing && host) {
    const groups = table.nightGroups || [];
    html += `<div class="card"><h2>بیدار کردن نقش‌ها</h2>
      <p class="muted">می‌توانید دستی بیدار کنید، «گروه بعدی» بزنید، یا شب خودکار (حدود ۱۲ثانیه برای هر گروه).</p>
      <div class="choice-grid">` +
      groups.map((g) => `<button class="${table.awake === g.id ? 'wine' : 'ghost'}" data-wake="${esc(g.id)}">${esc(g.label)}</button>`).join('') +
      `<button class="${table.awake ? 'ghost' : 'wine'}" data-wake="">همه بخوابند</button>
      <button id="wakeNext" class="ghost">گروه بعدی</button>
      ${table.nightAuto ? '<button id="stopAutoNight" class="wine">توقف شب خودکار</button>' : '<button id="autoNight" class="ghost">شب خودکار</button>'}
      </div></div>`;
  } else if (playing && mine && mine.alive && iAmAwake(mine)) {
    const q = targetPrompt(table.awake, mine.roleId);
    html += `<div class="card"><h2>نوبت توست</h2><p class="muted">${esc(q)}</p><div class="choice-grid">` +
      alive.map((p) => `<button class="${mine.target === p.id ? 'wine' : 'ghost'}" data-target="${esc(p.id)}">${esc(p.name)}${mine.target === p.id ? ' ✓' : ''}</button>`).join('') +
      `</div></div>`;
  } else if (playing && mine && table.awake && mine.alive) {
    html += `<div class="card muted">شب است و نقش شما خواب است. تصویر و صدای جلسهٔ بیدارها به شما نمی‌رسد.</div>`;
  } else if (playing && mine && !mine.alive && table.awake) {
    html += `<div class="card muted">شب است. به‌عنوان روح جلسهٔ مخفی را نمی‌شنوید؛ صبح دوباره تصویر و صدا را می‌بینید.</div>`;
  }

  if (host && !playing) {
    html += renderCompositionEditor();
    html += `<div class="card"><h2>ربات تست</h2>
      <p class="muted">برای تست تنهایی میز را با ربات پر کنید. ربات‌ها در رأی و شب هدف تصادفی می‌زنند. الان ${table.botCount || 0} ربات.</p>
      <div class="choice-grid">
        <button id="addBots1" class="ghost">+۱ ربات</button>
        <button id="addBots3" class="ghost">+۳ ربات</button>
        <button id="fillBots" class="wine">پر کردن تا ظرفیت</button>
        <button id="clearBots" class="ghost">حذف ربات‌ها</button>
      </div></div>`;
  }

  if ((table.nightHistory && table.nightHistory.length) || host) {
    const hist = table.nightHistory || [];
    if (hist.length) {
      html += `<div class="card"><h2>تاریخچه شب</h2><div class="night-log">` +
        hist.slice().reverse().map((h, i) => `<div class="night-log-item"><b>شب ${hist.length - i}</b> · ${esc(h.text)}</div>`).join('') +
        `</div></div>`;
    }
  }

  html += `<div class="card notes-card"><h2>یادداشت میز</h2>
    <p class="muted">${host ? 'هر چی لازم است اینجا بنویس؛ همه سر میز می‌بینند (مثلاً دیشب امیر کشته شد).' : 'یادداشت‌های گرداننده:'}</p>`;
  if (host) {
    html += `<textarea id="hostNotes" maxlength="2000" rows="5" placeholder="مثلاً: دیشب امیر کشته شد…">${esc(table.hostNotes || '')}</textarea>
      <div class="choice-grid" style="margin-top:8px"><button id="saveNotes" class="wine">ذخیره یادداشت</button></div>`;
  } else {
    html += table.hostNotes
      ? `<div class="notes-body">${esc(table.hostNotes).replace(/\n/g, '<br>')}</div>`
      : `<div class="muted">هنوز یادداشتی نوشته نشده.</div>`;
  }
  html += `</div>`;

  html += `<div class="card chat-card"><h2>چت ${night ? 'شب (گروه بیدار)' : 'روز'}</h2>
    <div id="chatLog" class="chat-log">` +
    ((table.chat && table.chat.length) ? table.chat.map((m) => `
      <div class="chat-line ${m.scope === 'system' ? 'sys' : ''} ${m.ghost ? 'ghost-msg' : ''}">
        <b>${esc(m.name)}</b>${m.scope === 'night' ? ' <span class="badge">شب</span>' : ''}
        <span>${esc(m.text)}</span>
      </div>`).join('') : '<div class="muted">هنوز پیامی نیست.</div>') +
    `</div>
    <div class="chat-compose">
      <input id="chatInput" maxlength="200" value="${esc(chatDraft)}" placeholder="${night ? 'پیام به گروه بیدار…' : 'پیام عمومی روز…'}">
      <button id="chatSend" class="wine small">ارسال</button>
    </div></div>`;

  if (table.spectators && table.spectators.length) {
    html += `<div class="card muted">تماشاگران: ${table.spectators.map((s) => esc(s.name)).join('، ')}</div>`;
  }

  html += `<div class="card"><h2>بازیکنان</h2><div class="players">` +
    (table.players.length ? table.players.map((p) => `
      <div class="player ${p.id === me.id ? 'me' : ''} ${playing && !p.alive ? 'dead' : ''}">
        <div class="who">${avatar(p.name)}<div><b>${esc(p.name)}</b>${p.id === me.id ? ' <span class="muted">(شما)</span>' : ''}${p.bot ? ' <span class="badge">ربات</span>' : ''}
          <div class="muted">${p.online === false ? 'آفلاین' : 'حاضر'}${playing && !p.alive ? ' · روح ناظر' : ''}${p.mate ? ' · هم‌تیمی' : ''}${p.hand ? ' · دست بلند' : ''}${p.silenced ? ' · ساکت' : ''}${p.poisoned ? ' · مسموم' : ''}</div></div></div>
        <div class="actions">
          ${host && playing && p.alive && !table.awake ? `<button class="small ${table.floor && table.floor.speakerId === p.id ? 'wine' : 'ghost'}" data-floor="${esc(p.id)}">نوبت صحبت</button>` : ''}
          ${host && playing ? `<span class="badge">${esc(p.role || '')}</span>${p.targetName ? `<span class="muted">⟵ ${esc(p.targetName)}</span>` : ''}<button class="ghost small" data-kill="${esc(p.id)}">${p.alive ? 'حذف' : 'زنده کن'}</button>` : ''}
          ${host && !playing ? `<button class="ghost small" data-kick="${esc(p.id)}">اخراج</button>` : ''}
        </div>
      </div>`).join('') : '<div class="muted">هنوز کسی پشت میز ننشسته است.</div>') +
    `</div></div></div>`;

  html += '<div>';
  const canSpeakNow = !!(table.media && table.media.canSpeak);
  const webrtcOk = Object.values(peers).filter((p) => p.pc && p.pc.connectionState === 'connected').length;
  html += `<div class="card">
    <h2>تصویر و صدا</h2>
    ${!mediaSecure() ? `<div class="ghost-banner">برای وب‌کم باید لینک https تانل را باز کنید؛ آدرس‌هایی مثل ۱۹۲.۱۶۸ کار نمی‌کنند.</div>` : ''}
    <div class="media-bar">
      <button id="vc" class="${inCall ? 'ghost' : 'wine'}" ${!mediaSecure() && !inCall ? 'disabled' : ''}>${inCall ? 'خروج از تماس' : 'ورود با وب‌کم و صدا'}</button>
      ${inCall ? `<button id="togMic" class="${wantMic ? '' : 'ghost'}">${wantMic ? 'میکروفون روشن' : 'میکروفون خاموش'}</button>
      <button id="togCam" class="${wantCam ? '' : 'ghost'}">${wantCam ? 'دوربین روشن' : 'دوربین خاموش'}</button>
      <button id="unlockSound" class="ghost">فعال‌سازی بلندگو</button>
      <button id="reconnectAv" class="ghost">اتصال مجدد صوت</button>` : ''}
    </div>
    ${inCall ? `<div class="mic-meter"><i id="micLevel"></i></div>
      <p class="muted">${wantMic && canSpeakNow ? 'میکروفون در حال ارسال است.' : (wantMic ? 'میکروفون به‌خاطر قوانین بازی فعلاً بسته است.' : 'میکروفون دستی خاموش است.')}
      <br>تماس: ${1 + Object.keys(peers).length} نفر · WebRTC وصل: ${webrtcOk} · ${Object.values(peers).map((p) => p.pc.connectionState || '?').join('، ') || 'منتظر نفر بعد'}</p>` : ''}
    <p class="muted">${inCall
      ? (night ? (table.awake === 'mafia' ? 'شب مافیا: فقط مافیا و گرداننده.' : 'شب: فقط گروه بیدار و گرداننده.')
        : 'صبح: وب‌کم و صدا برای زنده‌ها و گرداننده.')
      : (mediaSecure() ? 'روی https هستید. Allow را بزنید؛ همه باید وارد تماس شوند.' : 'لینک https تانل را باز کنید.')}</p>
  </div>`;

  if (!host && !mine && !playing) {
    html += `<div class="card"><button id="sit">نشستن سر میز</button></div>`;
  }

  if (host) {
    html += `<div class="card"><h2>کنترل گرداننده</h2><div class="choice-grid">`;
    if (!playing) html += `<button id="start" class="wine" ${table.players.length < 4 ? 'disabled' : ''}>پخش نقش‌های قفل‌شده و شروع</button>`;
    else {
      html += `<button id="nightEnd">نتیجه‌ی شب</button>`;
      if (!table.vote && !table.pendingLynch && !table.awake) html += `<button id="voteStart">شروع نظرسنجی اعدام</button>`;
      if (table.vote && !table.pendingLynch) html += `<button id="exec" class="wine">اعلام نتیجه نظرسنجی</button>`;
      html += `<button id="reset" class="ghost">پایان بازی و بازگشت به لابی میز</button>`;
    }
    html += `<button id="close" class="ghost">بستن میز</button></div>`;
    if (!playing) {
      const preview = table.setupPreview;
      html += `<p class="muted">حداقل ۴ و حداکثر ${table.max} نفر. الان ${table.players.length} نفر نشسته‌اند.
        ${preview && preview.summary ? ' ترکیب پیش‌فرض این ظرفیت: ' + esc(preview.summary) : ''}
        ${table.customRoles && table.customRoles.length ? ' · ترکیب سفارشی فعال است (' + table.customRoles.length + ' نقش).' : ''}</p>`;
    }
    html += `</div>`;
  } else if (mine) {
    html += `<div class="card"><button id="leave" class="ghost">${playing && !mine.alive ? 'ترک تماشا' : 'ترک میز'}</button></div>`;
  }

  html += '</div></div>';
  $('rb').innerHTML = html;
  bindRoom();
}

function bindRoom() {
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('vc', () => (inCall ? mediaOff() : mediaOn()));
  on('togMic', () => { wantMic = !wantMic; applyMedia(); publishMedia(); renderRoom(); renderStage(); });
  on('togCam', () => { wantCam = !wantCam; applyMedia(); publishMedia(); renderRoom(); renderStage(); });
  on('unlockSound', () => {
    unlockAudio();
    Object.values(relayAudioQueue).forEach((slot) => {
      if (!slot || !slot.player) return;
      slot.player.muted = false;
      slot.player.volume = 1;
      slot.player.play().catch(() => {});
    });
    toast('بلندگو فعال شد. اگر باز نمی‌شنوی، یک‌بار از تماس خارج و دوباره وارد شو.');
  });
  on('reconnectAv', () => {
    for (const id in peers) {
      try { peers[id].pc.close(); } catch (e) {}
      if (peers[id].au) peers[id].au.remove();
      delete peers[id];
    }
    send({ t: 'sig', data: { f: me.id, k: 'h' } });
    startRelay();
    toast('در حال اتصال مجدد صوت/تصویر…');
  });
  on('sit', () => send({ t: 'sit' }));
  on('start', () => send({ t: 'start' }));
  on('nightEnd', () => send({ t: 'resolveNight' }));
  on('voteStart', () => send({ t: 'startVote' }));
  on('exec', () => send({ t: 'execute' }));
  on('execForce', () => send({ t: 'execute', force: true }));
  on('cancelVote', () => send({ t: 'cancelVote' }));
  on('abstainVote', () => send({ t: 'vote', abstain: true }));
  on('reset', () => send({ t: 'endGame' }));
  on('judgeVeto', () => send({ t: 'judge' }));
  on('saveWill', () => {
    const el = $('willText');
    send({ t: 'setWill', text: el ? el.value : '' });
  });
  on('saveNotes', () => {
    const el = $('hostNotes');
    send({ t: 'setNotes', text: el ? el.value : '' });
    toast('یادداشت ذخیره شد.');
  });
  const notesEl = $('hostNotes');
  if (notesEl) {
    notesEl.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        const btn = $('saveNotes');
        if (btn) btn.click();
      }
    });
  }
  on('leave', () => send({ t: 'leave' }));
  on('close', () => { if (confirm('میز بسته شود؟')) send({ t: 'close' }); });
  on('raiseHand', () => send({ t: 'raiseHand' }));
  on('requestExtra', () => send({ t: 'requestExtra' }));
  on('grantExtra', () => send({ t: 'grantExtra' }));
  on('endFloor', () => send({ t: 'endFloor' }));
  on('wakeNext', () => send({ t: 'wakeNext' }));
  on('autoNight', () => send({ t: 'autoNight' }));
  on('stopAutoNight', () => send({ t: 'stopAutoNight' }));
  on('addBots1', () => send({ t: 'addBots', count: 1 }));
  on('addBots3', () => send({ t: 'addBots', count: 3 }));
  on('fillBots', () => send({ t: 'addBots', count: Math.max(1, table.max - table.players.length) }));
  on('clearBots', () => send({ t: 'clearBots' }));
  on('chatSend', () => {
    const el = $('chatInput');
    const text = el ? el.value.trim() : '';
    if (!text) return;
    chatDraft = '';
    send({ t: 'chat', text });
    if (el) el.value = '';
  });
  const chatInput = $('chatInput');
  if (chatInput) {
    chatInput.oninput = () => { chatDraft = chatInput.value; };
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const btn = $('chatSend');
        if (btn) btn.click();
      }
    });
  }
  const chatLog = $('chatLog');
  if (chatLog) chatLog.scrollTop = chatLog.scrollHeight;
  on('compDefault', () => {
    compositionDraft = (table.defaultSetup && table.defaultSetup.length) ? table.defaultSetup.slice() : [];
    renderRoom();
  });
  on('compClear', () => { compositionDraft = []; renderRoom(); });
  on('compSave', () => {
    const draft = getCompositionDraft();
    if (!draft.length) return toast('اول نقش اضافه کن یا ترکیب پیش‌فرض را بگذار.');
    if (table.players.length >= 4 && draft.length !== table.players.length) {
      return toast('تعداد نقش‌ها باید با تعداد بازیکن نشسته (' + table.players.length + ') یکی باشد.');
    }
    send({ t: 'setComposition', roles: draft.slice() });
    compositionDraft = null;
  });
  on('compUseServerDefault', () => {
    compositionDraft = null;
    send({ t: 'setComposition', clear: true });
  });
  $('rb').querySelectorAll('[data-role-add]').forEach((b) => {
    b.onclick = () => {
      compositionDraft = getCompositionDraft();
      compositionDraft.push(b.dataset.roleAdd);
      renderRoom();
    };
    b.oncontextmenu = (e) => {
      e.preventDefault();
      compositionDraft = getCompositionDraft();
      const i = compositionDraft.lastIndexOf(b.dataset.roleAdd);
      if (i >= 0) compositionDraft.splice(i, 1);
      renderRoom();
    };
  });
  $('rb').querySelectorAll('[data-wake]').forEach((b) => { b.onclick = () => send({ t: 'wake', role: b.dataset.wake }); });
  $('rb').querySelectorAll('[data-target]').forEach((b) => { b.onclick = () => send({ t: 'target', playerId: b.dataset.target }); });
  $('rb').querySelectorAll('[data-vote]').forEach((b) => { b.onclick = () => send({ t: 'vote', playerId: b.dataset.vote }); });
  $('rb').querySelectorAll('[data-kill]').forEach((b) => { b.onclick = () => send({ t: 'toggleAlive', playerId: b.dataset.kill }); });
  $('rb').querySelectorAll('[data-kick]').forEach((b) => { b.onclick = () => send({ t: 'kick', playerId: b.dataset.kick }); });
  $('rb').querySelectorAll('[data-floor]').forEach((b) => { b.onclick = () => send({ t: 'giveFloor', playerId: b.dataset.floor }); });
}

$('sv').onclick = () => { saveName(); toast(me.name ? 'نام ذخیره شد.' : 'اول اسمت را بنویس.'); };
$('nm').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('sv').click(); });
$('mk').onclick = () => {
  if (!nameOk()) return;
  send({ t: 'create', name: $('tn').value.trim(), max: +$('tm').value, autoStart: $('autoStart').checked });
};
$('jb').onclick = () => {
  if (!nameOk()) return;
  const name = $('jt').value.trim();
  if (!name) return toast('نام میز را بنویس.');
  send({ t: 'join', name });
};
$('jbSpec').onclick = () => {
  if (!nameOk()) return;
  const name = $('jt').value.trim();
  if (!name) return toast('نام میز را بنویس.');
  send({ t: 'spectate', name });
};
$('jt').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('jb').click(); });
$('bk').onclick = () => send({ t: 'leave' });
$('sfxBtn').onclick = () => {
  sfxOn = !sfxOn;
  try { localStorage.setItem('mf_sfx', sfxOn ? '1' : '0'); } catch (e) {}
  syncSfxBtn();
  if (sfxOn) playSfx('day');
};
syncSfxBtn();
$('copyName').onclick = async () => {
  try {
    await navigator.clipboard.writeText(table ? table.name : '');
    toast('نام میز کپی شد.');
  } catch (e) {
    toast('نام میز: ' + (table ? table.name : ''));
  }
};
$('copyInvite').onclick = async () => {
  if (!table) return;
  const link = inviteUrl(table.name);
  try {
    await navigator.clipboard.writeText(link);
    toast('لینک دعوت کپی شد.');
  } catch (e) {
    toast(link);
  }
};

function flush(peer) {
  (peer.q || []).forEach((c) => peer.pc.addIceCandidate(c).catch(() => {}));
  peer.q = [];
}

function stopMicMeter() {
  if (micRaf) cancelAnimationFrame(micRaf);
  micRaf = 0;
  if (micMeter) {
    try { micMeter.ctx.close(); } catch (e) {}
    micMeter = null;
  }
}

function startMicMeter() {
  stopMicMeter();
  if (!media || !media.getAudioTracks().length) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(media);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    micMeter = { ctx, analyser, data };
    const tick = () => {
      if (!micMeter) return;
      micMeter.analyser.getByteFrequencyData(micMeter.data);
      let sum = 0;
      for (let i = 0; i < micMeter.data.length; i++) sum += micMeter.data[i];
      const avg = sum / micMeter.data.length;
      const el = $('micLevel');
      if (el) el.style.width = Math.min(100, Math.round(avg * 1.8)) + '%';
      micRaf = requestAnimationFrame(tick);
    };
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    tick();
  } catch (e) {}
}

function mediaSecure() {
  return window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
}

function mediaErrorText(err) {
  const name = (err && err.name) || '';
  if (!mediaSecure()) {
    return 'مرورگر روی آدرس http دوربین/میکروفون را مسدود می‌کند. لینک https تانل Cloudflare را باز کنید (نه IP محلی).';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'اجازهٔ دوربین/میکروفون داده نشد. روی قفل کنار آدرس سایت، اجازه را Allow کنید و دوباره بزنید.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'دوربین یا میکروفون روی این دستگاه پیدا نشد.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'دوربین/میکروفون توسط برنامهٔ دیگری اشغال است. آن را ببند و دوباره امتحان کن.';
  }
  return 'دسترسی به میکروفون یا دوربین ممکن نشد: ' + (name || 'خطای ناشناخته');
}

async function mediaOn() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast(mediaSecure() ? 'این مرورگر از وب‌کم پشتیبانی نمی‌کند.' : mediaErrorText({ name: 'SecurityError' }));
    return;
  }
  if (!mediaSecure()) {
    toast(mediaErrorText({ name: 'SecurityError' }));
    return;
  }
  const audioOpts = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1
  };
  const attempts = [
    { audio: audioOpts, video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15, max: 20 } } },
    { audio: audioOpts, video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15, max: 20 } } },
    { audio: audioOpts, video: true },
    { audio: audioOpts, video: false },
    { audio: true, video: false }
  ];
  let lastErr = null;
  for (const constraints of attempts) {
    try {
      media = await navigator.mediaDevices.getUserMedia(constraints);
      if (!constraints.video || !media.getVideoTracks().length) wantCam = false;
      media.getVideoTracks().forEach((t) => {
        try { t.contentHint = 'motion'; } catch (e) {}
        try { t.applyConstraints({ width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15, max: 20 } }); } catch (e) {}
      });
      break;
    } catch (err) {
      lastErr = err;
      media = null;
    }
  }
  if (!media) {
    toast(mediaErrorText(lastErr));
    return;
  }
  wantMic = true;
  inCall = true;
  unlockAudio();
  publishMedia();
  startMicMeter();
  startRelay();
  send({ t: 'sig', data: { f: me.id, k: 'h' } });
  toast('وارد تماس شدی. همه باید «ورود با وب‌کم و صدا» را بزنند و Allow میکروفون را بدهند.');
  if (table) {
    renderRoom();
    renderStage();
    applyMedia();
  }
}

function mediaOff() {
  stopMicMeter();
  stopRelay();
  for (const id in peers) {
    try { peers[id].pc.close(); } catch (e) {}
    if (peers[id].au) peers[id].au.remove();
  }
  peers = {};
  Object.keys(remoteAudio).forEach((id) => {
    try { remoteAudio[id].pause(); } catch (e) {}
    delete remoteAudio[id];
  });
  Object.keys(relayAudioQueue).forEach((id) => {
    const slot = relayAudioQueue[id];
    try { slot.player.pause(); } catch (e) {}
    (slot.q || []).forEach((u) => URL.revokeObjectURL(u));
    delete relayAudioQueue[id];
  });
  Object.keys(pcmPlay).forEach((id) => destroyPcmPlay(id));
  if (media) media.getTracks().forEach((t) => t.stop());
  media = null;
  inCall = false;
  publishMedia();
  if (table) {
    renderRoom();
    renderStage();
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = String(reader.result || '');
      resolve(s.includes(',') ? s.split(',')[1] : s);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function peerHasLiveVideo(peer) {
  if (!peer || !peer.stream) return false;
  const live = peer.stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted);
  const ok = peer.pc && (peer.pc.connectionState === 'connected' || peer.pc.iceConnectionState === 'connected' || peer.pc.iceConnectionState === 'completed');
  return !!(live && ok);
}

function allPeersWebRtcVideoReady() {
  const list = Object.values(peers);
  if (!list.length) return false;
  return list.every((p) => peerHasLiveVideo(p));
}

let audioUnlockedOnce = false;

function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioUnlockCtx) audioUnlockCtx = new Ctx();
    if (audioUnlockCtx.state === 'suspended') audioUnlockCtx.resume().catch(() => {});
    if (pcmSendCtx && pcmSendCtx.state === 'suspended') pcmSendCtx.resume().catch(() => {});
    if (audioUnlockedOnce) return;
    audioUnlockedOnce = true;
    const a = new Audio();
    a.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
    a.play().catch(() => {});
  } catch (e) {}
}

function floatTo16BitPCM(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? (s * 0x8000) : (s * 0x7fff);
  }
  return out;
}

function downsampleBuffer(buffer, fromRate, toRate) {
  if (fromRate === toRate) return buffer;
  const ratio = fromRate / toRate;
  const newLen = Math.floor(buffer.length / ratio);
  const result = new Float32Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(buffer.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let n = 0;
    for (let j = start; j < end; j++) {
      sum += buffer[j];
      n++;
    }
    result[i] = n ? (sum / n) : (buffer[start] || 0);
  }
  return result;
}

function pcmBytesToBase64(int16) {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToInt16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const out = new Int16Array(bytes.length >> 1);
  for (let i = 0; i < out.length; i++) {
    out[i] = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
  }
  return out;
}

function destroyPcmPlay(from) {
  const slot = pcmPlay[from];
  if (!slot) return;
  try { if (slot.proc) slot.proc.disconnect(); } catch (e) {}
  try { if (slot.gain) slot.gain.disconnect(); } catch (e) {}
  delete pcmPlay[from];
}

function ensurePcmPlay(from) {
  if (pcmPlay[from]) return pcmPlay[from];
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioUnlockCtx) audioUnlockCtx = new Ctx();
  const ctx = audioUnlockCtx;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const capacity = PCM_TARGET_RATE * 2;
  const ring = new Float32Array(capacity);
  const gain = ctx.createGain();
  gain.gain.value = 1;
  const proc = ctx.createScriptProcessor(1024, 1, 1);
  const slot = {
    ring,
    capacity,
    write: 0,
    readF: 0,
    filled: 0,
    playing: false,
    gain,
    proc,
    rate: PCM_TARGET_RATE
  };
  slot.underrun = 0;
  proc.onaudioprocess = (ev) => {
    const out = ev.outputBuffer.getChannelData(0);
    const step = slot.rate / ctx.sampleRate;
    if (!slot.playing) {
      if (slot.filled < slot.rate * 0.05) {
        out.fill(0);
        return;
      }
      slot.playing = true;
      slot.underrun = 0;
    }
    for (let i = 0; i < out.length; i++) {
      if (slot.filled < 2) {
        out[i] = 0;
        slot.underrun++;
        if (slot.underrun > 2048) slot.playing = false;
        continue;
      }
      slot.underrun = 0;
      const idx = slot.readF;
      const i0 = Math.floor(idx) % slot.capacity;
      const i1 = (i0 + 1) % slot.capacity;
      const frac = idx - Math.floor(idx);
      out[i] = slot.ring[i0] * (1 - frac) + slot.ring[i1] * frac;
      slot.readF += step;
      if (slot.readF >= slot.capacity) slot.readF -= slot.capacity;
      slot.filled = Math.max(0, slot.filled - step);
    }
  };
  proc.connect(gain);
  gain.connect(ctx.destination);
  pcmPlay[from] = slot;
  return slot;
}

function playPcmChunk(from, int16, rate) {
  try {
    const slot = ensurePcmPlay(from);
    if (!slot || !int16 || !int16.length) return;
    if (rate) slot.rate = rate;
    if (slot.filled > slot.rate * 0.4) {
      const drop = slot.filled - Math.floor(slot.rate * 0.1);
      slot.readF = (slot.readF + drop) % slot.capacity;
      slot.filled -= drop;
      slot.playing = false;
    }
    for (let i = 0; i < int16.length; i++) {
      if (slot.filled >= slot.capacity - 2) {
        slot.readF = (Math.floor(slot.readF) + 1) % slot.capacity;
        slot.filled = Math.max(0, slot.filled - 1);
      }
      slot.ring[slot.write] = int16[i] / 0x8000;
      slot.write = (slot.write + 1) % slot.capacity;
      slot.filled++;
    }
  } catch (e) {}
}

function stopPcmCapture() {
  try { if (pcmProcessor) pcmProcessor.disconnect(); } catch (e) {}
  try { if (pcmSource) pcmSource.disconnect(); } catch (e) {}
  try { if (pcmSilent) pcmSilent.disconnect(); } catch (e) {}
  pcmProcessor = null;
  pcmSource = null;
  pcmSilent = null;
  if (pcmSendCtx) {
    try { pcmSendCtx.close(); } catch (e) {}
    pcmSendCtx = null;
  }
}

function startPcmCapture() {
  stopPcmCapture();
  if (!media || !inCall) return false;
  const tracks = media.getAudioTracks().filter((t) => t.readyState === 'live');
  if (!tracks.length) return false;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    pcmSendCtx = new Ctx();
    const stream = new MediaStream(tracks);
    pcmSource = pcmSendCtx.createMediaStreamSource(stream);
    const bufferSize = 4096;
    pcmProcessor = pcmSendCtx.createScriptProcessor(bufferSize, 1, 1);
    pcmSilent = pcmSendCtx.createGain();
    pcmSilent.gain.value = 0;
    let speechHold = 0;
    pcmProcessor.onaudioprocess = (ev) => {
      if (!inCall || !wantMic) return;
      const policy = table && table.media ? table.media : { canSpeak: true };
      if (policy.canSpeak === false) return;
      if (ws && ws.readyState === 1 && ws.bufferedAmount > 80000) return;
      const input = ev.inputBuffer.getChannelData(0);
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) {
        const v = input[i];
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / input.length);
      // دروازه سکوت محکم‌تر تا نویز پس‌زمینه نرود
      if (peak < 0.02 && rms < 0.01) {
        speechHold = Math.max(0, speechHold - 1);
        if (speechHold <= 0) return;
      } else {
        speechHold = 6; // چند فریم بعد از قطع حرف هم بفرست
      }
      const down = downsampleBuffer(input, pcmSendCtx.sampleRate, PCM_TARGET_RATE);
      const pcm = floatTo16BitPCM(down);
      try {
        const data = pcmBytesToBase64(pcm);
        send({ t: 'av', kind: 'audio', mime: 'pcm16', rate: PCM_TARGET_RATE, data });
      } catch (e) {}
    };
    pcmSource.connect(pcmProcessor);
    pcmProcessor.connect(pcmSilent);
    pcmSilent.connect(pcmSendCtx.destination);
    if (pcmSendCtx.state === 'suspended') pcmSendCtx.resume().catch(() => {});
    return true;
  } catch (e) {
    stopPcmCapture();
    return false;
  }
}

function startRelay() {
  stopRelay();
  if (!media || !inCall) return;
  unlockAudio();
  relayAudioStop = false;
  if (!startPcmCapture()) {
    toast('میکروفون برای ارسال صدا آماده نشد.');
  }

  relayCanvas = document.createElement('canvas');
  relayCanvas.width = 128;
  relayCanvas.height = 96;
  const ctx = relayCanvas.getContext('2d', { alpha: false, desynchronized: true });
  let videoBusy = false;
  let lastVideoSent = 0;
  const tickVideo = () => {
    if (!inCall) return;
    relayVideoTimer = requestAnimationFrame(tickVideo);
    if (!wantCam || !media || videoBusy) return;
    const now = performance.now();
    if (now - lastVideoSent < 70) return;
    if (allPeersWebRtcVideoReady()) return;
    if (ws && ws.readyState === 1 && ws.bufferedAmount > 160000) return;
    const policy = table && table.media ? table.media : { canShow: true };
    if (policy.canShow === false) return;
    const vtrack = media.getVideoTracks()[0];
    if (!vtrack || !vtrack.enabled || vtrack.readyState !== 'live') return;
    const videoEl = document.querySelector(`[data-pid="${CSS.escape(me.id)}"] video`);
    if (!videoEl || !videoEl.videoWidth) return;
    videoBusy = true;
    try {
      ctx.drawImage(videoEl, 0, 0, relayCanvas.width, relayCanvas.height);
      relayCanvas.toBlob(async (blob) => {
        try {
          if (!blob || !inCall) return;
          const data = await blobToBase64(blob);
          if (data) {
            send({ t: 'av', kind: 'video', mime: 'image/jpeg', data });
            lastVideoSent = performance.now();
          }
        } catch (e) {}
        finally { videoBusy = false; }
      }, 'image/jpeg', 0.34);
    } catch (e) {
      videoBusy = false;
    }
  };
  relayVideoTimer = requestAnimationFrame(tickVideo);
}

function stopRelay() {
  relayAudioStop = true;
  relayAudioLoop++;
  stopPcmCapture();
  if (relayRecorder) {
    try { if (relayRecorder.state !== 'inactive') relayRecorder.stop(); } catch (e) {}
    relayRecorder = null;
  }
  if (relayVideoTimer) {
    cancelAnimationFrame(relayVideoTimer);
    relayVideoTimer = 0;
  }
}

function onRelayPacket(msg) {
  if (!msg || !msg.from || !msg.data || msg.from === me.id) return;
  if (!table || !table.media) return;
  if (msg.kind === 'video') {
    if (!table.media.see[msg.from]) return;
    if (peerHasLiveVideo(peers[msg.from])) return;
    const tile = document.querySelector(`[data-pid="${CSS.escape(msg.from)}"]`);
    if (!tile) return;
    const img = tile.querySelector('.relay-cam');
    const video = tile.querySelector('video');
    if (!img) return;
    img.src = 'data:image/jpeg;base64,' + msg.data;
    img.dataset.hasFrame = '1';
    img.style.display = 'block';
    if (video) video.style.display = 'none';
    return;
  }
  if (msg.kind === 'audio') {
    // فقط رله PCM — WebRTC صدا پخش نمی‌شود تا تکرار/اکو نیاید
    const hearMap = (table.media && table.media.hear) || {};
    const allowed = table.youAreHost
      ? hearMap[msg.from] !== false
      : hearMap[msg.from] === true;
    if (!allowed) return;
    if (msg.mime === 'pcm16' || (typeof msg.mime === 'string' && msg.mime.indexOf('pcm') === 0)) {
      playPcmChunk(msg.from, base64ToInt16(msg.data), msg.rate || PCM_TARGET_RATE);
    }
  }
}

function makePeer(id) {
  if (peers[id]) return peers[id];
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS, iceCandidatePoolSize: 4 });
  // صدا فقط از رله؛ المان صوت WebRTC عمداً خاموش می‌ماند تا تکرار نشود
  const au = document.createElement('audio');
  au.autoplay = false;
  au.muted = true;
  au.volume = 0;
  au.playsInline = true;
  const peer = { pc, stream: new MediaStream(), au, q: [] };
  // فقط ویدیو روی WebRTC؛ صدا از PCM رله می‌آید
  if (media) {
    media.getVideoTracks().forEach((t) => {
      try { pc.addTrack(t, media); } catch (e) {}
    });
  }
  try {
    const tx = pc.getTransceivers().find((x) => x.sender && x.sender.track && x.sender.track.kind === 'video');
    if (tx && tx.sender && tx.sender.setParameters) {
      const params = tx.sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = 280000;
      params.encodings[0].maxFramerate = 18;
      tx.sender.setParameters(params).catch(() => {});
    }
  } catch (e) {}
  pc.ontrack = (e) => {
    if (e.track && e.track.kind === 'audio') {
      try { e.track.enabled = false; } catch (err) {}
      return;
    }
    const stream = e.streams[0] || new MediaStream([e.track]);
    stream.getVideoTracks().forEach((t) => {
      if (!peer.stream.getVideoTracks().includes(t)) peer.stream.addTrack(t);
    });
    renderStage();
    applyMedia();
  };
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ t: 'sig', data: { f: me.id, t: id, k: 'i', d: e.candidate.toJSON() } });
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') toast('اتصال صوت با یک نفر برقرار شد.');
    if (pc.connectionState === 'failed') {
      pc.restartIce();
      send({ t: 'sig', data: { f: me.id, t: id, k: 'h' } });
    }
    if (table) renderRoom();
  };
  return (peers[id] = peer);
}

async function onSignal(x) {
  if (!inCall || !media || !x || x.f === me.id || (x.t && x.t !== me.id)) return;
  if (x.k === 'h' && peers[x.f]) {
    try { peers[x.f].pc.close(); } catch (e) {}
    if (peers[x.f].au) peers[x.f].au.remove();
    delete peers[x.f];
  }
  const peer = makePeer(x.f);
  const pc = peer.pc;
  try {
    if (x.k === 'h') {
      if (me.id < x.f) {
        await pc.setLocalDescription(await pc.createOffer({ offerToReceiveAudio: false, offerToReceiveVideo: true }));
        send({ t: 'sig', data: { f: me.id, t: x.f, k: 'o', d: pc.localDescription.toJSON() } });
      } else if (!x.t) send({ t: 'sig', data: { f: me.id, t: x.f, k: 'h' } });
    } else if (x.k === 'o') {
      await pc.setRemoteDescription(x.d);
      flush(peer);
      await pc.setLocalDescription(await pc.createAnswer());
      send({ t: 'sig', data: { f: me.id, t: x.f, k: 'a', d: pc.localDescription.toJSON() } });
    } else if (x.k === 'a') {
      await pc.setRemoteDescription(x.d);
      flush(peer);
    } else if (x.k === 'i') {
      pc.remoteDescription ? await pc.addIceCandidate(x.d) : peer.q.push(x.d);
    }
  } catch (err) {}
}

function applyMedia() {
  if (!table) return;
  const policy = table.media || { canSpeak: true, canShow: true, hear: {}, see: {} };
  if (media) {
    media.getAudioTracks().forEach((t) => { t.enabled = !!(inCall && wantMic && policy.canSpeak !== false); });
    media.getVideoTracks().forEach((t) => { t.enabled = !!(inCall && wantCam && policy.canShow !== false); });
  }
  // همهٔ ویدیوها همیشه mute — صدا فقط از حلقهٔ PCM
  document.querySelectorAll('#stage video').forEach((v) => {
    v.muted = true;
    v.volume = 0;
  });
  for (const id in peers) {
    const hear = policy.hear[id] !== false && (table.youAreHost || policy.hear[id] === true || table.phase !== 'playing');
    if (peers[id].au) {
      peers[id].au.muted = true;
      peers[id].au.volume = 0;
      try { peers[id].au.pause(); } catch (e) {}
    }
    if (pcmPlay[id] && pcmPlay[id].gain) {
      pcmPlay[id].gain.gain.value = hear ? 1 : 0;
    }
  }
  // میزبان/بازیکن: برای کسانی که نباید شنیده شوند gain را قطع کن
  Object.keys(pcmPlay).forEach((id) => {
    if (!pcmPlay[id] || !pcmPlay[id].gain) return;
    const hear = policy.hear[id] !== false && (table.youAreHost || policy.hear[id] === true || table.phase !== 'playing');
    pcmPlay[id].gain.gain.value = hear ? 1 : 0;
  });
}

clearInterval(tickTimer);
tickTimer = setInterval(() => {
  if (!table) return;
  const now = Date.now();
  if (table.floor) {
    const left = remainMs();
    const a = $('speechTimer');
    const b = $('speechTimer2');
    if (a) a.textContent = fmtTime(left);
    if (b) b.textContent = fmtTime(left);
  }
  if (table.poll && table.poll.endsAt) {
    const el = $('pollTimer');
    if (el) el.textContent = fmtLeft(table.poll.endsAt, now);
  }
  if (table.defense && table.defense.endsAt) {
    const el = $('defenseTimer');
    if (el) el.textContent = fmtLeft(table.defense.endsAt, now);
  }
  applyMedia();
}, 400);

$('regBtn').onclick = () => {
  send({ t: 'register', username: $('regUser').value, password: $('regPass').value, displayName: $('regDisplay').value || $('nm').value });
};
$('logBtn').onclick = () => {
  send({ t: 'login', username: $('logUser').value, password: $('logPass').value });
};
$('logoutBtn').onclick = () => send({ t: 'logout' });
['regUser', 'regPass', 'regDisplay', 'logUser', 'logPass'].forEach((id) => {
  const el = $(id);
  if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') $(id.startsWith('log') ? 'logBtn' : 'regBtn').click(); });
});

$('who').textContent = me.name || 'مهمان';
connect();
