const { ROLES, NIGHT_GROUPS, roleById } = require('./roles');

function isMafia(p) {
  const r = roleById(p.roleId);
  return !!(r && r.team === 'mafia');
}

function isTown(p) {
  const r = roleById(p.roleId);
  return !!(r && r.team === 'town');
}

function isIndependent(p) {
  const r = roleById(p.roleId);
  return !!(r && r.team === 'independent');
}

function aliveList(table) {
  return [...table.players.values()].filter((p) => p.alive !== false);
}

function majorityTarget(players, pred) {
  const counts = {};
  for (const p of players) {
    if (p.alive === false || !p.target || !pred(p)) continue;
    counts[p.target] = (counts[p.target] || 0) + 1;
  }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
}

function nightGroupsPresent(table) {
  const alive = aliveList(table);
  return NIGHT_GROUPS.filter((g) => alive.some((p) => g.match(roleById(p.roleId) || {}))).map((g) => ({
    id: g.id,
    label: g.label
  }));
}

function playerInGroup(p, groupId) {
  const r = roleById(p.roleId);
  if (!r) return false;
  const g = NIGHT_GROUPS.find((x) => x.id === groupId);
  return !!(g && g.match(r));
}

function investigateResult(table, detective, targetId) {
  const target = table.players.get(targetId);
  if (!target) return 'نامشخص';
  const role = roleById(target.roleId);
  let result = role && role.investigationResult === 'mafia' ? 'مافیا' : 'شهروند';
  if (table.forgeInquiry && table.forgeInquiry.targetId === targetId) result = 'شهروند';
  return result;
}

/**
 * اجرای شب با اولویت: محافظت → جعل/استعلام → سایلنسر → سم → شلیک‌ها → حمله مافیا → جذب → خبرنگار
 */
function resolveNight(table) {
  const players = [...table.players.values()];
  const notes = [];
  const dead = new Set();
  const protectedIds = new Set();
  const healedIds = new Set();

  const doctor = players.find((p) => p.alive !== false && p.roleId === 'doctor' && p.target);
  const bodyguard = players.find((p) => p.alive !== false && p.roleId === 'bodyguard' && p.target);
  const mafiaDoc = players.find((p) => p.alive !== false && p.roleId === 'mafiaDoctor' && p.target);
  const silencer = players.find((p) => p.alive !== false && p.roleId === 'silencer' && p.target);
  const poisoner = players.find((p) => p.alive !== false && p.roleId === 'poisoner' && p.target && !p.poisonUsed);
  const sniper = players.find((p) => p.alive !== false && p.roleId === 'sniper' && p.target && !p.sniperUsed);
  const serial = players.find((p) => p.alive !== false && p.roleId === 'serialKiller' && p.target);
  const negotiator = players.find((p) => p.alive !== false && p.roleId === 'negotiator' && p.target && !p.negotiateUsed);
  const forger = players.find((p) => p.alive !== false && p.roleId === 'forger' && p.target && !p.forgeUsed);
  const reporter = players.find((p) => p.alive !== false && p.roleId === 'reporter' && p.target && !p.reporterUsed);
  const detective = players.find((p) => p.alive !== false && p.roleId === 'detective' && p.target);

  const prevMafiaTarget = table.lastMafiaTarget || '';

  // clear silence from previous day; new silence may be applied below
  for (const p of players) p.silenced = false;

  if (doctor) {
    if (doctor.lastHealId === doctor.target) {
      notes.push('پزشک نتوانست دو شب متوالی یک نفر را نجات دهد');
    } else if (doctor.target === doctor.id && doctor.savedSelf) {
      notes.push('پزشک قبلاً خودش را نجات داده بود');
    } else {
      healedIds.add(doctor.target);
      doctor.lastHealId = doctor.target;
      if (doctor.target === doctor.id) doctor.savedSelf = true;
    }
  }

  if (bodyguard) {
    if (bodyguard.lastGuardId === bodyguard.target) {
      notes.push('محافظ نتوانست دو شب متوالی از یک نفر محافظت کند');
    } else {
      protectedIds.add(bodyguard.target);
      bodyguard.lastGuardId = bodyguard.target;
    }
  }

  if (mafiaDoc) {
    const t = table.players.get(mafiaDoc.target);
    if (!t || !isMafia(t)) {
      notes.push('دکتر مافیا فقط عضو مافیا را نجات می‌دهد');
    } else if (mafiaDoc.lastHealId === mafiaDoc.target) {
      notes.push('دکتر مافیا دو شب متوالی یک نفر را نجات نداد');
    } else if (mafiaDoc.target === mafiaDoc.id && mafiaDoc.savedSelf) {
      notes.push('دکتر مافیا قبلاً خودش را نجات داده بود');
    } else {
      healedIds.add(mafiaDoc.target);
      mafiaDoc.lastHealId = mafiaDoc.target;
      if (mafiaDoc.target === mafiaDoc.id) mafiaDoc.savedSelf = true;
    }
  }

  if (forger) {
    const t = table.players.get(forger.target);
    if (t && isMafia(t)) {
      table.forgeInquiry = { targetId: forger.target };
      forger.forgeUsed = true;
    }
  }

  if (detective) {
    const shown = investigateResult(table, detective, detective.target);
    const t = table.players.get(detective.target);
    table.inquiry = {
      detectiveId: detective.id,
      targetId: detective.target,
      targetName: t ? t.name : '',
      result: shown
    };
  }
  table.forgeInquiry = null;

  if (silencer) {
    if (silencer.lastSilenceId === silencer.target) {
      notes.push('سایلنسر دو شب متوالی یک نفر را ساکت نکرد');
    } else {
      const t = table.players.get(silencer.target);
      if (t && t.alive !== false) {
        t.silenced = true;
        silencer.lastSilenceId = silencer.target;
        notes.push(t.name + ' فردا ساکت است');
      }
    }
  }

  // poison tick from previous nights
  for (const p of players) {
    if (p.alive !== false && p.poisoned) {
      if (healedIds.has(p.id)) {
        p.poisoned = false;
        p.poisonTicks = 0;
        notes.push('پزشک مسمومیت ' + p.name + ' را درمان کرد');
      } else {
        p.poisonTicks = (p.poisonTicks || 0) - 1;
        if (p.poisonTicks <= 0) dead.add(p.id);
      }
    }
  }

  if (poisoner) {
    const t = table.players.get(poisoner.target);
    if (t && t.alive !== false && !t.poisoned) {
      t.poisoned = true;
      t.poisonTicks = 1;
      poisoner.poisonUsed = true;
      notes.push(t.name + ' مسموم شد');
    }
  }

  function tryKill(targetId, { ignoreTough } = {}) {
    if (!targetId || dead.has(targetId)) return false;
    if (healedIds.has(targetId) || protectedIds.has(targetId)) return false;
    const victim = table.players.get(targetId);
    if (!victim || victim.alive === false) return false;
    if (!ignoreTough && victim.roleId === 'tough' && !victim.armorUsed) {
      victim.armorUsed = true;
      notes.push(victim.name + ' با جان‌سختی از حمله جان سالم به در برد');
      return false;
    }
    dead.add(targetId);
    return true;
  }

  if (sniper) {
    tryKill(sniper.target, { ignoreTough: true });
    sniper.sniperUsed = true;
  }

  if (serial) {
    tryKill(serial.target, { ignoreTough: true });
  }

  const mafiaKill = majorityTarget(players, isMafia);
  table.lastMafiaTarget = mafiaKill || '';
  if (mafiaKill) tryKill(mafiaKill, { ignoreTough: false });

  if (negotiator) {
    const t = table.players.get(negotiator.target);
    if (t && t.alive !== false && t.roleId === 'citizen') {
      t.roleId = 'mafioso';
      t.role = ROLES.mafioso.name;
      negotiator.negotiateUsed = true;
      notes.push(t.name + ' به تیم مافیا پیوست');
    }
  }

  if (reporter) {
    const asked = reporter.target;
    const yes = prevMafiaTarget === asked;
    const t = table.players.get(asked);
    table.reporterResult = {
      reporterId: reporter.id,
      targetId: asked,
      targetName: t ? t.name : '',
      answer: yes ? 'بله' : 'خیر'
    };
    reporter.reporterUsed = true;
  }

  for (const p of players) p.target = '';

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
  table.floor = null;
  table.pendingLynch = null;
  table.defense = null;
  table.announce = names.length ? 'امشب کشته شد: ' + names.join('، ') : 'امشب کسی کشته نشد';
  if (notes.length) table.announce += ' — ' + notes.join('؛ ');
  table.nightLog = table.announce;
  table.nightHistory = table.nightHistory || [];
  table.nightHistory.push({
    at: Date.now(),
    text: table.announce,
    dead: names.slice(),
    notes: notes.slice(),
    mafiaTarget: table.lastMafiaTarget || ''
  });
  if (table.nightHistory.length > 24) table.nightHistory = table.nightHistory.slice(-24);
  return names;
}

function voteWeight(p) {
  if (p.alive === false) return 0;
  return p.roleId === 'mayor' ? 2 : 1;
}

function voteTally(table) {
  const counts = {};
  for (const p of table.players.values()) {
    if (p.alive === false || !p.vt) continue;
    counts[p.vt] = (counts[p.vt] || 0) + voteWeight(p);
  }
  return counts;
}

function winnerOf(table) {
  if (table.phase !== 'playing') return '';
  if (table.jokerWin) return 'جوکر برنده مستقل شد';
  const alive = aliveList(table);
  if (alive.length === 1 && alive[0].roleId === 'serialKiller') return 'قاتل سریالی برنده شد';
  if (alive.length === 0) return 'همه حذف شدند';
  const mf = alive.filter(isMafia).length;
  const others = alive.length - mf;
  if (mf === 0 && !alive.some((p) => p.roleId === 'serialKiller')) return 'شهروندان برنده شدند';
  if (mf > 0 && mf >= others) return 'مافیا برنده شد';
  return '';
}

function mediaGroupLabel(awake) {
  const g = NIGHT_GROUPS.find((x) => x.id === awake);
  return g ? g.label : awake;
}

module.exports = {
  isMafia,
  isTown,
  isIndependent,
  aliveList,
  nightGroupsPresent,
  playerInGroup,
  resolveNight,
  voteTally,
  voteWeight,
  winnerOf,
  mediaGroupLabel,
  investigateResult,
  ROLES
};
