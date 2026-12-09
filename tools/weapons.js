// Weapon bases and the explicit modifiers that can roll on them, for the
// page's weapon builder. Reads PoB's src/Data/Bases/<weapon>.lua files and
// src/Data/ModExplicit.lua. Only modifiers with at least one line the page can
// use are kept.
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./luatable.js');

const ITEM_LEVEL = 84;
const TYPE_ORDER = ['Wand', 'Bow', 'Claw', 'Dagger', 'One Handed Sword', 'Thrusting One Handed Sword', 'Two Handed Sword',
  'One Handed Axe', 'Two Handed Axe', 'One Handed Mace', 'Sceptre', 'Two Handed Mace', 'Staff'];
const DMG = { Physical: 'phys', Fire: 'fire', Cold: 'cold', Lightning: 'light', Chaos: 'chaos' };

// A number in mod text: 12, 1.5 or (8-12). Returns [low, high].
const NUM = '(\\(-?[\\d.]+-[\\d.]+\\)|-?[\\d.]+)';
function range(tok) {
  const m = /^\((-?[\d.]+)-([\d.]+)\)$/.exec(tok);
  return m ? [+m[1], +m[2]] : [+tok, +tok];
}

// One line of mod text to an effect, or null if the page can't use it.
// Local effects change the weapon itself; "g" effects add to a scaling stat.
function lineEffect(line) {
  let m;
  if ((m = new RegExp('^Adds ' + NUM + ' to ' + NUM + ' (Physical|Fire|Cold|Lightning|Chaos) Damage$').exec(line)))
    return { k: 'add', t: DMG[m[3]], lo: range(m[1]), hi: range(m[2]) };
  if ((m = new RegExp('^Adds ' + NUM + ' to ' + NUM + ' (Physical|Fire|Cold|Lightning|Chaos) Damage to (?:Spells and Attacks|Attacks)$').exec(line)))
    return { k: 'gadd', t: DMG[m[3]], lo: range(m[1]), hi: range(m[2]) };
  if ((m = new RegExp('^' + NUM + '% increased Physical Damage$').exec(line))) return { k: 'lphys', v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased Attack Speed$').exec(line))) return { k: 'las', v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased Critical Strike Chance$').exec(line))) return { k: 'lcc', v: range(m[1]) };
  if ((m = new RegExp('^\\+' + NUM + '% to Global Critical Strike Multiplier$').exec(line))) return { k: 'g', s: 'critMulti', v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased Spell Damage$').exec(line))) return { k: 'g', s: 'incSpell', v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased Elemental Damage(?: with Attack Skills)?$').exec(line))) return { k: 'g', s: 'incElemental', v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased (Fire|Cold|Lightning|Chaos) Damage$').exec(line))) return { k: 'g', s: 'inc_' + DMG[m[2]], v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased Damage over Time$').exec(line))) return { k: 'g', s: 'incDot', v: range(m[1]) };
  if ((m = new RegExp('^\\+' + NUM + '% to Damage over Time Multiplier$').exec(line))) return { k: 'g', s: 'dotMulti', v: range(m[1]) };
  if ((m = new RegExp('^\\+' + NUM + '% to (Physical|Fire|Cold|Lightning|Chaos) Damage over Time Multiplier$').exec(line))) return { k: 'g', s: 'dotMulti_' + DMG[m[2]], v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased (Physical|Fire|Cold|Lightning|Chaos) Damage over Time$').exec(line))) return null;
  if ((m = new RegExp('^' + NUM + '% increased Attack Damage$').exec(line))) return { k: 'g', s: 'incAttack', v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% increased Damage$').exec(line))) return { k: 'g', s: 'incDamage', v: range(m[1]) };
  if ((m = new RegExp('^' + NUM + '% chance to (Ignite|Poison on Hit|cause Bleeding on Hit)$').exec(line)))
    return { k: 'g', s: /Ignite/.test(m[2]) ? 'chanceIgnite' : /Poison/.test(m[2]) ? 'chancePoison' : 'chanceBleed', v: range(m[1]) };
  return null;
}
function textEffects(lines) {
  const eff = [], other = [];
  lines.forEach(l => { const e = lineEffect(l); if (e) eff.push(e); else other.push(l); });
  return { eff, other };
}

// A mod can roll on a base if the first weightKey that the base has gives a weight above 0.
function weightFor(mod, tags) {
  const keys = L_list(mod.weightKey), vals = L_list(mod.weightVal);
  for (let i = 0; i < keys.length; i++) if (tags[keys[i]]) return vals[i] || 0;
  return 0;
}
function L_list(x) {
  if (Array.isArray(x)) return x;
  if (x && typeof x === 'object') return Object.keys(x).filter(k => /^\d+$/.test(k)).sort((a, b) => a - b).map(k => x[k]);
  return [];
}

function build(dataDir) {
  const basesDir = path.join(dataDir, 'Bases');
  const modFile = path.join(dataDir, 'ModExplicit.lua');
  if (!fs.existsSync(basesDir) || !fs.existsSync(modFile)) return null;

  const raw = {};
  fs.readdirSync(basesDir).filter(f => f.endsWith('.lua')).sort().forEach(f => {
    const src = fs.readFileSync(path.join(basesDir, f), 'utf8').replace(/itemBases\[/g, 'skills[');
    Object.assign(raw, L.parseSkillsFile(src));
  });
  const allMods = L.parseReturnTable(fs.readFileSync(modFile, 'utf8'));

  // Weapon mods that can matter for damage, with their parsed effects
  const modInfo = {};
  for (const id of Object.keys(allMods)) {
    const m = allMods[id];
    if (m.type !== 'Prefix' && m.type !== 'Suffix') continue;
    if (!(m.level <= ITEM_LEVEL)) continue;
    const lines = L_list(m).filter(x => typeof x === 'string');
    if (!lines.length) continue;
    const te = textEffects(lines);
    if (!te.eff.length) continue;
    modInfo[id] = { m, lines, te };
  }

  const bases = [];
  const sigs = {};
  const usedMods = {};
  for (const name of Object.keys(raw)) {
    const b = raw[name];
    const type = b.type === 'One Handed Sword' && b.subType === 'Thrusting' ? 'Thrusting One Handed Sword' : b.type;
    if (!TYPE_ORDER.includes(type) || !b.weapon || b.hidden) continue;
    if (/^Random /.test(name) || /Ethereal/.test(name) || !/^Metadata\/Items\/Weapons\//.test(b.baseId)) continue;
    const lvl = (b.req && b.req.level) || 1;
    if (lvl > ITEM_LEVEL) continue;
    const tags = b.tags || {};
    const impText = String(b.implicit || '');
    const noCaster = /Cannot roll Caster Modifiers/i.test(impText);
    const noAttack = /Cannot roll Attack Modifiers/i.test(impText);
    const sig = Object.keys(tags).sort().join(',') + (noCaster ? '|nocaster' : '') + (noAttack ? '|noattack' : '');
    if (!sigs[sig]) {
      // Mods this kind of base can roll, with tiers counted per group (T1 = highest level)
      const ok = Object.keys(modInfo).filter(id => {
        const mt = L_list(modInfo[id].m.modTags);
        if (noCaster && mt.includes('caster')) return false;
        if (noAttack && mt.includes('attack')) return false;
        return weightFor(modInfo[id].m, tags) > 0;
      });
      const byGroup = {};
      ok.forEach(id => { const g = modInfo[id].m.group; (byGroup[g] = byGroup[g] || []).push(id); });
      const list = [];
      Object.keys(byGroup).forEach(g => {
        byGroup[g].sort((a, b2) => modInfo[b2].m.level - modInfo[a].m.level);
        byGroup[g].forEach((id, i) => { list.push([id, i + 1]); usedMods[id] = true; });
      });
      sigs[sig] = list;
    }
    const imp = b.implicit ? textEffects(String(b.implicit).split('\n')) : { eff: [], other: [] };
    const w = b.weapon;
    bases.push({
      n: name, t: type, lvl, sig, top: tags.top_tier_base_item_type ? 1 : undefined,
      ph: [w.PhysicalMin || 0, w.PhysicalMax || 0], aps: w.AttackRateBase, cc: w.CritChanceBase,
      imp: imp.eff.length ? imp.eff : undefined, impTxt: b.implicit || undefined
    });
  }
  // Short ids for tag signatures
  const sigIds = {};
  const sigOut = {};
  Object.keys(sigs).forEach((s, i) => { sigIds[s] = 's' + i; sigOut['s' + i] = sigs[s]; });
  bases.forEach(b => { b.sig = sigIds[b.sig]; });
  bases.sort((a, b) => TYPE_ORDER.indexOf(a.t) - TYPE_ORDER.indexOf(b.t) || a.lvl - b.lvl || a.n.localeCompare(b.n));

  const modIds = Object.keys(usedMods).sort();
  const modIndex = {};
  modIds.forEach((id, i) => { modIndex[id] = i; });
  Object.keys(sigOut).forEach(k => { sigOut[k] = sigOut[k].map(([id, tier]) => [modIndex[id], tier]); });
  const mods = [];
  modIds.forEach((id, i) => {
    const { m, lines, te } = modInfo[id];
    mods[i] = { id, a: m.type === 'Prefix' ? 'P' : 'S', g: m.group, lvl: m.level, af: m.affix, txt: lines.join(' / '), eff: te.eff };
    if (te.other.length) mods[i].other = te.other.join(' / ');
  });
  return { itemLevel: ITEM_LEVEL, types: TYPE_ORDER, bases, sigs: sigOut, mods };
}

module.exports = { build };
