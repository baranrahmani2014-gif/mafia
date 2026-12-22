/** نقش‌ها و ترکیب‌های ۴ تا ۲۰ نفر (بدون گرداننده) */

const ROLES = {
  citizen: {
    id: 'citizen',
    name: 'شهروند ساده',
    team: 'town',
    description: 'توانایی شبانه ندارد؛ با بحث و رأی‌گیری مافیا را پیدا کنید.',
    phase: 'passive',
    uses: 'unlimited',
    priority: 0,
    investigationResult: 'town',
    winCondition: 'town'
  },
  detective: {
    id: 'detective',
    name: 'کارآگاه',
    team: 'town',
    description: 'هر شب یک بازیکن را استعلام می‌کند. رئیس مافیا در استعلام معمولی «شهروند» نشان داده می‌شود.',
    phase: 'night',
    uses: 'unlimited',
    priority: 20,
    investigationResult: 'town',
    winCondition: 'town'
  },
  doctor: {
    id: 'doctor',
    name: 'پزشک',
    team: 'town',
    description: 'هر شب یک نفر را نجات می‌دهد. دو شب متوالی یک نفر را نجات نمی‌دهد؛ خودش را حداکثر یک بار نجات می‌دهد.',
    phase: 'night',
    uses: 'unlimited',
    priority: 10,
    investigationResult: 'town',
    winCondition: 'town'
  },
  bodyguard: {
    id: 'bodyguard',
    name: 'محافظ',
    team: 'town',
    description: 'هر شب از یک نفر محافظت می‌کند و اولین حمله شبانه به او را خنثی می‌کند. دو شب متوالی از یک نفر محافظت نمی‌کند.',
    phase: 'night',
    uses: 'unlimited',
    priority: 10,
    investigationResult: 'town',
    winCondition: 'town'
  },
  sniper: {
    id: 'sniper',
    name: 'تک‌تیرانداز',
    team: 'town',
    description: 'یک بار در کل بازی شبانه شلیک می‌کند. اگر هدف شهروند باشد هم حذف می‌شود؛ با احتیاط استفاده کنید.',
    phase: 'night',
    uses: 1,
    priority: 40,
    investigationResult: 'town',
    winCondition: 'town'
  },
  tough: {
    id: 'tough',
    name: 'جان‌سخت',
    team: 'town',
    description: 'اولین حمله عادی مافیا به او بی‌اثر است. در برابر رأی روز و قاتل مستقل مصون نیست.',
    phase: 'passive',
    uses: 1,
    priority: 0,
    investigationResult: 'town',
    winCondition: 'town'
  },
  mayor: {
    id: 'mayor',
    name: 'شهردار',
    team: 'town',
    description: 'در رأی‌گیری روز، رأی او دو رأی حساب می‌شود.',
    phase: 'day',
    uses: 'unlimited',
    priority: 0,
    investigationResult: 'town',
    winCondition: 'town'
  },
  judge: {
    id: 'judge',
    name: 'قاضی',
    team: 'town',
    description: 'یک بار پس از اعلام نتیجه رأی‌گیری و پیش از اعدام، می‌تواند رأی‌گیری را باطل کند.',
    phase: 'day',
    uses: 1,
    priority: 0,
    investigationResult: 'town',
    winCondition: 'town'
  },
  reporter: {
    id: 'reporter',
    name: 'خبرنگار',
    team: 'town',
    description: 'یک بار در شب می‌پرسد آیا یک بازیکن مشخص شب گذشته هدف حمله مافیا بوده یا نه (فقط بله/خیر).',
    phase: 'night',
    uses: 1,
    priority: 50,
    investigationResult: 'town',
    winCondition: 'town'
  },
  willmaker: {
    id: 'willmaker',
    name: 'وصیت‌کننده',
    team: 'town',
    description: 'اگر با رأی روز حذف شود، یک پیام کوتاه عمومی برای شهر باقی می‌گذارد.',
    phase: 'day',
    uses: 1,
    priority: 0,
    investigationResult: 'town',
    winCondition: 'town'
  },
  mafioso: {
    id: 'mafioso',
    name: 'مافیای ساده',
    team: 'mafia',
    description: 'همراه تیم مافیا هدف شبانه را انتخاب می‌کند.',
    phase: 'night',
    uses: 'unlimited',
    priority: 30,
    investigationResult: 'mafia',
    winCondition: 'mafia'
  },
  godfather: {
    id: 'godfather',
    name: 'رئیس مافیا',
    team: 'mafia',
    description: 'در انتخاب هدف شبانه نقش دارد؛ در استعلام کارآگاه معمولی شهروند نمایش داده می‌شود.',
    phase: 'night',
    uses: 'unlimited',
    priority: 30,
    investigationResult: 'town',
    winCondition: 'mafia'
  },
  mafiaDoctor: {
    id: 'mafiaDoctor',
    name: 'دکتر مافیا',
    team: 'mafia',
    description: 'هر شب یک عضو مافیا را نجات می‌دهد. دو شب متوالی یک نفر را نجات نمی‌دهد؛ خودش را حداکثر یک بار نجات می‌دهد.',
    phase: 'night',
    uses: 'unlimited',
    priority: 10,
    investigationResult: 'mafia',
    winCondition: 'mafia'
  },
  silencer: {
    id: 'silencer',
    name: 'سایلنسر',
    team: 'mafia',
    description: 'هر شب یک بازیکن را ساکت می‌کند تا روز بعد نتواند صحبت کند. دو شب متوالی یک نفر را ساکت نمی‌کند.',
    phase: 'night',
    uses: 'unlimited',
    priority: 25,
    investigationResult: 'mafia',
    winCondition: 'mafia'
  },
  poisoner: {
    id: 'poisoner',
    name: 'سم‌ساز',
    team: 'mafia',
    description: 'یک بار یک بازیکن را مسموم می‌کند؛ هدف در پایان شب بعد حذف می‌شود مگر پزشک در شب آخر درمانش کند.',
    phase: 'night',
    uses: 1,
    priority: 35,
    investigationResult: 'mafia',
    winCondition: 'mafia'
  },
  negotiator: {
    id: 'negotiator',
    name: 'مذاکره‌کننده',
    team: 'mafia',
    description: 'یک بار یک شهروند ساده را به مافیا دعوت می‌کند (جای خالی در تیم لازم است).',
    phase: 'night',
    uses: 1,
    priority: 45,
    investigationResult: 'mafia',
    winCondition: 'mafia'
  },
  forger: {
    id: 'forger',
    name: 'جاعل',
    team: 'mafia',
    description: 'یک بار استعلام کارآگاه درباره یک عضو مافیا را به‌صورت «شهروند» نمایش می‌دهد.',
    phase: 'night',
    uses: 1,
    priority: 15,
    investigationResult: 'mafia',
    winCondition: 'mafia'
  },
  joker: {
    id: 'joker',
    name: 'جوکر',
    team: 'independent',
    description: 'توانایی شبانه ندارد. اگر با رأی روز حذف شود فوراً برنده مستقل می‌شود؛ با حذف شبانه برنده نمی‌شود.',
    phase: 'passive',
    uses: 0,
    priority: 0,
    investigationResult: 'town',
    winCondition: 'joker'
  },
  serialKiller: {
    id: 'serialKiller',
    name: 'قاتل سریالی',
    team: 'independent',
    description: 'هر شب یک بازیکن را برای حذف انتخاب می‌کند. وقتی آخرین بازیکن زنده باشد برنده می‌شود.',
    phase: 'night',
    uses: 'unlimited',
    priority: 40,
    investigationResult: 'town',
    winCondition: 'serial'
  }
};

/** ترکیب دقیق نقش‌ها برای n بازیکن (آرایه id نقش) */
const SETUPS = {
  4: ['mafioso', 'detective', 'doctor', 'citizen'],
  5: ['mafioso', 'detective', 'doctor', 'citizen', 'citizen'],
  6: ['godfather', 'mafioso', 'detective', 'doctor', 'citizen', 'citizen'],
  7: ['godfather', 'mafioso', 'detective', 'doctor', 'bodyguard', 'citizen', 'citizen'],
  8: ['godfather', 'mafioso', 'detective', 'doctor', 'bodyguard', 'mayor', 'citizen', 'citizen'],
  9: ['godfather', 'mafiaDoctor', 'mafioso', 'detective', 'doctor', 'bodyguard', 'citizen', 'citizen', 'citizen'],
  10: ['godfather', 'mafiaDoctor', 'mafioso', 'detective', 'doctor', 'bodyguard', 'mayor', 'citizen', 'citizen', 'citizen'],
  11: ['godfather', 'mafiaDoctor', 'mafioso', 'detective', 'doctor', 'bodyguard', 'mayor', 'joker', 'citizen', 'citizen', 'citizen'],
  12: ['godfather', 'mafiaDoctor', 'silencer', 'mafioso', 'detective', 'doctor', 'bodyguard', 'mayor', 'joker', 'citizen', 'citizen', 'citizen'],
  13: ['godfather', 'mafiaDoctor', 'silencer', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'joker', 'citizen', 'citizen', 'citizen'],
  14: ['godfather', 'mafiaDoctor', 'silencer', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'reporter', 'joker', 'forger', 'citizen', 'citizen'],
  15: ['godfather', 'mafiaDoctor', 'silencer', 'poisoner', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'reporter', 'joker', 'forger', 'citizen', 'citizen'],
  16: ['godfather', 'mafiaDoctor', 'silencer', 'poisoner', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'judge', 'reporter', 'joker', 'forger', 'negotiator', 'citizen'],
  17: ['godfather', 'mafiaDoctor', 'silencer', 'poisoner', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'judge', 'reporter', 'joker', 'serialKiller', 'forger', 'negotiator', 'citizen'],
  18: ['godfather', 'mafiaDoctor', 'silencer', 'poisoner', 'mafioso', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'judge', 'reporter', 'joker', 'serialKiller', 'forger', 'negotiator', 'citizen'],
  19: ['godfather', 'mafiaDoctor', 'silencer', 'poisoner', 'mafioso', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'judge', 'reporter', 'willmaker', 'joker', 'serialKiller', 'forger', 'negotiator', 'citizen'],
  20: ['godfather', 'mafiaDoctor', 'silencer', 'poisoner', 'mafioso', 'mafioso', 'detective', 'doctor', 'bodyguard', 'tough', 'mayor', 'judge', 'reporter', 'willmaker', 'sniper', 'joker', 'serialKiller', 'forger', 'negotiator', 'citizen']
};

// fix setups that need exact counts - verify lengths
function assertSetups() {
  for (let n = 4; n <= 20; n++) {
    if (!SETUPS[n] || SETUPS[n].length !== n) {
      throw new Error('Bad setup for ' + n + ': ' + (SETUPS[n] && SETUPS[n].length));
    }
  }
}
assertSetups();

const NIGHT_GROUPS = [
  { id: 'mafia', label: 'مافیا', match: (r) => r.team === 'mafia' },
  { id: 'doctor', label: 'پزشک', match: (r) => r.id === 'doctor' },
  { id: 'bodyguard', label: 'محافظ', match: (r) => r.id === 'bodyguard' },
  { id: 'detective', label: 'کارآگاه', match: (r) => r.id === 'detective' },
  { id: 'mafiaDoctor', label: 'دکتر مافیا', match: (r) => r.id === 'mafiaDoctor' },
  { id: 'silencer', label: 'سایلنسر', match: (r) => r.id === 'silencer' },
  { id: 'poisoner', label: 'سم‌ساز', match: (r) => r.id === 'poisoner' },
  { id: 'negotiator', label: 'مذاکره‌کننده', match: (r) => r.id === 'negotiator' },
  { id: 'forger', label: 'جاعل', match: (r) => r.id === 'forger' },
  { id: 'reporter', label: 'خبرنگار', match: (r) => r.id === 'reporter' },
  { id: 'sniper', label: 'تک‌تیرانداز', match: (r) => r.id === 'sniper' },
  { id: 'serialKiller', label: 'قاتل سریالی', match: (r) => r.id === 'serialKiller' }
];

function roleById(id) {
  return ROLES[id] || null;
}

function roleByName(name) {
  return Object.values(ROLES).find((r) => r.name === name) || null;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function dealForCount(n, customIds) {
  const base = customIds && customIds.length === n ? customIds.slice() : (SETUPS[n] || null);
  if (!base) throw new Error('No setup for ' + n);
  return shuffle(base);
}

function compositionSummary(ids) {
  const counts = {};
  for (const id of ids) {
    const r = ROLES[id];
    const name = r ? r.name : id;
    counts[name] = (counts[name] || 0) + 1;
  }
  return Object.keys(counts).map((k) => (counts[k] > 1 ? counts[k] + '× ' : '') + k).join('، ');
}

function setupPreview(n) {
  const ids = SETUPS[n] || [];
  return {
    count: n,
    roles: ids.map((id) => ROLES[id].name),
    summary: compositionSummary(ids),
    mafia: ids.filter((id) => ROLES[id].team === 'mafia').length,
    town: ids.filter((id) => ROLES[id].team === 'town').length,
    independent: ids.filter((id) => ROLES[id].team === 'independent').length
  };
}

function validateCustom(ids) {
  if (!Array.isArray(ids) || ids.length < 4 || ids.length > 20) return 'تعداد نقش‌ها باید بین ۴ تا ۲۰ باشد.';
  const uniqOnce = ['godfather', 'detective', 'doctor', 'joker', 'serialKiller', 'judge', 'reporter', 'willmaker', 'sniper', 'forger', 'negotiator', 'silencer', 'poisoner', 'mafiaDoctor', 'bodyguard', 'tough', 'mayor'];
  for (const id of uniqOnce) {
    if (ids.filter((x) => x === id).length > 1) return 'نقش تکراری غیرمجاز: ' + ROLES[id].name;
  }
  for (const id of ids) if (!ROLES[id]) return 'نقش ناشناخته: ' + id;
  return '';
}

module.exports = {
  ROLES,
  SETUPS,
  NIGHT_GROUPS,
  roleById,
  roleByName,
  dealForCount,
  compositionSummary,
  setupPreview,
  validateCustom,
  shuffle
};
