// Builds skills.js for Skill Scaling Bench from Path of Building Community data.
//
// Usage: node tools/build-skills.js <PoB src/Data folder copy> [commit]
// The folder must hold: act_str.lua act_dex.lua act_int.lua other.lua glove.lua
// minion.lua Gems.lua SkillStatMap.lua (from src/Data and src/Data/Skills).
// Optional: a Uniques subfolder with src/Data/Uniques/*.lua, used to record
// which unique items grant or trigger each skill. Optional: a Bases subfolder
// (src/Data/Bases/<weapon>.lua) and ModExplicit.lua, for the weapon builder.
//
// It keeps only skills whose damage the page can model: spell hits, attack hits
// and skill damage over time, and records the stats the page cannot model so
// the page can list them.
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./luatable.js');

const dir = process.argv[2];
const commit = process.argv[3] || '';
if (!dir) { console.error('Usage: node tools/build-skills.js <data folder> [commit]'); process.exit(1); }
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');

// Game constants from PoB src/Data/Misc.lua
const EFF_BASE = 3.885209;
const EFF_INC = 0.360246;

const TYPE = { physical: 'phys', fire: 'fire', cold: 'cold', lightning: 'light', chaos: 'chaos' };
const TYPE_NAMES = Object.keys(TYPE).join('|');
const MOD_TYPE = { Physical: 'phys', Fire: 'fire', Cold: 'cold', Lightning: 'light', Chaos: 'chaos' };

/* ---------- load ---------- */
const skills = {};
for (const f of ['act_str', 'act_dex', 'act_int', 'other', 'glove', 'minion']) {
  const s = L.parseSkillsFile(read(f + '.lua'));
  for (const k of Object.keys(s)) { s[k].__file = f; skills[k] = s[k]; }
}
const gems = L.parseReturnTable(read('Gems.lua'));
const statMap = L.parseReturnTable(read('SkillStatMap.lua'));
const gemByEffect = {};
for (const k of Object.keys(gems)) {
  const g = gems[k];
  if (g.grantedEffectId && !gemByEffect[g.grantedEffectId]) gemByEffect[g.grantedEffectId] = g;
}

/* ---------- stat interpretation ---------- */
// Lua tables with keys come back as objects; take their array part.
const listOf = x => Array.isArray(x) ? x : (x && typeof x === 'object') ? Object.keys(x).filter(k => /^d+$/.test(k)).sort((a, b) => a - b).map(k => x[k]) : [];
const refName = r => (r && r.__ref) || '';
const isZero = v => v === undefined || v === null || v === 0;

// Turn one stat into effects the page understands. Returns
// { effects: [{ key, val }] } or { skip: true } (harmless) or { unknown: true }.
function interpret(stat, value, sk) {
  let m;
  if (/^secondary_/.test(stat)) return { unknown: true };
  if ((m = new RegExp('^spell_(minimum|maximum)_(?:base|added)_(' + TYPE_NAMES + ')_damage$').exec(stat)))
    return { effects: [{ key: 'h.' + TYPE[m[2]] + '.' + (m[1] === 'minimum' ? 0 : 1), val: value }] };
  if ((m = new RegExp('^attack_(minimum|maximum)_added_(' + TYPE_NAMES + ')_damage$').exec(stat)))
    return { effects: [{ key: 'h.' + TYPE[m[2]] + '.' + (m[1] === 'minimum' ? 0 : 1), val: value }] };
  if ((m = new RegExp('^(minimum|maximum)_added_(' + TYPE_NAMES + ')_damage_per_level$').exec(stat)))
    return { effects: [{ key: 'h.' + TYPE[m[2]] + '.' + (m[1] === 'minimum' ? 0 : 1), val: value }, { key: 'perLevel', val: 1 }] };
  if ((m = new RegExp('^base_(' + TYPE_NAMES + ')_damage_to_deal_per_minute$').exec(stat)))
    return { effects: [{ key: 'd.' + TYPE[m[1]], val: value / 60 }] };
  // Damage from a share of the character's maximum mana, life or energy shield
  const RES = { mana: 'mana', life: 'life', energy_shield: 'es' };
  if ((m = new RegExp('^(?:added_(' + TYPE_NAMES + ')_damage_to_attacks_equal_to_%_maximum_|(?:attack_skills|skill)_(?:has|have)_added_(' + TYPE_NAMES + ')_damage_equal_to_%_of_maximum_)(mana|life|energy_shield)$').exec(stat)))
    return { effects: [{ key: 'pa.' + RES[m[3]] + '.' + TYPE[m[1] || m[2]], val: value }] };
  if ((m = new RegExp('^(?:spell|skill)_base_(' + TYPE_NAMES + ')_damage_%_maximum_(mana|life|energy_shield)$').exec(stat)))
    return { effects: [{ key: 'pb.' + RES[m[2]] + '.' + TYPE[m[1]], val: value }] };
  if (stat === 'active_skill_additive_spell_damage_modifiers_apply_to_attack_damage_at_%_value') return { effects: [{ key: 'spellToAtk', val: value }] };
  if (stat === 'cluster_burst_spawn_amount') return { effects: [{ key: 'clusters', val: value }] };
  if (stat === 'kinetic_blast_modifiers_to_number_of_projectiles_instead_apply_to_number_of_clusters') return { effects: [{ key: 'projToClusters', val: 1 }] };

  const entry = (sk.statMap && sk.statMap[stat]) || statMap[stat];
  if (!entry || typeof entry !== 'object') return { unknown: true };
  let v = value;
  if (entry.value !== undefined && typeof entry.value === 'number') v = entry.value;
  if (typeof entry.mult === 'number') v *= entry.mult;
  if (typeof entry.div === 'number') v /= entry.div;
  const calls = [];
  for (let i = 1; entry[i] !== undefined; i++) calls.push(entry[i]);
  if (Array.isArray(entry)) calls.push(...entry);
  if (!calls.length) return entry.skillFlag ? { skip: true } : { unknown: true };

  const effects = [];
  for (const c of calls) {
    if (!c || !c.__call) return { unknown: true };
    if (c.__call === 'skill') {
      const nm = c.args[0];
      if (/^dotIs(Spell|Area|Projectile|Attack)$/.test(nm)) { effects.push({ key: nm, val: 1 }); continue; }
      if (/^(Physical|Fire|Cold|Lightning|Chaos)(Min|Max)$/.test(nm)) return { unknown: true };
      continue; // other skill data (duration, radius...) does not change damage here
    }
    if (c.__call !== 'mod') return { unknown: true };
    const [name, type, , flags, kw] = c.args;
    if (c.args.length > 5) return { unknown: true }; // conditional modifier
    const fl = isZero(flags) ? '' : refName(flags).replace('ModFlag.', '');
    const kf = isZero(kw) ? '' : refName(kw).replace('KeywordFlag.', '');
    if ((flags && !fl) || (kw && !kf)) return { unknown: true };
    const e = modEffect(name, type, fl, kf, sk);
    if (!e) return { unknown: true };
    if (e.key) effects.push({ key: e.key, val: v });
  }
  return effects.length ? { effects } : { skip: true };
}

function modEffect(name, type, fl, kf, sk) {
  const bf = sk.baseFlags || {};
  const flagOk = f => !f || (f === 'Spell' && bf.spell) || (f === 'Attack' && bf.attack) || (f === 'Area' && (bf.area || sk.__areaDamage)) ||
    (f === 'Projectile' && bf.projectile) || (f === 'Melee' && bf.melee) || (f === 'Hit');
  let m;
  if (name === 'Damage' && type === 'MORE') {
    if (!flagOk(fl)) return { key: null };
    if (fl === 'Hit' || kf === 'Hit') return { key: 'moreHit' };
    if (!kf) return { key: fl === 'Area' || fl === 'Projectile' ? 'moreHitArea' : 'more' };
    if (kf === 'Ailment') return { key: 'moreAil' };
    if (kf === 'Ignite' || kf === 'Bleed' || kf === 'Poison') return { key: 'more' + kf };
    return null;
  }
  if (name === 'Damage' && type === 'INC' && !kf) return flagOk(fl) ? { key: 'inc' } : { key: null };
  if (name === 'CritChance' && type === 'BASE' && !fl && !kf) return { key: 'critBase' };
  if (name === 'CritChance' && type === 'INC' && !fl && !kf) return { key: 'critInc' };
  if (name === 'CritMultiplier' && type === 'BASE' && !fl && !kf) return { key: 'critMulti' };
  if (name === 'Speed' && (type === 'MORE' || type === 'INC') && !kf) {
    if (fl === 'Cast' && bf.attack) return { key: null };
    if (fl === 'Attack' && !bf.attack) return { key: null };
    return { key: type === 'MORE' ? 'speedMore' : 'speedInc' };
  }
  if ((m = /^SkillPhysicalDamageConvertTo(Fire|Cold|Lightning|Chaos)$/.exec(name)) && type === 'BASE') return { key: 'cv.' + MOD_TYPE[m[1]] };
  if ((m = /^PhysicalDamageGainAs(Fire|Cold|Lightning|Chaos)$/.exec(name)) && type === 'BASE') return { key: 'gx.' + MOD_TYPE[m[1]] };
  if (name === 'EnemyIgniteChance' && type === 'BASE') return { key: 'chIgnite' };
  if (name === 'PoisonChance' && type === 'BASE') return { key: 'chPoison' };
  if (name === 'BleedChance' && type === 'BASE') return { key: 'chBleed' };
  return null;
}

// Stats that never change single-target damage, so they need no note.
const HARMLESS = /^(is_area_damage|base_is_projectile|visual_|quality_display_|display_|console_|damage_cannot_be_reflected|base_skill_show_average_damage|skill_can_|cast_when_hit_|cast_on_|triggered_by_|spell_uncastable|base_deal_no_|active_skill_base_area|active_skill_base_radius|active_skill_area_of_effect|base_skill_area_of_effect|active_skill_projectile_speed|base_projectile_speed|projectile_speed|base_number_of_projectiles|number_of_|base_skill_effect_duration|skill_effect_duration|base_secondary_skill_effect_duration|base_cooldown_speed|totem_|base_number_of_|minion_|emerge_speed|movement|base_movement|.*_radius|.*_movement_speed|.*_area_of_effect|.*_duration|.*_angle|cost|mana_|life_|.*_leech|chance_to_(gain|cast)_|add_.*_charge|.*_charge_on_)/;
const LOOKS_LIKE_DAMAGE = /damage|crit|speed|_final|convert|_as_|ignite|poison|bleed|hit_rate|frequency|multiplier/;

/* ---------- build ---------- */
const out = [];
const skipped = { minion: 0, noDamage: 0, support: 0, hidden: 0 };

for (const id of Object.keys(skills)) {
  const sk = skills[id];
  if (sk.support) { skipped.support++; continue; }
  const gem = gemByEffect[id];
  let src;
  if (gem) {
    if (gem.tags && gem.tags.support) { skipped.support++; continue; }
    src = /^Vaal /.test(gem.name) ? 'vaal' : (gem.variantId && /Alt[XYZ]?$/.test(gem.variantId)) ? 'trans' : 'gem';
  } else if (sk.fromItem) src = 'item';
  else { skipped.hidden++; continue; }

  const bf = sk.baseFlags || {};
  const st = listOf(sk.stats);
  const cs = listOf(sk.constantStats);
  sk.__areaDamage = st.includes('is_area_damage') || cs.some(c => c[0] === 'is_area_damage');
  if (st.includes('base_deal_no_damage') || cs.some(c => c[0] === 'base_deal_no_damage')) { skipped.noDamage++; continue; }
  if (bf.minion && !bf.spell && !bf.attack) { skipped.minion++; continue; }

  const types = Object.keys(sk.skillTypes || {}).map(t => t.replace('SkillType.', ''));
  const levelNums = Object.keys(sk.levels || {}).map(Number).filter(n => n > 0).sort((a, b) => a - b);
  if (!levelNums.length) { skipped.noDamage++; continue; }
  const keep = src === 'item' ? levelNums : levelNums.filter(n => n <= 30);

  const unknown = new Set();
  const dotFlags = {};
  listOf(sk.baseMods).forEach(c => {
    if (c && c.__call === 'skill' && /^dotIs(Spell|Area|Projectile|Attack)$/.test(c.args[0])) dotFlags[c.args[0]] = 1;
  });

  const levels = keep.map(n => {
    const lv = sk.levels[n];
    const actorLevel = lv.levelRequirement !== undefined ? lv.levelRequirement : 1;
    const avail = (EFF_BASE + EFF_INC * (actorLevel - 1)) * (sk.baseEffectiveness || 1) * Math.pow(1 + (sk.incrementalEffectiveness || 0), actorLevel - 1);
    const r = {};
    const add = (key, val) => { r[key] = (r[key] || 0) + val; };
    const apply = (stat, value) => {
      const res = interpret(stat, value, sk);
      if (res.effects) res.effects.forEach(e => {
        if (/^dotIs/.test(e.key)) dotFlags[e.key] = 1;
        else if (e.key === 'perLevel') r.perLevel = 1;
        else add(e.key, e.val);
      });
      else if (res.unknown && !HARMLESS.test(stat) && LOOKS_LIKE_DAMAGE.test(stat)) unknown.add(stat);
    };
    st.forEach((stat, i) => {
      let value = lv[i + 1];
      if (value === undefined) value = 1;
      const interp = lv.statInterpolation && lv.statInterpolation[i];
      if (interp === 3) value = Math.round(avail * value);
      apply(stat, value);
    });
    cs.forEach(([stat, value]) => apply(stat, value));
    if (lv.damageEffectiveness !== undefined) r.eff = Math.round(lv.damageEffectiveness * 1000) / 10;
    if (lv.baseMultiplier !== undefined) r.bm = Math.round(lv.baseMultiplier * 1000) / 10;
    if (lv.critChance !== undefined) r.crit = lv.critChance;
    if (lv.attackSpeedMultiplier !== undefined) r.asm = lv.attackSpeedMultiplier;
    if (lv.attackTime !== undefined) r.at = lv.attackTime;
    if (lv.cooldown !== undefined) r.cd = lv.cooldown;
    r.req = actorLevel;
    return r;
  });

  // Quality: modelled effects per 1% quality
  const qual = {};
  const qualityUnknown = new Set();
  listOf(sk.qualityStats).forEach(([stat, per]) => {
    const res = interpret(stat, per, sk);
    if (res.effects) res.effects.forEach(e => { if (!/^(h|d)\./.test(e.key) && !/^dotIs/.test(e.key)) qual[e.key] = (qual[e.key] || 0) + e.val; });
    else if (res.unknown && !/^(quality_display_|visual_|display_|console_)/.test(stat)) qualityUnknown.add(stat);
  });

  // Hit damage pairs: turn h.fire.0 / h.fire.1 into h.fire = [min, max]
  levels.forEach(r => {
    for (const k of Object.keys(r)) {
      const m = /^h\.(\w+)\.([01])$/.exec(k);
      if (!m) continue;
      r['h.' + m[1]] = r['h.' + m[1]] || [0, 0];
      r['h.' + m[1]][+m[2]] = r[k];
      delete r[k];
    }
  });

  const hasHit = levels.some(r => Object.keys(r).some(k => /^h\./.test(k)));
  const hasDot = levels.some(r => Object.keys(r).some(k => /^d\./.test(k)));
  let kind;
  if (bf.attack) kind = 'attack';
  else if (hasHit) kind = 'spell';
  else if (hasDot) kind = 'dot';
  else { skipped.noDamage++; continue; }

  const trig = types.includes('Triggered') || types.includes('InbuiltTrigger') ||
    cs.some(c => /^(cast_when_hit_%|cast_on_|chance_to_cast_on_|attack_trigger_)/.test(c[0]));

  // Split per-level values into constants and level arrays
  const allKeys = new Set();
  levels.forEach(r => Object.keys(r).forEach(k => allKeys.add(k)));
  const C = {}, V = {};
  allKeys.forEach(k => {
    const vals = levels.map(r => (r[k] === undefined ? null : r[k]));
    const same = vals.every(v => JSON.stringify(v) === JSON.stringify(vals[0]));
    if (same) { if (vals[0] !== null) C[k] = vals[0]; } else V[k] = vals;
  });

  const tags = [];
  ['spell', 'attack', 'melee', 'projectile', 'area', 'duration', 'totem', 'trap', 'mine', 'brand', 'channelling'].forEach(t => {
    if (bf[t] || (t === 'area' && sk.__areaDamage)) tags.push(t);
  });
  if (types.includes('Channel')) tags.includes('channelling') || tags.push('channelling');
  if (types.includes('Brand') && !tags.includes('brand')) tags.push('brand');
  if (trig) tags.push('triggered');
  if (types.includes('Cooldown') && !tags.includes('cooldown')) tags.push('cooldown');

  const rec = { id, n: (gem && gem.name) || sk.name, src, k: kind, tags, lv: keep };
  if (kind === 'attack' && sk.weaponTypes && typeof sk.weaponTypes === 'object') {
    const wt = Object.keys(sk.weaponTypes).filter(t => sk.weaponTypes[t] && t !== 'Fishing Rod');
    if (wt.length) rec.wt = wt;
  }
  if (kind === 'spell' || kind === 'dot') rec.ct = sk.castTime;
  if (Object.keys(dotFlags).length) rec.dotFlags = Object.keys(dotFlags).map(k => k.replace('dotIs', '').toLowerCase());
  if (Object.keys(qual).length) rec.q = qual;
  if (Object.keys(C).length) rec.c = C;
  if (Object.keys(V).length) rec.v = V;
  if (unknown.size) rec.nm = Array.from(unknown).sort();
  if (qualityUnknown.size) rec.qnm = Array.from(qualityUnknown).sort();
  if (listOf(sk.parts).length > 1) rec.parts = listOf(sk.parts).map(p => p.name).filter(Boolean);
  out.push(rec);
}

/* ---------- unique items that grant or trigger these skills ---------- */
// Reads <data folder>/Uniques/*.lua if present. Each unique is a [[ ... ]] text
// block: name, base type, then its modifier lines.
const uniqDir = path.join(dir, 'Uniques');
let itemLinks = 0;
if (fs.existsSync(uniqDir)) {
  const byName = {};
  out.forEach(r => { (byName[r.n.toLowerCase()] = byName[r.n.toLowerCase()] || []).push(r); });
  const names = Object.keys(byName).sort((a, b) => b.length - a.length);
  const grantRe = /\b(?:Grants|Triggers?|Casts?)\s+Level\s+(\d+)\s+(.+)$/i;
  for (const f of fs.readdirSync(uniqDir).filter(x => x.endsWith('.lua')).sort()) {
    const src = fs.readFileSync(path.join(uniqDir, f), 'utf8');
    const blocks = src.match(/\[\[([\s\S]*?)\]\]/g) || [];
    blocks.forEach(b => {
      const lines = b.slice(2, -2).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length < 2) return;
      const item = lines[0], base = lines[1];
      const seen = new Set();
      lines.slice(2).forEach(raw => {
        const line = raw.replace(/^(\{[^}]*\})+/, '').trim();
        const m = grantRe.exec(line);
        if (!m) return;
        const level = +m[1];
        const rest = m[2].toLowerCase();
        const nm = names.find(n => rest === n || rest.startsWith(n + ' ') || rest.startsWith(n + ','));
        if (!nm) return;
        let recs = byName[nm];
        const exact = recs.filter(r => r.lv.includes(level));
        if (exact.length) recs = exact;
        recs.forEach(r => {
          const key = r.id + '|' + item;
          if (seen.has(key)) return;
          seen.add(key);
          r.items = r.items || [];
          if (!r.items.some(x => x.n === item)) { r.items.push({ n: item, b: base, l: level }); itemLinks++; }
        });
      });
    });
  }
}

out.sort((a, b) => a.n.localeCompare(b.n));
const weapons = require('./weapons.js').build(dir);
if (weapons) console.log('weapons:', weapons.bases.length, 'bases,', Object.keys(weapons.mods).length, 'mods,', Object.keys(weapons.sigs).length, 'mod pools');
const meta = { source: 'Path of Building Community (PathOfBuildingCommunity/PathOfBuilding, dev branch)', commit, built: new Date().toISOString().slice(0, 10), count: out.length };
const js = '// Generated by tools/build-skills.js from Path of Building Community data. Do not edit by hand.\n' +
  '// Skill and item data (c) Grinding Gear Games.\n' +
  'window.POE_SKILLS = ' + JSON.stringify({ meta, skills: out, weapons }) + ';\n';
const dest = path.join(__dirname, '..', 'skills.js');
fs.writeFileSync(dest, js);
console.log('Wrote', dest, (js.length / 1024).toFixed(0) + ' KB', out.length, 'skills; skipped', JSON.stringify(skipped));
const bySrc = {}, byKind = {};
out.forEach(s => { bySrc[s.src] = (bySrc[s.src] || 0) + 1; byKind[s.k] = (byKind[s.k] || 0) + 1; });
console.log('by source', JSON.stringify(bySrc), 'by kind', JSON.stringify(byKind));
console.log('item links', itemLinks, '; item skills without a known item:',
  out.filter(s => s.src === 'item' && !s.items).map(s => s.n).join(', ') || 'none');
