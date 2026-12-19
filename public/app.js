const $ = (s) => document.getElementById(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAFIA = ['پدرخوانده', 'ساول گودمن', 'مافیای ساده'];
const NIGHT = ['مافیا', 'دکتر', 'کارآگاه', 'لئون'];
const groupOf = (role) => (MAFIA.includes(role) ? 'مافیا' : role);

let ws, queue = [], reconnectTimer;
let me = { id: '', name: '' };
let account = null, token = '';
let tables = [], table = null, urls = [];
let toastTimer, tickTimer;
let inCall = false, wantCam = true, wantMic = true, media = null, peers = {};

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
      const saved = sessionStorage.getItem('mf_table');
      if (saved && me.name) send({ t: 'join', tableId: saved });
    } catch (e) {}
  };
  ws.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.t === 'hello') {
      me.id = msg.id;
      try { sessionStorage.setItem('mf_uid', me.id); } catch (err) {}
      urls = msg.urls || urls;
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
      table = msg.table;
      try { sessionStorage.setItem('mf_table', table.id); } catch (e) {}
      showRoom();
      renderRoom();
      renderStage();
      applyMedia();
    } else if (msg.t === 'left') {
      table = null;
      try { sessionStorage.removeItem('mf_table'); } catch (e) {}
      mediaOff();
      $('stage').innerHTML = '';
      document.body.classList.remove('night');
      $('room').classList.add('hide');
      $('lobby').classList.remove('hide');
      renderTables();
    } else if (msg.t === 'error') {
      toast(msg.message || 'خطایی رخ داد.');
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
  if (!urls.length) {
    hint.textContent = 'برای ورود از دستگاه دیگر، همین صفحه را با IP این سیستم باز کنید.';
    return;
  }
  hint.innerHTML = 'ورود از دستگاه دیگر در همین شبکه: ' + urls.map((u) => '<b>' + esc(u) + '</b>').join(' یا ');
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
      tile.innerHTML = `<video playsinline autoplay ${p.id === me.id ? 'muted' : ''}></video>
        <div class="sleep-label">شهر خواب است</div>
        <div class="tile-meta"><span class="tile-name"></span><span class="tile-flags"></span></div>`;
      stage.appendChild(tile);
    }
    const video = tile.querySelector('video');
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
      if (video.srcObject !== media) video.srcObject = media;
    } else if (peers[p.id] && peers[p.id].stream) {
      if (video.srcObject !== peers[p.id].stream) video.srcObject = peers[p.id].stream;
    }
    video.style.visibility = canSee ? 'visible' : 'hidden';
  }
  [...stage.children].forEach((el) => {
    if (!ids.has(el.dataset.pid)) el.remove();
  });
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
  if (mine && playing && mine.alive === false) {
    html += `<div class="ghost-banner">شما روح هستید. بقیهٔ بازی را می‌بینید، اما حرف نمی‌زنید و رأی نمی‌دهید. شب جلسهٔ مافیا را نمی‌شنوید.</div>`;
  }
  if (playing) {
    const left = remainMs();
    html += `<div class="phase ${night ? 'night' : 'day'}">${night ? 'شب' : 'روز'}
      ${table.announce ? `<div class="sub">${esc(table.announce)}</div>` : ''}
      ${table.floor && !night ? `<div class="sub">ناطق: ${esc(table.floor.speakerName || '')} · <span id="speechTimer" class="timer">${fmtTime(left)}</span></div>` : ''}
      ${table.winner ? `<div class="win">${esc(table.winner)}</div>` : ''}
    </div>`;
  } else {
    html += `<div class="card muted">نام این میز را به بازیکن‌ها بدهید تا وارد شوند. از ۴ تا ${table.max} نفر. با شروع بازی هر کس یک نقش تصادفی می‌گیرد که قفل می‌شود و عوض نمی‌شود.${table.autoStart ? ' با پر شدن میز نقش‌ها خودکار پخش می‌شوند.' : ''}</div>`;
  }

  html += '<div class="layout"><div>';

  if (mine && playing && mine.role) {
    const mafia = MAFIA.includes(mine.role);
    html += `<div class="role-card ${mafia ? 'mafia' : ''}">
      <div class="kicker">${mine.alive === false ? 'نقش شما (روح ناظر)' : 'نقش مخفی شما — قفل‌شده'}</div>
      <div class="role-name">${esc(mine.role)}</div>
      <div class="muted">${esc(mine.desc || '')}</div>
      <div class="muted">این نقش تصادفی است و تا پایان این دست عوض نمی‌شود.</div>
      ${table.mates && table.mates.length ? `<div class="muted">هم‌تیمی‌ها: ${table.mates.map(esc).join('، ')}</div>` : ''}
      <div class="muted">${mine.alive ? 'زنده‌اید' : 'از بازی خارج شده‌اید، اما می‌توانید بقیه را ببینید'}</div>
      ${mine.inquiry ? `<div class="muted">استعلام ${esc(mine.inquiry.targetName)}: ${esc(mine.inquiry.result)}</div>` : ''}
    </div>`;
  } else if (host && playing) {
    html += `<div class="role-card"><div class="kicker">نمای گرداننده</div><div class="role-name">ناظر میز</div>
      <div class="muted">صوت و تصویر همه را می‌شنوید و می‌بینید؛ از جمله جلسهٔ شب مافیا. نقش بازیکن‌ها قفل است.</div>
      ${table.composition ? `<div class="muted">ترکیب این دست: ${esc(table.composition)}</div>` : ''}
      ${table.inquiry ? `<div class="muted">استعلام کارآگاه از ${esc(table.inquiry.targetName)}: ${esc(table.inquiry.result)}</div>` : ''}
    </div>`;
  }

  if (playing && !night) {
    html += `<div class="card"><h2>صحبت صبح</h2>
      <p class="muted">در روز همهٔ زنده‌ها همدیگر را می‌بینند و می‌شنوند. اگر گرداننده نوبت بدهد، فقط ناطق میکروفون دارد و بقیه می‌توانند به او وقت اضافه بدهند.</p>`;
    if (table.floor) {
      html += `<div class="muted">وقت باقی‌مانده: <b id="speechTimer2">${fmtTime(remainMs())}</b> · وقت اضافه: ${table.floor.extraCount || 0}</div>`;
      if (host) html += `<div class="choice-grid" style="margin-top:8px"><button id="grantExtra" class="wine">وقت اضافه +۲۰ثانیه</button><button id="endFloor" class="ghost">بحث آزاد</button></div>`;
      else if (mine && mine.alive && table.floor.speakerId === me.id) html += `<div class="choice-grid" style="margin-top:8px"><button id="requestExtra" class="wine">درخواست وقت اضافه</button></div>`;
      else if (mine && mine.alive && table.floor.speakerId !== me.id) html += `<div class="choice-grid" style="margin-top:8px"><button id="grantExtra" ${table.floor.grants && table.floor.grants[me.id] ? 'disabled' : ''}>وقت اضافه به ${esc(table.floor.speakerName)}</button></div>`;
    } else if (host) {
      html += `<p class="muted">برای دفاع یا نطق، نوبت را به یک بازیکن بدهید.</p>`;
    } else if (mine && mine.alive) {
      html += `<button id="raiseHand" class="${mine.hand ? 'wine' : 'ghost'}">${mine.hand ? 'دست پایین' : 'دست بلند کن'}</button>`;
    }
    html += `</div>`;
  } else if (playing && table.awake === 'مافیا' && (host || (mine && mine.alive && MAFIA.includes(mine.role)))) {
    html += `<div class="card"><h2>جلسهٔ شب مافیا</h2><p class="muted">فقط اعضای مافیا و گرداننده همدیگر را می‌شنوند. شهروندان و روح‌ها این جلسه را نمی‌شنوند.</p></div>`;
  }

  if (table.vote) {
    html += `<div class="card"><h2>رأی‌گیری</h2>` + alive.map((p) => `
      <div class="vote-row">
        <div class="who">${avatar(p.name)}<span>${esc(p.name)}</span></div>
        <div class="bar"><i style="width:${(p.votes || 0) * 100 / Math.max(1, alive.length)}%"></i></div>
        <div class="row" style="flex:0">
          <b>${p.votes || 0}</b>
          ${mine && mine.alive ? `<button class="small ${mine.vt === p.id ? 'wine' : 'ghost'}" data-vote="${esc(p.id)}">${mine.vt === p.id ? 'رأی شما' : 'رأی'}</button>` : ''}
        </div>
      </div>`).join('') + `</div>`;
  }

  if (playing && host) {
    const roles = [...new Set(table.players.map((p) => groupOf(p.role)).filter((r) => NIGHT.includes(r)))];
    html += `<div class="card"><h2>بیدار کردن نقش‌ها</h2><div class="choice-grid">` +
      roles.map((r) => `<button class="${table.awake === r ? 'wine' : 'ghost'}" data-wake="${esc(r)}">${esc(r)}</button>`).join('') +
      `<button class="${table.awake ? 'ghost' : 'wine'}" data-wake="">همه بخوابند</button></div></div>`;
  } else if (playing && mine && mine.alive && table.awake && groupOf(mine.role) === table.awake) {
    const q = mine.role === 'دکتر' ? 'چه کسی را درمان می‌کنی؟'
      : mine.role === 'کارآگاه' ? 'از چه کسی استعلام می‌گیری؟'
      : mine.role === 'لئون' ? 'به چه کسی شلیک می‌کنی؟'
      : 'چه کسی را هدف می‌گیرید؟';
    html += `<div class="card"><h2>نوبت توست</h2><p class="muted">${q}</p><div class="choice-grid">` +
      alive.map((p) => `<button class="${mine.target === p.id ? 'wine' : 'ghost'}" data-target="${esc(p.id)}">${esc(p.name)}${mine.target === p.id ? ' ✓' : ''}</button>`).join('') +
      `</div></div>`;
  } else if (playing && mine && table.awake && mine.alive) {
    html += `<div class="card muted">شب است و نقش شما خواب است. تصویر و صدای جلسهٔ بیدارها به شما نمی‌رسد.</div>`;
  } else if (playing && mine && !mine.alive && table.awake) {
    html += `<div class="card muted">شب است. به‌عنوان روح جلسهٔ مخفی را نمی‌شنوید؛ صبح دوباره تصویر و صدا را می‌بینید.</div>`;
  }

  html += `<div class="card"><h2>بازیکنان</h2><div class="players">` +
    (table.players.length ? table.players.map((p) => `
      <div class="player ${p.id === me.id ? 'me' : ''} ${playing && !p.alive ? 'dead' : ''}">
        <div class="who">${avatar(p.name)}<div><b>${esc(p.name)}</b>${p.id === me.id ? ' <span class="muted">(شما)</span>' : ''}
          <div class="muted">${p.online === false ? 'آفلاین' : 'حاضر'}${playing && !p.alive ? ' · روح ناظر' : ''}${p.mate ? ' · هم‌تیمی' : ''}${p.hand ? ' · دست بلند' : ''}</div></div></div>
        <div class="actions">
          ${host && playing && p.alive && !table.awake ? `<button class="small ${table.floor && table.floor.speakerId === p.id ? 'wine' : 'ghost'}" data-floor="${esc(p.id)}">نوبت صحبت</button>` : ''}
          ${host && playing ? `<span class="badge">${esc(p.role || '')}</span>${p.targetName ? `<span class="muted">⟵ ${esc(p.targetName)}</span>` : ''}<button class="ghost small" data-kill="${esc(p.id)}">${p.alive ? 'حذف' : 'زنده کن'}</button>` : ''}
          ${host && !playing ? `<button class="ghost small" data-kick="${esc(p.id)}">اخراج</button>` : ''}
        </div>
      </div>`).join('') : '<div class="muted">هنوز کسی پشت میز ننشسته است.</div>') +
    `</div></div></div>`;

  html += '<div>';
  html += `<div class="card">
    <h2>تصویر و صدا</h2>
    <div class="media-bar">
      <button id="vc" class="${inCall ? 'ghost' : 'wine'}">${inCall ? 'خروج از تماس' : 'ورود با وب‌کم و صدا'}</button>
      ${inCall ? `<button id="togMic" class="${wantMic ? '' : 'ghost'}">${wantMic ? 'میکروفون روشن' : 'میکروفون خاموش'}</button>
      <button id="togCam" class="${wantCam ? '' : 'ghost'}">${wantCam ? 'دوربین روشن' : 'دوربین خاموش'}</button>` : ''}
    </div>
    <p class="muted">${inCall
      ? (night ? (table.awake === 'مافیا' ? 'شب مافیا: فقط مافیا و گرداننده این تماس را می‌شنوند.' : 'در شب فقط گروه بیدار و گرداننده صدا دارند.')
        : 'صبح: وب‌کم و صدا برای زنده‌ها و گرداننده باز است.')
      : 'برای دیدن چهره و شنیدن صدا وارد تماس شوید. روی localhost یا https میکروفون و دوربین کار می‌کند.'}</p>
  </div>`;

  if (!host && !mine && !playing) {
    html += `<div class="card"><button id="sit">نشستن سر میز</button></div>`;
  }

  if (host) {
    html += `<div class="card"><h2>کنترل گرداننده</h2><div class="choice-grid">`;
    if (!playing) html += `<button id="start" class="wine" ${table.players.length < 4 ? 'disabled' : ''}>پخش نقش‌های قفل‌شده و شروع</button>`;
    else {
      html += `<button id="nightEnd">نتیجه‌ی شب</button><button id="voteStart">شروع رأی‌گیری</button>`;
      if (table.vote) html += `<button id="exec" class="wine">اعلام اعدام</button>`;
      html += `<button id="reset" class="ghost">پایان بازی و بازگشت به لابی میز</button>`;
    }
    html += `<button id="close" class="ghost">بستن میز</button></div>`;
    if (!playing) html += `<p class="muted">حداقل ۴ و حداکثر ${table.max} نفر. الان ${table.players.length} نفر نشسته‌اند. نقش‌ها تصادفی‌اند و بعد از شروع قفل می‌شوند.</p>`;
    html += `</div>`;
  } else if (mine) {
    html += `<div class="card">`;
    if (playing && mine.role === 'شهردار' && mine.alive && !mine.mayorUsed && table.vote) {
      html += `<button id="mayor" class="wine">لغو اعدام امروز</button>`;
    }
    html += `<button id="leave" class="ghost">${playing && !mine.alive ? 'ترک تماشا' : 'ترک میز'}</button></div>`;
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
  on('sit', () => send({ t: 'sit' }));
  on('start', () => send({ t: 'start' }));
  on('nightEnd', () => send({ t: 'resolveNight' }));
  on('voteStart', () => send({ t: 'startVote' }));
  on('exec', () => send({ t: 'execute' }));
  on('reset', () => send({ t: 'endGame' }));
  on('mayor', () => send({ t: 'mayor' }));
  on('leave', () => send({ t: 'leave' }));
  on('close', () => { if (confirm('میز بسته شود؟')) send({ t: 'close' }); });
  on('raiseHand', () => send({ t: 'raiseHand' }));
  on('requestExtra', () => send({ t: 'requestExtra' }));
  on('grantExtra', () => send({ t: 'grantExtra' }));
  on('endFloor', () => send({ t: 'endFloor' }));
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
$('jt').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('jb').click(); });
$('bk').onclick = () => send({ t: 'leave' });
$('copyName').onclick = async () => {
  try {
    await navigator.clipboard.writeText(table ? table.name : '');
    toast('نام میز کپی شد.');
  } catch (e) {
    toast('نام میز: ' + (table ? table.name : ''));
  }
};

function flush(peer) {
  (peer.q || []).forEach((c) => peer.pc.addIceCandidate(c).catch(() => {}));
  peer.q = [];
}

async function mediaOn() {
  try {
    media = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 360 } }
    });
  } catch (e) {
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
      wantCam = false;
      toast('دوربین در دسترس نبود؛ فقط صدا وصل شد.');
    } catch (err) {
      toast('دسترسی به میکروفون یا دوربین ممکن نشد. روی https یا localhost باز کنید.');
      return;
    }
  }
  inCall = true;
  publishMedia();
  send({ t: 'sig', data: { f: me.id, k: 'h' } });
  if (table) {
    renderRoom();
    renderStage();
    applyMedia();
  }
}

function mediaOff() {
  for (const id in peers) {
    peers[id].pc.close();
  }
  peers = {};
  if (media) media.getTracks().forEach((t) => t.stop());
  media = null;
  inCall = false;
  publishMedia();
  if (table) {
    renderRoom();
    renderStage();
  }
}

function makePeer(id) {
  if (peers[id]) return peers[id];
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  const peer = { pc, stream: new MediaStream(), q: [] };
  if (media) media.getTracks().forEach((t) => pc.addTrack(t, media));
  pc.ontrack = (e) => {
    e.streams[0].getTracks().forEach((t) => {
      if (!peer.stream.getTracks().includes(t)) peer.stream.addTrack(t);
    });
    renderStage();
    applyMedia();
  };
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ t: 'sig', data: { f: me.id, t: id, k: 'i', d: e.candidate.toJSON() } });
  };
  return (peers[id] = peer);
}

async function onSignal(x) {
  if (!inCall || !media || !x || x.f === me.id || (x.t && x.t !== me.id)) return;
  if (x.k === 'h' && peers[x.f]) {
    peers[x.f].pc.close();
    delete peers[x.f];
  }
  const peer = makePeer(x.f);
  const pc = peer.pc;
  try {
    if (x.k === 'h') {
      if (me.id < x.f) {
        await pc.setLocalDescription(await pc.createOffer());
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
  const policy = table.media || { canSpeak: false, hear: {}, see: {} };
  const speak = !!(inCall && wantMic && policy.canSpeak);
  const show = !!(inCall && wantCam && policy.canShow);
  if (media) {
    media.getAudioTracks().forEach((t) => { t.enabled = speak; });
    media.getVideoTracks().forEach((t) => { t.enabled = show; });
  }
  for (const id in peers) {
    const audio = peers[id].stream.getAudioTracks();
    const hear = !!policy.hear[id];
    audio.forEach((t) => { t.enabled = hear; });
    const tile = document.querySelector(`[data-pid="${CSS.escape(id)}"] video`);
    if (tile) tile.muted = !hear;
  }
}

clearInterval(tickTimer);
tickTimer = setInterval(() => {
  if (!table || !table.floor) return;
  const left = remainMs();
  const a = $('speechTimer');
  const b = $('speechTimer2');
  if (a) a.textContent = fmtTime(left);
  if (b) b.textContent = fmtTime(left);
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
