// A faster drop-in for makefun-diff 1.0.0: run(input) returns, for every input, exactly the string
// makefun-diff's diffPatch returns, computed by the same rule (same line splitting, same common
// prefix/suffix trim, same greedy Myers search with the same tie-break, same patch layout) with the
// hot paths rebuilt on integer line ids and typed arrays.
//
// Lines. A text is cut after every "\n" (the only separator; a "\r" is part of its line), and a last
// line with no "\n" is a line too. Two lines are equal when they are the same code units, "\n" (or its
// absence) included. Here each line is interned to an integer id, id = 2 * intern(content) +
// (hasNewline ? 1 : 0), so line equality is one integer comparison.
//
// The search. The reference keeps a persistent component list per diagonal; this entry keeps, per
// depth d, a snapshot row of the furthest old position per diagonal (or -2 for no path), which is
// all the forward choice ever reads: at (d, k) the deletion candidate lands at V[k-1] + 1 and the
// insertion candidate at V[k+1] (V = the depth-(d-1) row), the deletion wins ties, and a candidate
// exists only when its predecessor does and the move stays inside both texts. The winning path is
// then walked backwards through the rows, replaying that same choice at every depth and re-deriving
// each snake's length from the landing point, which reproduces the reference's edit script exactly,
// runs merged as the reference merges them.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

// ------------------------------------------------------------ tokenizing

/**
 * A text's lines as integer ids, plus the split parts the patch writer reads.
 * parts = text.split('\n'); line i < parts.length - 1 is parts[i] + '\n'; a non-empty last part is a
 * line without one. Returns { parts, ids, n } with n the line count.
 */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const lastIdx = parts.length - 1;
  let n = lastIdx;
  if (parts[lastIdx] !== '') n = lastIdx + 1;
  const ids = new Int32Array(n);
  for (let i = 0; i < lastIdx; i++) {
    const p = parts[i];
    let v = intern.get(p);
    if (v === undefined) { v = intern.size; intern.set(p, v); }
    ids[i] = v * 2 + 1;
  }
  if (n > lastIdx) {
    const p = parts[lastIdx];
    let v = intern.get(p);
    if (v === undefined) { v = intern.size; intern.set(p, v); }
    ids[lastIdx] = v * 2;
  }
  return { parts, ids, n };
}

// ------------------------------------------------------------ Myers's search (the reference's rule)

/**
 * The edit runs of A[aLo, aHi) into B[bLo, bHi), written into kindsOut/countsOut in order; returns
 * the run count. Greedy Myers exactly as the reference runs it: for d = 0, 1, 2, ... and each
 * diagonal k = x - y from -d to d in steps of 2, the furthest point a path of d edits reaches on k
 * is one old line past the (d-1)-point on k - 1 (a deletion) or one new line past the (d-1)-point on
 * k + 1 (an insertion), whichever lies further into the old text, the deletion on a tie; a move past
 * either text's end is no candidate and no edge diagonal is pruned; from that point every line equal
 * in both is followed as far as it goes. The first path to reach both ends is the script.
 */
function editRuns(A, aLo, aHi, B, bLo, bHi, kindsOut, countsOut) {
  const oldLen = aHi - aLo;
  const newLen = bHi - bLo;
  const maxEdit = oldLen + newLen;

  // The snapshot rows live in one flat buffer: row d (2d + 1 entries, diagonal k at index k + d)
  // starts at d * d, since the rows before it hold 1 + 3 + ... + (2d - 1) = d * d entries.
  let bufCap = 1 << 20;
  let buf = new Int32Array(bufCap);

  // d = 0: the initial path (oldPos -1) and its snake.
  let s0 = -1;
  {
    let newPos = -1;
    while (s0 + 1 < oldLen && newPos + 1 < newLen && A[aLo + s0 + 1] === B[bLo + newPos + 1]) {
      s0++;
      newPos++;
    }
  }
  buf[0] = s0;

  let winD = 0;
  let winK = 0;
  let winOld = s0;
  let found = s0 + 1 >= oldLen && s0 + 1 >= newLen;

  for (let d = 1; !found && d <= maxEdit; d++) {
    if ((d + 1) * (d + 1) > bufCap) {
      bufCap *= 4;
      const bigger = new Int32Array(bufCap);
      bigger.set(buf);
      buf = bigger;
    }
    const prevBase = (d - 1) * (d - 1);
    const curBase = d * d;
    const prevLen = 2 * d - 1; // entries in row d - 1
    for (let j = 0; j <= 2 * d; j += 2) {
      const k = j - d;
      const remOld = j >= 2 ? buf[prevBase + j - 2] : -2;
      const addOld = j <= prevLen - 1 ? buf[prevBase + j] : -2;
      const canRemove = remOld !== -2 && remOld + 1 < oldLen;
      const canAdd = addOld !== -2 && addOld - k < newLen;
      if (!canRemove && !canAdd) {
        buf[curBase + j] = -2;
        continue;
      }
      const byDeletion = canRemove ? remOld + 1 : -2;
      const byInsertion = canAdd ? addOld : -2;
      let oldPos = byDeletion >= byInsertion ? remOld + 1 : addOld;
      let newPos = oldPos - k;
      while (oldPos + 1 < oldLen && newPos + 1 < newLen && A[aLo + oldPos + 1] === B[bLo + newPos + 1]) {
        oldPos++;
        newPos++;
      }
      buf[curBase + j] = oldPos;
      if (oldPos + 1 >= oldLen && newPos + 1 >= newLen) {
        winD = d;
        winK = k;
        winOld = oldPos;
        found = true;
        break;
      }
    }
  }
  if (!found) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the winning path backwards: at each depth replay the forward choice from the row above,
  // then the snake that followed the step covers (oldPos - landing) kept lines. Components are
  // pushed in reverse order, merging a run into the one that follows it when both share a kind, as
  // the reference's addToPath merges.
  const bk = [];
  const bc = [];
  let d = winD;
  let k = winK;
  let oldPos = winOld;
  while (d > 0) {
    const prevBase = (d - 1) * (d - 1);
    const remOld = k - 1 >= -(d - 1) ? buf[prevBase + k - 1 + d - 1] : -2;
    const addOld = k + 1 <= d - 1 ? buf[prevBase + k + 1 + d - 1] : -2;
    const canRemove = remOld !== -2 && remOld + 1 < oldLen;
    const canAdd = addOld !== -2 && addOld - k < newLen;
    const byDeletion = canRemove ? remOld + 1 : -2;
    const byInsertion = canAdd ? addOld : -2;
    let landing;
    let kind;
    let prevOld;
    let prevK;
    if (byDeletion >= byInsertion) {
      landing = remOld + 1;
      kind = DELETE;
      prevOld = remOld;
      prevK = k - 1;
    } else {
      landing = addOld;
      kind = INSERT;
      prevOld = addOld;
      prevK = k + 1;
    }
    const keeps = oldPos - landing;
    if (keeps > 0) {
      const l = bk.length - 1;
      if (l >= 0 && bk[l] === KEEP) bc[l] += keeps;
      else { bk.push(KEEP); bc.push(keeps); }
    }
    {
      const l = bk.length - 1;
      if (l >= 0 && bk[l] === kind) bc[l] += 1;
      else { bk.push(kind); bc.push(1); }
    }
    oldPos = prevOld;
    k = prevK;
    d--;
  }
  if (oldPos + 1 > 0) {
    const l = bk.length - 1;
    if (l >= 0 && bk[l] === KEEP) bc[l] += oldPos + 1;
    else { bk.push(KEEP); bc.push(oldPos + 1); }
  }
  const len = bk.length;
  for (let i = 0; i < len; i++) {
    kindsOut[i] = bk[len - 1 - i];
    countsOut[i] = bc[len - 1 - i];
  }
  return len;
}

// ------------------------------------------------------------ the patch

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const ta = tokenize(input.old, intern);
  const tb = tokenize(input.new, intern);
  const a = ta.ids;
  const b = tb.ids;
  const n = ta.n;
  const m = tb.n;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  // The full run list: prefix keeps, the middle's runs, suffix keeps. The middle's run count is at
  // most 2 * (its edit distance) + 1 <= 2 * (oldLen + newLen) + 1, which bounds the scratch arrays.
  const midOldLen = n - suffix - prefix;
  const midNewLen = m - suffix - prefix;
  const midKinds = new Int8Array(2 * (midOldLen + midNewLen) + 1);
  const midCounts = new Int32Array(2 * (midOldLen + midNewLen) + 1);
  const midLen = editRuns(a, prefix, n - suffix, b, prefix, m - suffix, midKinds, midCounts);

  const runCount = (prefix > 0 ? 1 : 0) + midLen + (suffix > 0 ? 1 : 0);
  const rKind = new Int8Array(runCount);
  const rCount = new Int32Array(runCount);
  let ri = 0;
  if (prefix > 0) { rKind[ri] = KEEP; rCount[ri] = prefix; ri++; }
  for (let i = 0; i < midLen; i++) { rKind[ri] = midKinds[i]; rCount[ri] = midCounts[i]; ri++; }
  if (suffix > 0) { rKind[ri] = KEEP; rCount[ri] = suffix; ri++; }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old
  // line o and new line p.
  const chO = [];
  const chP = [];
  const chD = [];
  const chI = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runCount; i++) {
    const kind = rKind[i];
    const count = rCount[i];
    if (kind === KEEP) { o += count; p += count; continue; }
    const last = chO.length - 1;
    if (last < 0 || chO[last] + chD[last] !== o || chP[last] + chI[last] !== p) {
      chO.push(o); chP.push(p); chD.push(0); chI.push(0);
    }
    const ci = chO.length - 1;
    if (kind === DELETE) { chD[ci] += count; o += count; deleted += count; }
    else { chI[ci] += count; p += count; inserted += count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < chO.length; i++) {
    const h = hunks[hunks.length - 1];
    if (h !== undefined) {
      const prev = h[h.length - 1];
      if (chO[i] - (chO[prev] + chD[prev]) <= 2 * CONTEXT) { h.push(i); continue; }
    }
    hunks.push([i]);
  }

  const aParts = ta.parts;
  const bParts = tb.parts;
  const aLast = aParts.length - 1;
  const bLast = bParts.length - 1;
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const lastI = h[h.length - 1];
    const oldStart = Math.max(0, chO[first] - CONTEXT);
    const newStart = chP[first] - (chO[first] - oldStart);
    const after = Math.min(CONTEXT, n - (chO[lastI] + chD[lastI]));
    const oldEnd = chO[lastI] + chD[lastI] + after;
    const newEnd = chP[lastI] + chI[lastI] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const ci of h) {
      for (; at < chO[ci]; at++) out.push(at < aLast ? `=${aParts[at]}\n` : `=${aParts[at]}\n%\n`);
      for (let i = 0; i < chD[ci]; i++) { const idx = chO[ci] + i; out.push(idx < aLast ? `-${aParts[idx]}\n` : `-${aParts[idx]}\n%\n`); }
      for (let i = 0; i < chI[ci]; i++) { const idx = chP[ci] + i; out.push(idx < bLast ? `+${bParts[idx]}\n` : `+${bParts[idx]}\n%\n`); }
      at = chO[ci] + chD[ci];
    }
    for (; at < oldEnd; at++) out.push(at < aLast ? `=${aParts[at]}\n` : `=${aParts[at]}\n%\n`);
  }
  return out.join('');
}
