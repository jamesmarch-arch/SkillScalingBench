// Minimal parser for Path of Building's generated Lua data files.
// It reads table literals into plain JS values. Function bodies are skipped
// and calls such as mod(...) or skill(...) become { __call: name, args }.
'use strict';

function tokenize(src) {
  const toks = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
    if (c === '-' && src[i + 1] === '-') {
      const lm = /^--\[(=*)\[/.exec(src.slice(i, i + 20));
      if (lm) {
        const close = ']' + lm[1] + ']';
        const e = src.indexOf(close, i);
        i = e < 0 ? n : e + close.length;
      } else {
        const e = src.indexOf('\n', i);
        i = e < 0 ? n : e + 1;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') {
          const nx = src[j + 1];
          const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" };
          if (map[nx] !== undefined) { s += map[nx]; j += 2; continue; }
          if (/[0-9]/.test(nx)) {
            const m = /^[0-9]{1,3}/.exec(src.slice(j + 1));
            s += String.fromCharCode(+m[0]); j += 1 + m[0].length; continue;
          }
          s += nx; j += 2; continue;
        }
        s += src[j++];
      }
      toks.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (c === '[' && (src[i + 1] === '[' || src[i + 1] === '=')) {
      const lm = /^\[(=*)\[/.exec(src.slice(i, i + 20));
      if (lm) {
        const close = ']' + lm[1] + ']';
        const st = i + lm[0].length;
        const e = src.indexOf(close, st);
        toks.push({ t: 'str', v: src.slice(st, e) });
        i = e + close.length;
        continue;
      }
    }
    const num = /^(0[xX][0-9a-fA-F]+|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)/.exec(src.slice(i, i + 40));
    if (num && /[0-9.]/.test(c) && !(c === '.' && !/[0-9]/.test(src[i + 1]))) {
      toks.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i, i + 200));
    if (id) { toks.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
    const op = /^(\.\.\.|\.\.|==|~=|<=|>=|::|\/\/|<<|>>)/.exec(src.slice(i, i + 3));
    if (op) { toks.push({ t: 'op', v: op[0] }); i += op[0].length; continue; }
    toks.push({ t: 'op', v: c });
    i++;
  }
  return toks;
}

function Parser(toks) { this.toks = toks; this.p = 0; }
Parser.prototype.peek = function (o) { return this.toks[this.p + (o || 0)]; };
Parser.prototype.next = function () { return this.toks[this.p++]; };
Parser.prototype.is = function (v, o) { const t = this.peek(o); return t && (t.t === 'op' || t.t === 'id') && t.v === v; };
Parser.prototype.expect = function (v) {
  const t = this.next();
  if (!t || t.v !== v) throw new Error('Expected ' + v + ' got ' + (t && t.v) + ' at token ' + (this.p - 1));
};

Parser.prototype.skipFunction = function () {
  // assumes "function" already consumed
  let depth = 1;
  while (this.p < this.toks.length) {
    const t = this.next();
    if (t.t !== 'id') continue;
    if (t.v === 'function' || t.v === 'if' || t.v === 'do') depth++;
    else if (t.v === 'repeat') depth++;
    else if (t.v === 'end' || t.v === 'until') { depth--; if (depth === 0) return; }
  }
};

Parser.prototype.parseTable = function () {
  this.expect('{');
  const arr = [];
  const obj = {};
  let hasKeys = false;
  while (!this.is('}')) {
    let key;
    if (this.is('[')) {
      this.next();
      key = this.parseExpr();
      this.expect(']');
      this.expect('=');
    } else if (this.peek().t === 'id' && this.is('=', 1)) {
      key = this.next().v;
      this.next();
    }
    const val = this.parseExpr();
    if (key !== undefined) { obj[key] = val; hasKeys = true; } else arr.push(val);
    if (this.is(',') || this.is(';')) this.next();
  }
  this.expect('}');
  if (!hasKeys) return arr;
  arr.forEach((v, i) => { obj[i + 1] = v; });
  if (arr.length) obj.__n = arr.length;
  return obj;
};

const BIN = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3, '..': 0 };
Parser.prototype.parseExpr = function () {
  let left = this.parseUnary();
  while (this.peek() && this.peek().t === 'op' && BIN[this.peek().v] !== undefined) {
    const op = this.next().v;
    const right = this.parseUnary();
    if (typeof left === 'number' && typeof right === 'number') {
      left = op === '+' ? left + right : op === '-' ? left - right : op === '*' ? left * right :
        op === '/' ? left / right : op === '%' ? left % right : op === '^' ? Math.pow(left, right) : left;
    } else if (op === '..' && typeof left === 'string' && typeof right === 'string') {
      left = left + right;
    } else {
      left = { __expr: op, a: left, b: right };
    }
  }
  if (this.is('and') || this.is('or') || this.is('==') || this.is('~=') || this.is('<') || this.is('>')) {
    this.next(); this.parseExpr(); return { __expr: 'logic' };
  }
  return left;
};
Parser.prototype.parseUnary = function () {
  if (this.is('-')) { this.next(); const v = this.parseUnary(); return typeof v === 'number' ? -v : { __expr: 'neg', a: v }; }
  if (this.is('not') || this.is('#')) { this.next(); this.parseUnary(); return { __expr: 'unary' }; }
  return this.parsePrimary();
};
Parser.prototype.parsePrimary = function () {
  const t = this.peek();
  if (!t) throw new Error('Unexpected end');
  if (t.t === 'str') { this.next(); return t.v; }
  if (t.t === 'num') { this.next(); return t.v; }
  if (this.is('{')) return this.parseTable();
  if (this.is('(')) { this.next(); const v = this.parseExpr(); this.expect(')'); return v; }
  if (t.t === 'id') {
    if (t.v === 'true') { this.next(); return true; }
    if (t.v === 'false') { this.next(); return false; }
    if (t.v === 'nil') { this.next(); return null; }
    if (t.v === 'function') { this.next(); this.skipFunction(); return { __fn: true }; }
    this.next();
    let name = t.v;
    let val = { __ref: name };
    for (;;) {
      if (this.is('.') && this.peek(1) && this.peek(1).t === 'id') { this.next(); name += '.' + this.next().v; val = { __ref: name }; continue; }
      if (this.is(':') && this.peek(1) && this.peek(1).t === 'id') { this.next(); name += ':' + this.next().v; val = { __ref: name }; continue; }
      if (this.is('[')) { this.next(); this.parseExpr(); this.expect(']'); val = { __ref: name + '[]' }; continue; }
      if (this.is('(')) {
        this.next();
        const args = [];
        while (!this.is(')')) { args.push(this.parseExpr()); if (this.is(',')) this.next(); }
        this.expect(')');
        val = { __call: name, args };
        continue;
      }
      if (this.peek() && (this.peek().t === 'str' || this.is('{'))) {
        // call with a single string or table argument: f"x" / f{...}
        val = { __call: name, args: [this.parsePrimary()] };
        continue;
      }
      break;
    }
    return val;
  }
  throw new Error('Unexpected token ' + t.v + ' at ' + this.p);
};

// Read every `skills["Id"] = { ... }` assignment from a PoB skills file.
function parseSkillsFile(src) {
  const toks = tokenize(src);
  const P = new Parser(toks);
  const out = {};
  while (P.p < toks.length) {
    if (P.is('skills') && P.is('[', 1) && P.peek(2) && P.peek(2).t === 'str' && P.is(']', 3) && P.is('=', 4) && P.is('{', 5)) {
      const id = P.peek(2).v;
      P.p += 5;
      out[id] = P.parseTable();
    } else P.p++;
  }
  return out;
}

// Read a file of the form `return { ... }`.
function parseReturnTable(src) {
  const toks = tokenize(src);
  const P = new Parser(toks);
  while (P.p < toks.length && !(P.is('return') && P.is('{', 1))) P.p++;
  P.next();
  return P.parseTable();
}

module.exports = { tokenize, parseSkillsFile, parseReturnTable };
