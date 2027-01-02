// Batten drawing generator (prototype). Pure JavaScript, no dependencies, so the same code
// can run in Node (render.js) and later inside Batten's own page.
//
// One product specification ("spec", see specs/*.json) in -> everything else out:
//   buildCarcass(spec)  -> parts (cutting list), hardware, material totals
//   sheets(spec)        -> [client approval sheet, workshop sheet] as A3 SVG strings
// The drawing, the cutting list and (later) the costing all come from the same numbers, so
// they can never disagree.
//
// Template so far: "carcass" — a box on a steel frame base with equal compartments, full
// overlay doors and optional shelves (e.g. the Block Media Unit). Sizes are in mm.

(function (root) {
  'use strict';

  // ---------------------------------------------------------------- the model -------------
  function split(total, n) {              // whole-mm sizes that add up exactly to total
    var base = Math.floor(total / n), rem = total - base * n, out = [];
    for (var i = 0; i < n; i++) out.push(base);
    // spread the remainder from the outside in, so the result stays symmetrical
    for (var k = 0; k < rem; k++) out[k % 2 === 0 ? Math.floor(k / 2) : n - 1 - Math.floor(k / 2)] += 1;
    return out;
  }

  // Branscombe construction rules (Shane, 22 Nov 2026):
  //  - the TOP runs the full width; the BOTTOM sits between the sides (less end grain shows),
  //    so the sides run from under the top to the floor of the carcass;
  //  - dividers sit between top and bottom, in front of the back;
  //  - the back is 6 mm oak veneer backing, REBATED into the sides, top and bottom, so it
  //    can't be seen from the top or sides (rebate depth = back.rebate, mm into each panel);
  //  - shelves are 1 mm smaller than the opening, in width and in depth (some are fixed,
  //    some sit on brackets);
  //  - edging goes on every edge that is visible on the finished piece.
  //  - (26 Nov, from AOC1825 Slab Oak sideboard) doors can be their own board (s.doorBoard, e.g.
  //    17 veneer on a 23 solid carcass); dividers are centred behind the gaps between doors, so
  //    each door covers its own compartment; a door can be faced with solid slats on a thinner
  //    veneer door (s.slats); openers can be knobs; edging only on parts whose material has it.
  // where a back hole sits in a compartment: mm from the inside top and from the compartment's left
  function holeAt(v, h, ih, bw, d) {
    var e = d / 2 + 15, y = v === 'middle' ? ih / 2 : v === 'bottom' ? ih - Math.max(ih / 8, e) : Math.max(ih / 8, e);
    var x = h === 'left' ? Math.max(bw / 8, e) : h === 'right' ? bw - Math.max(bw / 8, e) : bw / 2;
    return { y: Math.round(y), x: Math.round(x) };
  }
  // Which compartments get a hole in the back (Shane, 29 Dec 2026): `backHoles.comps` = their numbers from the left, seen from
  // the front; not filled in = every compartment, an empty list = none. Numbers past the last compartment are ignored.
  function holeComps(bh, nc) {
    var all = [], c = (bh || {}).comps; for (var i = 1; i <= nc; i++) all.push(i);
    if (c == null) return all;
    if (typeof c === 'string') c = c.split(/[,\s]+/).filter(Boolean);
    c = [].concat(c).map(Number); return all.filter(function (i) { return c.indexOf(i) !== -1; });
  }
  function compWords(list) { return (list.length > 1 ? 'compartments ' + list.slice(0, -1).join(', ') + ' and ' : 'compartment ') + list[list.length - 1] + ' from the left, seen from the front'; }
  function holeWords(v, h, ih, d) {
    var at = holeAt(v, h, ih, 1000, d);
    return (v === 'middle' ? 'halfway up' : v === 'bottom' ? (Math.round(ih) - at.y) + ' above the inside of the bottom' : at.y + ' below the inside of the top') +
      ', ' + (h === 'middle' ? 'centred across' : (h === 'left' ? 'left' : 'right') + ' side, an eighth of the compartment width in from it (at least ' + (d / 2 + 15) + ')');
  }
  // the opener's item name must be for that kind of opener (Shane, 28 Nov: hardware said push to open
  // while the doors had handles, because the item text was left over from push to open)
  // The slatted doors with an opener of their own (push to open) while the plain doors have knobs or handles (Shane, 29 Dec 2026).
  function slatPushOf_(op, slatDoors, handleDoors) {
    if (!op.slattedItem || op.slatted || (op.type !== 'knob' && op.type !== 'handle')) return [];
    return slatDoors.filter(function (x) { return op.type === 'knob' || handleDoors.indexOf(x) === -1; });
  }
  // Has door i (from 0) a knob or handle?
  // Top of the handle / centre of the knob, below the door's top. A handle without a measurement sits in the middle of the
  // door's height (Shane, 31 Dec 2026: "make the handles central and no measurement given"); a knob without one stays at 110.
  function pullTop_(op, doorH) { return Number(op.fromTop) > 0 ? Number(op.fromTop) : op.type === 'knob' ? 110 : Math.max(0, (doorH - (op.length || 160)) / 2); }
  function doorHasPull_(op, m, i) { if (isDrw_(m, i)) return false; return op.type === 'handle' ? m.handleDoors.indexOf(i + 1) !== -1 : op.type === 'knob' && (op.slatted || m.slatDoors.indexOf(i + 1) === -1); }
  // The door shown in the setting out: the first with a knob or handle, else the first.
  function setoutDoor_(op, m) { for (var i = 0; i < m.n; i++) if (doorHasPull_(op, m, i)) return i; return Math.max(0, firstDoor_(m)); }
  // Drawers instead of doors in some compartments of a cabinet (Shane, 30 Dec 2026, AOC1912 Oversized Sideboard): a compartment with
  // drawers has ONE front column, counted along with the doors (door numbers count a compartment with drawers as one).
  function isDrw_(m, i) { return !!(m.drw && m.drw.cols[m.doorComp[i]]); }
  function firstDoor_(m) { for (var i = 0; i < m.doors.length; i++) if (!isDrw_(m, i)) return i; return -1; }
  // "363,357" = the same for every compartment with drawers; "363,357 / 200,200,200" = one group per compartment, from the left
  function perComp_(v, q, what) {
    var g = (Array.isArray(v) ? v.join(',') : String(v == null ? '' : v)).split('/').map(function (x) { return x.split(/[,;\s]+/).filter(Boolean).map(Number); });
    if (g.some(function (l) { return l.some(function (x) { return !(x > 0); }); })) throw new Error('Drawers: ' + what + ' must be numbers in mm, e.g. 363,357');
    if (g.length > 1 && g.length !== q) throw new Error('Drawers: ' + what + ' are given for ' + g.length + ' compartments (split by /), but ' + q + ' ha' + (q === 1 ? 's' : 've') + ' drawers');
    return function (j) { return g.length > 1 ? g[j] : g[0]; };
  }
  // s.drawers = { counts [0,2,2,0] per compartment, heights (faces, from the top; the last may be left out; blank = equal), shelf yes | no
  // (a fixed shelf behind each gap), boxHeight (blank = worked out), raise, sideGap (blank = 21 - side thickness), item (runner; blank = the longest that fits),
  // boxLength (blank = runner - 10), pull edge | bar | knob | pushToOpen | none, handleItem, handleLength, fromTop }
  // Blum undermount (Tandem, sides up to 16): the INSIDE of the box = the opening less 42, whatever the sides are made of, and 13 clear
  // under the box's bottom for the runner. So the clearance each side is 21 less the side's thickness (Shane, 30 Dec 2026, R14: 23 mm sides).
  // Every drawer box is made of 16 or 17 mm board, never thicker (Shane, 30 Dec 2026: "16mm/17mm is fine for drawer boxes ... 23mm will
  // never be used"), in every template: 5 or 4 clear each side. A cabinet uses its own 16 / 17 mm board where it has one (inside, doors,
  // carcass), else BOX_STD.
  // An older design's runners.sideClearance (5) is ignored; `sideGap` is only for a runner that is not a Blum one.
  var BLUM_IN = 42, BLUM_UNDER = 13, BOX_MAX = 17, BOX_STD = { material: 'Oak Veneer - 17mm', thickness: 17, edging: 'Oak Veneer Edging' };
  function boxBoardOk_(t) { return Number(t) === 16 || Number(t) === 17; }
  function boxGap_(bt, typed) {
    if (!boxBoardOk_(bt)) throw new Error('Drawer boxes are made of 16 or 17 mm board; this one is ' + (bt || 'not filled in') + (bt ? ' mm' : '') + '. Pick a 16 or 17 mm material for the drawer boxes');
    var g = typed === '' || typed == null || isNaN(Number(typed)) ? n2(BLUM_IN / 2 - bt) : Number(typed);
    if (!(g >= 1)) throw new Error('Drawers: the box needs some clearance each side (blank = right for the Blum runners)');
    return g;
  }
  function boxFrontH_(h, bott) { var f = n2(h - BLUM_UNDER - bott); if (f < 25) throw new Error('A drawer box ' + h + ' high leaves only ' + f + ' above its bottom (' + BLUM_UNDER + ' for the runner, ' + bott + ' bottom): make it higher'); return f; }
  function boxWords_(gap, bt) {
    var bIn = n2(2 * (gap + bt));
    return 'Drawer boxes: ' + bt + ' mm, ' + gap + ' clear each side, so the inside = the opening less ' + bIn + (bIn < BLUM_IN || bIn > BLUM_IN + 1.5 ? ' (CHECK: Blum needs ' + BLUM_IN + ')' : ' (Blum: never more, at most 1.5 less)') + '. The bottom sits ' + BLUM_UNDER + ' up from the underside of the sides, to clear the runners; front and back stand on it.';
  }
  // The box's length always follows the runner: runner less 10 (Shane, 30 Dec 2026: "only allow a size that fits the blum runner"), so a
  // typed boxLength is ignored. The runner = the length picked, else the one in its name, else the longest that fits. It needs its own
  // length + 3 inside. `e.runner` marks an error about the runner's length, for boxLengths().
  var RUNNERS = [600, 550, 500, 450, 400, 350, 300, 250];
  function runnerFor_(item, len, box, depth) {
    var err = function (t) { var e = new Error(t); e.runner = true; return e; }, L = Number(len) || Number((/(\d{3})\s*mm/i.exec(String(item || '')) || [])[1]) || 0;
    if (!L && RUNNERS.indexOf(Number(box) + 10) !== -1) L = Number(box) + 10;
    if (!L) L = RUNNERS.filter(function (x) { return x <= depth - 20; })[0] || 0;
    if (!L) throw err('Drawers: no standard runner fits in the ' + n2(depth) + ' inside depth');
    if (L > depth - 3) throw err('Drawers: a ' + L + ' mm runner does not fit in the ' + n2(depth) + ' inside depth: choose a shorter one');
    return { runner: L, boxL: L - 10 };
  }
  function runnerName_(item, L) { var t = String(item || '').trim() || 'Blum undermount soft-close runner'; return /\d{3}\s*mm/i.test(t) ? t.replace(/\d{3}(?=\s*mm)/i, L) : t + ', ' + L + ' mm'; }
  // The box lengths this piece can have, for the design screen: [{runner, box, fits}], and the one it gets when none is picked.
  function boxLengths(spec, more) {
    var tpl = TEMPLATES[spec.template], put = function (L) {
      var s = JSON.parse(JSON.stringify(spec)), o = s.template === 'carcass' ? (s.drawers = s.drawers || {}) : (s.runners = s.runners || {});
      o.item = L ? 'Runner ' + L + ' mm' : ''; o.boxLength = ''; if (s.template !== 'carcass') o.length = L || '';
      return s;
    };
    var all = RUNNERS.concat((more || []).filter(function (L) { return L > 0 && RUNNERS.indexOf(L) === -1; })).sort(function (a, b) { return a - b; });
    var list = all.map(function (L) { var fits = true; try { tpl.build(put(L)); } catch (e) { fits = !e.runner; } return { runner: L, box: L - 10, fits: fits }; }), auto = null;
    try { var m = tpl.build(put(0)); if (m.units) m = m.units[0].m; var r = m.drw ? m.drw.runner : m.runner; if (r) auto = { runner: r, box: r - 10 }; } catch (e) { /* the drawing says what is wrong */ }
    return { list: list, auto: auto };
  }
  function buildDrawers_(s, c) {
    var v = s.drawers || {}, ct = (typeof v.counts === 'string' ? v.counts.split(/[,\s]+/).filter(Boolean) : (v.counts || [])).map(function (x) { return Math.max(0, Math.round(Number(x) || 0)); });
    if (!ct.some(Boolean)) return null;
    var num = function (x, d) { return x === '' || x == null || isNaN(Number(x)) ? d : Number(x); };
    if (ct.slice(c.nc).some(Boolean)) throw new Error('Drawers are given for compartment ' + ct.length + ', but the cabinet has ' + c.nc + ' (Compartments, side by side)');
    if (c.tier) throw new Error('Drawers in a compartment: not together with lower doors');
    if (c.ins) throw new Error('Drawers in place of doors: not together with the hanging space / inside drawers layout');
    var q = ct.filter(Boolean).length, hOf = perComp_(v.heights, q, 'the face heights'), bOf = perComp_(v.boxHeight, q, 'the box heights');
    var raise = num(v.raise, 15), bt = c.bt, side = boxGap_(bt, v.sideGap), shelf = !(v.shelf === false || v.shelf === 'no'), name = String(v.item || '').trim(), rf = runnerFor_(name, 0, v.boxLength, c.Din), runner = rf.runner;
    var boxL = rf.boxL, pull = v.pull || 'edge', j = 0;
    var out = { runner: runner, runnerName: name || 'Blum undermount soft-close runner, ' + runner + ' mm (pair)', boxL: boxL, bt: bt, raise: raise, side: side, shelf: shelf, pull: pull, total: 0,
      handleName: String(v.handleItem || '').trim() || { edge: 'Lip handle', bar: 'Bar handle', knob: 'Knob', pushToOpen: 'Push to open (drawer)' }[pull] || '', handleL: num(v.handleLength, 200), fromTop: num(v.fromTop, pull === 'knob' ? 60 : 40), cols: [] };
    for (var i = 0; i < c.nc; i++) {
      var k = ct[i] || 0; if (!k) { out.cols.push(null); continue; }
      var where = 'Compartment ' + (i + 1), room = c.doorH - (k - 1) * c.g, hs = hOf(j), bh = bOf(j), sum = hs.reduce(function (a, b) { return a + b; }, 0), faces; j++;
      if (!hs.length) { var base = Math.floor(room / k), rem = Math.round((room - base * k) * 100) / 100; faces = []; for (var a = 0; a < k; a++) faces.push(a === 0 ? n2(base + rem) : base); }
      else if (hs.length === k - 1) faces = hs.concat([n2(room - sum)]);
      else if (hs.length === k) { faces = hs; if (Math.abs(sum - room) > 0.5) throw new Error(where + ': the drawer faces are ' + hs.join(' + ') + ' = ' + n2(sum) + ' high, but there is ' + n2(room) + ' without the gaps. Leave the last one out and Batten works it out (' + n2(room - sum + hs[k - 1]) + ')'); }
      else throw new Error(where + ' has ' + k + ' drawers but ' + hs.length + ' face height' + (hs.length > 1 ? 's' : ''));
      if (faces.some(function (x) { return x < 60; })) throw new Error(where + ': a drawer face of ' + Math.min.apply(null, faces) + ' high is too low (60 at least)');
      if (((s.shelves || [])[i] || 0) > 0) throw new Error(where + ' has drawers: set its shelves to 0 (Shelves per compartment)');
      if (bh.length > 1 && bh.length !== k) throw new Error(where + ' has ' + k + ' drawers but ' + bh.length + ' box heights: give one for all, or one each');
      var fw = c.doors[c.firstDoor[i]], col = { c: i, bay: c.bays[i], fw: fw, faces: [], shelves: [], boxW: n2(c.bays[i] - 2 * side) }, y = c.topOver ? c.T + c.dGap : 0, top = c.T;
      if (col.boxW - 2 * bt < 60) throw new Error(where + ' is too narrow for drawers');
      if ((pull === 'edge' || pull === 'bar') && out.handleL > fw) throw new Error('Drawers: a handle ' + out.handleL + ' long is wider than the ' + fw + ' face');
      var opn = faces.map(function (h, f) { var u = (c.topOver ? c.T + c.dGap : 0) + c.g / 2; for (var e = 0; e < f; e++) u += faces[e] + c.g; var lo = f === k - 1 ? c.H - c.T : shelf ? Math.floor(u + h - c.Ti / 2) : u + h, hi = f === 0 ? c.T : shelf ? Math.floor(u - c.g - c.Ti / 2) + c.Ti : u - c.g; return lo - hi; });
      faces.forEach(function (h, f) {
        var same = Math.min.apply(null, opn.filter(function (o, e) { return Math.abs(faces[e] - h) <= 10; }));      // faces of one height get boxes of one height
        var last = f === k - 1, gap = y + h + c.g / 2, bot = last ? c.H - c.T : shelf ? Math.floor(gap - c.Ti / 2) : gap, open = n2(bot - top);
        var want = bh.length ? bh[bh.length > 1 ? f : 0] : Math.max(60, Math.floor((same - raise - 40) / 10) * 10);
        if (raise + want > open - 5) throw new Error(where + ', drawer ' + (f + 1) + ' from the top: a box ' + want + ' high, ' + raise + ' above the ' + (last ? 'bottom' : 'shelf') + ', does not fit the ' + open + ' opening');
        col.faces.push({ y: n2(y), h: h, open: open, openTop: n2(top), boxH: want, boxY: n2(bot - raise - want) });
        if (!last && shelf) col.shelves.push(bot);
        top = last ? 0 : shelf ? bot + c.Ti : gap; y = y + h + c.g;
      });
      out.total += k; out.cols.push(col);
    }
    return out;
  }
  function openerItemFix(op) {
    var o = {}; for (var k in op) o[k] = op[k];
    var it = String(o.item || '');
    if (o.type === 'handle' && (!it || (/push|piston|latch|knob/i.test(it) && !/handle|pull/i.test(it)))) o.item = o.mount === 'edge' ? 'Lip handle' : 'Bar handle';
    else if (o.type === 'knob' && (!it || (/push|piston|latch|handle/i.test(it) && !/knob/i.test(it)))) o.item = 'Knob';
    else if (o.type === 'pushToOpen' && (!it || /handle|knob/i.test(it))) o.item = 'Push to open piston';
    return o;
  }
  // hinge heights on a door, from the door top (Blum: 2 up to 900, 3 up to 1600, then 4)
  function hingeYs(s, m) { return hingeYsFor(s, m.doorH, m.hingesPerDoor); }
  function hingeYsFor(s, H, n) {
    var fromEnd = (s.setout || {}).hingeFromEnd || 100, ys = [];
    for (var i = 0; i < n; i++) ys.push(i === 0 ? fromEnd : i === n - 1 ? H - fromEnd : Math.round(fromEnd + (H - 2 * fromEnd) * i / (n - 1)));
    return ys;
  }
  function hingesFor(h) { return h > 1600 ? 4 : h > 900 ? 3 : 2; }
  // a board of its own (shelves: s.shelfBoard, 14 Dec 2026; the inside - dividers, fixed shelves, drawer boxes, packers -
  // s.innerBoard, 14 Dec 2026): a material given and not switched back (own 'no')
  function ownBoardOn_(s, key) { var sb = s[key]; return !!(sb && String(sb.material || '').trim() && sb.own !== 'no'); }
  function shelfBoardOn_(s) { return ownBoardOn_(s, 'shelfBoard'); }
  // its ref: blank, or a ref another board of a different material already uses -> the next free M (`more` = boards
  // already given refs this way)
  function shelfBoardRef_(s) { return ownBoardRef_(s, 'shelfBoard', ownBoardOn_(s, 'innerBoard') ? [ownBoardRef_(s, 'innerBoard')] : []); }
  function ownBoardRef_(s, key, more) {
    var sb = s[key], o = {}, used = {}, edges = {}, k;
    for (k in sb) o[k] = sb[k];
    [[s.board, 'M1'], [s.doorBoard], [s.slats], [s.slats && s.slats.doorBoard], [s.back, 'M2'], [s.base], [s.topWrap], [key !== 'doorFace' && archOn_(s) ? s.doorFace : null], [s.legs, 'M3']].concat((more || []).map(function (x) { return [x]; })).forEach(function (q) {
      var x = q[0], c = x && (x.code || q[1]);
      if (!x) return;
      if (c) used[c] = used[c] || String(x.material || '');
      if (x.edgingCode) { used[x.edgingCode] = used[x.edgingCode] || String(x.edging || 'edging'); if (x.edging) edges[String(x.edging).trim().toLowerCase()] = x.edgingCode; }
    });
    if (sb.edgingCode) used[sb.edgingCode] = used[sb.edgingCode] || String(sb.edging || 'edging');
    if (!o.code || (used[o.code] !== undefined && used[o.code] !== String(o.material))) {
      for (var i = 1; used['M' + i] !== undefined; i++);
      o.code = 'M' + i;
    }
    // its edging: the ref of the same edging on another board, else the next free M
    if (String(o.edging || '').trim() && !o.edgingCode) {
      o.edgingCode = edges[String(o.edging).trim().toLowerCase()];
      if (!o.edgingCode) { used[o.code] = used[o.code] || String(o.material); for (var e = 1; used['M' + e] !== undefined; e++); o.edgingCode = 'M' + e; }
    }
    return o;
  }
  // Arched doors (Shane, 29 Dec 2026, AOC2124 Arc sideboard: "6 mm oak veneer on 17 mm oak veneer door"): s.doorFace = { type
  // none | arch, code, material, thickness, colour, finish, side (what stays of the face each side of the arch, 10), top (above
  // it, 15) }: a thin board the size of the door with an arch cut out, open at the bottom, glued on every door. The arch is a
  // full half circle over the opening's width. The overall depth includes it. Goes on the units on top / beside as well.
  function archOn_(s) { return !!(s.doorFace && s.doorFace.type === 'arch'); }
  function archOf_(m, w, h) { var a = m.arch, ow = n2(w - 2 * a.side), oh = n2(h - a.top); return { side: a.side, top: a.top, w: ow, h: oh, r: n2(ow / 2) }; }   // the opening in a door w x h
  function archPath_(a, x, y, h, k) {        // (x, y) = the door's top left corner on the sheet, h = its real height
    var x0 = x + a.side * k, x1 = x0 + a.w * k, r = a.r * k, yc = y + (a.top + a.r) * k, yb = y + h * k;
    return 'M' + n2(x0) + ' ' + n2(yb) + 'V' + n2(yc) + 'A' + n2(r) + ' ' + n2(r) + ' 0 0 1 ' + n2(x1) + ' ' + n2(yc) + 'V' + n2(yb);
  }
  function buildCarcass(s) {
    var T = s.board.thickness, db = (s.doorBoard && s.doorBoard.material) ? s.doorBoard : s.board, Td = db.thickness, B = s.back.thickness, R = s.back.rebate || 8, W = s.width, D = s.depth, H = s.carcassHeight;
    // Shelves can be their own board (Shane, 14 Dec 2026: "allow for a different material for the shelves"): s.shelfBoard
    // {own, code, material, thickness, colour, finish, edging, edgingCode}; blank material / own 'no' = the inside board
    // (below). Only the loose / compartment shelves ('Shelf'); the fixed shelves are the inside board.
    // The inside can be its own board too (Shane, 14 Dec 2026: "a different material for all the internals - uprights, drawers
    // etc"): s.innerBoard = dividers, fixed shelves, drawer boxes, packers (and the shelves unless they have their own). Its
    // thickness Ti sets the compartment widths and the inside heights; the top, sides and bottom stay T.
    var ibd = ownBoardOn_(s, 'innerBoard') ? ownBoardRef_(s, 'innerBoard') : s.board, Ti = Number(ibd.thickness) || T;
    var sbd = shelfBoardOn_(s) ? shelfBoardRef_(s) : ibd, Ts = Number(sbd.thickness) || Ti;
    var bxb = null;                          // the drawer boxes' board (drawers in place of doors), chosen below
    // Compartments (Shane, 12 Dec 2026, Lambro): `columns` = compartments, `doorsPer` = doors in each (1 or 2; blank = 1),
    // `compWidths` = each compartment's width, measured to the middle of the gap / divider (the ends to the outside),
    // e.g. 1100,1100,1200; blank = equal. A divider stands only between compartments, never between a pair of doors.
    var nc = Math.max(1, Math.round(Number(s.columns) || 1));
    var listOf = function (v) { return (typeof v === 'string' ? v.split(/[,\s]+/).filter(Boolean) : (v || [])).map(Number); };
    var dpIn = listOf(s.doorsPer), dcIn = listOf((s.drawers || {}).counts), doorsPer = [];
    for (var cI = 0; cI < nc; cI++) doorsPer.push(dpIn[cI] >= 2 && !(dcIn[cI] > 0) ? 2 : 1);
    var n = doorsPer.reduce(function (a, b) { return a + b; }, 0);           // doors
    var cwIn = listOf(s.compWidths), paired = n > nc;
    var bh0 = s.base || {}, noBase = bh0.type === 'none', baseH = noBase ? 0 : (Number(bh0.height) || 0);
    // The inside layout is for one compartment (Shane, 12 Dec 2026: "can't see the changes on the drawing" - the cabinet was on
    // 2 compartments, so the Inside boxes were quietly ignored). 2 compartments of one door each = one compartment with a pair;
    // anything else says so instead of drawing without it.
    var ivPre = s.inside || {}, wantIns = Number(ivPre.hangHeight) > 0 || Number(ivPre.drawerHeight) > 0 || Number(ivPre.split) > 1;
    if (wantIns && dcIn.some(function (x) { return x > 0; })) throw new Error('Drawers in place of doors: not together with the hanging space / inside drawers layout. Switch one of them off');
    if (wantIns && nc > 1) {
      if (nc === 2 && doorsPer[0] === 1 && doorsPer[1] === 1) { nc = 1; doorsPer = [2]; cwIn = []; paired = true; }
      else throw new Error('The Inside layout (hanging space, drawers, split lower part) is for one compartment: set Compartments to 1 and Doors per compartment to 2, or empty the Inside boxes (0)');
    }
    var arch = null, fcb = null;             // arched doors: a thin face with an arch cut out on every door
    if (archOn_(s)) {
      var fv = s.doorFace, numOr = function (v, d) { return v === '' || v == null || isNaN(Number(v)) ? d : Number(v); };
      fcb = ownBoardRef_(s, 'doorFace', [ownBoardOn_(s, 'innerBoard') ? ibd : null, shelfBoardOn_(s) ? sbd : null].filter(Boolean));
      if (!String(fcb.material || '').trim()) fcb.material = 'Door face (pick its material)';
      arch = { side: numOr(fv.side, 10), top: numOr(fv.top, 15), T: Number(fv.thickness) || 6 };
      if (arch.side < 0 || arch.top < 0) throw new Error('Arched doors: what stays beside and above the arch cannot be less than 0');
    }
    var Tf = arch ? arch.T : 0;
    if (!arch && (s.slats || {}).inDepth === 'yes' && ((s.slats || {}).doors || []).some(Number)) Tf = Number(s.slats.thickness) || 0;   // the slats counted in the overall depth (AOC1912)
    var Dc = D - Td - Tf;                  // carcass depth (sides, top, bottom), the back sits inside it
    var Din = Dc - B;                      // usable depth in front of the back
    var sideH = H - T;                     // sides: from under the top down to the floor
    var divH = H - 2 * T;                  // dividers: between top and bottom
    var g = s.doorGap, doors = split(W - (n - 1) * g, n);
    // odd millimetres go to the middle doors (as drawn on AOC1825: 623 / 624 / 624 / 623)
    (function () { var tot = W - (n - 1) * g, base = Math.floor(tot / n), rem = tot - base * n; doors = doors.map(function () { return base; });
      var mid = (n - 1) / 2, order = doors.map(function (d, i) { return i; }).sort(function (a, b) { return Math.abs(a - mid) - Math.abs(b - mid) || a - b; });
      for (var q = 0; q < rem; q++) doors[order[q]] += 1; })();
    if (paired || cwIn.length === nc) {                  // per compartment: its width less half a gap at each inner edge, shared by its doors
      var cws = cwIn.length === nc ? cwIn : split(W, nc);
      var cwSum = cws.reduce(function (a, b) { return a + b; }, 0);
      if (Math.abs(cwSum - W) > 0.5) throw new Error('The compartment widths add up to ' + cwSum + ', but the cabinet is ' + W + ' wide');
      doors = [];
      cws.forEach(function (cw, c) {
        var front = cw - (c > 0 ? g / 2 : 0) - (c < nc - 1 ? g / 2 : 0), kk = doorsPer[c];
        if (kk === 1) doors.push(n2(front)); else { var half = n2((front - g) / 2); doors.push(half, n2(front - g - half)); }
      });
    }
    var doorComp = [], firstDoor = [];
    doorsPer.forEach(function (kk, c) { firstDoor.push(doorComp.length); for (var j = 0; j < kk; j++) doorComp.push(c); });
    var dws = (typeof s.doorWidths === 'string' ? s.doorWidths.split(/[,\s]+/).filter(Boolean).map(Number) : (s.doorWidths || []));           // door widths as drawn (e.g. 590,582,582,590)
    if (dws.length === n) {
      var dsum = dws.reduce(function (a, b) { return a + b; }, 0);
      if (Math.abs(dsum - (W - (n - 1) * g)) > 0.5) throw new Error('Door widths add up to ' + dsum + ' + gaps ' + (n - 1) * g + ', but the cabinet is ' + W + ' wide');
      doors = dws;
    }
    // (AOC1561 Plinth media unit) the top can run over the doors, the doors sitting a gap below it
    var topOver = s.topOverDoors === true || s.topOverDoors === 'yes', dGap = s.doorTopGap == null ? 2 : s.doorTopGap;
    // Lower doors (Shane, 12 Dec 2026, Lambro's tall unit as one carcass): s.tier = { height (the lower doors' height from the
    // carcass bottom; 0 / blank = none), shelves (in the lower part), fromTop (knob / handle from the lower door's top; blank =
    // as the upper doors) }. The upper doors run from a door gap above them to the top; a fixed shelf sits behind the gap.
    var tv = s.tier || {}, tierH = Number(tv.height) || 0, tier = null;
    if (tierH > 0) {
      if (nc > 1) throw new Error('Lower doors are for a cabinet of one compartment (1 or 2 doors across): set Compartments to 1');
      if (topOver) throw new Error('Lower doors: not with a top running over the doors');
      if (tierH < 150 || H - tierH - g < 150) throw new Error('Lower doors ' + tierH + ' high leave no room for the doors above them in a ' + H + ' carcass');
      var tsb = n2(tierH + g / 2 - Ti / 2);
      tier = { h: tierH, shelfBot: tsb, shelfTop: n2(tsb + Ti), lowClear: n2(tsb - T), upH: n2(H - tierH - g), shelves: Math.max(0, Math.round(Number(tv.shelves) || 0)),
        fromTop: tv.fromTop === '' || tv.fromTop == null || isNaN(Number(tv.fromTop)) ? null : Number(tv.fromTop) };
    }
    var doorH = topOver ? H - T - dGap : tier ? tier.upH : H;
    var cuts = [], acc = 0;                // divider centres: behind the gaps between compartments
    for (var c = 0; c < n - 1; c++) { acc += doors[c]; if (doorComp[c + 1] !== doorComp[c]) cuts.push(acc + g / 2); acc += g; }
    var bays = [], left = T;
    cuts.forEach(function (cx) { bays.push(n2(cx - Ti / 2 - left)); left = cx + Ti / 2; });
    bays.push(n2(W - T - left));
    bays.forEach(function (b) { if (b < 50) throw new Error('A compartment is only ' + b + ' wide: fewer doors or a wider cabinet'); });
    var hs = typeof s.hingeSides === 'string' ? s.hingeSides.split(/[,\s]+/).filter(Boolean) : (s.hingeSides || []);
    var hinge = (hs.length === n) ? hs.map(function (x) { return String(x).toUpperCase().charAt(0) === 'R' ? 'R' : 'L'; })
      : doors.map(function (d, i) { var c = doorComp[i]; return doorsPer[c] === 2 ? (i === firstDoor[c] ? 'L' : 'R') : (c < nc / 2 ? 'L' : 'R'); });   // a pair opens from the middle
    var sl = s.slats || {}, slatDoors = (sl.doors || []).map(Number).filter(function (x) { return x >= 1 && x <= n; });
    var ins = null, iv = s.inside || {}, ivn = function (v) { v = Number(v); return v > 0 ? v : 0; };
    if (nc === 1 && (ivn(iv.hangHeight) || ivn(iv.drawerHeight) || ivn(iv.split) > 1)) {
      // measured from the top of the carcass downwards; every opening is clear height; a fixed shelf (carcass board) under
      // the hanging space and under the drawers; the divider(s) of the lower part run from there to the bottom.
      ins = { hang: ivn(iv.hangHeight), railFromTop: iv.railFromTop === '' || iv.railFromTop == null ? 60 : ivn(iv.railFromTop), drw: ivn(iv.drawerHeight),
        split: Math.max(1, Math.min(4, Math.round(ivn(iv.split) || 1))), shelves: Math.round(ivn(iv.shelves)), panels: [] };
      var yy = T;
      if (ins.hang) { ins.panels.push({ y: yy + ins.hang, full: true }); yy += ins.hang + Ti; }
      ins.divTop = yy;
      if (ins.drw) { ins.drawerTop = yy; ins.panels.push({ y: yy + ins.drw, full: false }); yy += ins.drw + Ti; }
      ins.bot = tier ? n2(H - tier.shelfTop) : H - T;      // the bottom of the layout: the carcass bottom, or the shelf over the lower doors
      ins.lowTop = yy; ins.lowH = n2(ins.bot - yy);
      if (ins.lowH < 100) throw new Error('The inside does not fit: the hanging space and drawers leave only ' + Math.round(ins.lowH) + ' below' + (tier ? ' (above the lower doors)' : ''));
      if (ins.hang && ins.railFromTop >= ins.hang) throw new Error('The hanging space is the clear height of the whole hanging section (e.g. 1000), and the rail (' + ins.railFromTop + ' below the top) has to be inside it: make the hanging space bigger than ' + ins.railFromTop);
      var innerW = W - 2 * T, cuts2 = [];
      if (ins.split > 1 && n === ins.split) { var a2 = 0; for (var q2 = 0; q2 < n - 1; q2++) { a2 += doors[q2]; cuts2.push(a2 + g / 2); a2 += g; } }   // behind the door gaps
      else for (var q3 = 1; q3 < ins.split; q3++) cuts2.push(T + (innerW - (ins.split - 1) * Ti) * q3 / ins.split + (q3 - 0.5) * Ti);
      ins.cuts = cuts2; ins.bays = []; var lft = T;
      cuts2.forEach(function (cx) { ins.bays.push(n2(cx - Ti / 2 - lft)); lft = cx + Ti / 2; }); ins.bays.push(n2(W - T - lft));
    }
    // The boxes (drawers in place of doors, and those behind the doors): their own board (s.boxBoard), else a 16 / 17 mm board the
    // cabinet already has, else the standard one with a ref of its own (its colour and finish are kept on s.boxBoard).
    var more = [ownBoardOn_(s, 'innerBoard') ? ibd : null, shelfBoardOn_(s) ? sbd : null, fcb].filter(Boolean);
    if (ownBoardOn_(s, 'boxBoard')) bxb = ownBoardRef_(s, 'boxBoard', more);
    else bxb = [ibd, db, s.board].filter(function (x) { return boxBoardOk_(x.thickness) && !/\bsolid\b/i.test(String(x.material || '')); })[0] ||
      ownBoardRef_({ board: s.board, doorBoard: s.doorBoard, slats: s.slats, back: s.back, base: s.base, topWrap: s.topWrap, boxBoard: { code: (s.boxBoard || {}).code || '', material: BOX_STD.material, thickness: BOX_STD.thickness, edging: BOX_STD.edging, colour: (s.boxBoard || {}).colour || '', finish: (s.boxBoard || {}).finish || '' } }, 'boxBoard', more);
    var bxBot = B > BOX_MAX ? bxb : s.back, Bb = B > BOX_MAX ? Number(bxb.thickness) : B;      // the bottoms: the back's board, unless that is too thick
    var drw = buildDrawers_(s, { bt: Number(bxb.thickness), nc: nc, tier: tier, ins: ins, Din: Din, Ti: Ti, T: T, H: H, g: g, doorH: doorH, topOver: topOver, dGap: dGap, doors: doors, bays: bays, firstDoor: firstDoor }) || undefined;
    var isD = function (i) { return !!(drw && drw.cols[doorComp[i]]); }, nDoors = doors.filter(function (d, i) { return !isD(i); }).length;
    if (drw) slatDoors.forEach(function (x) { if (isD(x - 1)) throw new Error('Slatted doors: number ' + x + ' is the compartment with drawers. Count every compartment from the left, those with drawers too' + (nDoors ? ' (the doors are ' + doors.map(function (d, i) { return isD(i) ? 0 : i + 1; }).filter(Boolean).join(', ') + ')' : '')); });
    var parts = [];
    function edgeOf(mat, edge, len) { return mat && mat.edging ? [edge, len] : ['', 0]; }
    // edgeLen = the edging of ONE piece (the totals multiply it by the quantity; the chest's own part() takes the whole line's)
    function part(name, qty, l, w, t, mat, edge, edgeLen, note) { var e = edgeOf(mat, edge, edgeLen); parts.push({ name: name, qty: qty, length: l, width: w, thickness: t, code: mat.code, material: mat.material, edge: e[0], edgeLen: e[1], edgeCode: mat.edgingCode, edgeName: mat.edging, note: note || '' }); }
    // a top wrap with no ref takes the next free M (16 Dec 2026: Pano's showed '()')
    var tw = s.topWrap || {}, wrapTop = tw.material ? (String(tw.code || '').trim() ? tw : ownBoardRef_(s, 'topWrap', [ownBoardOn_(s, 'innerBoard') ? ownBoardRef_(s, 'innerBoard') : null, shelfBoardOn_(s) ? shelfBoardRef_(s) : null, drw ? bxb : null].filter(Boolean))) : null, wrapUnder = tw.under === '' || tw.under == null ? 30 : Number(tw.under) || 0;
    if (wrapTop) parts.push({ name: 'Top', qty: 1, length: W, width: topOver ? D : Dc, thickness: T, code: s.board.code, material: s.board.material, edge: '', edgeLen: 0, note: 'wrapped in ' + wrapTop.material + ' (' + wrapTop.code + ') over the edges, ' + wrapUnder + ' under' + (topOver ? '; runs over the doors' : '') });
    else part('Top', 1, W, topOver ? D : Dc, T, s.board, 'all round', 2 * (W + (topOver ? D : Dc)), topOver ? 'runs over the doors' : '');
    part('Side', 2, sideH, Dc, T, s.board, 'front, back, bottom', 2 * sideH + Dc);
    part('Bottom', 1, W - 2 * T, Dc, T, s.board, 'front', W - 2 * T);
    if (nc > 1) part('Divider', nc - 1, divH, Din, Ti, ibd, 'front', divH, 'centred behind the door gap');
    var shelfRows = {}, hwIns = [], sLess = s.shelvesFixed === true || s.shelvesFixed === 'yes' ? 0 : 1;   // loose shelves are 1 mm under the opening, fixed ones fill it (Shane, 29 Dec 2026)
    if (ins) {
      if (ins.hang) part('Fixed shelf', 1, W - 2 * T, Din, Ti, ibd, 'front', W - 2 * T, 'under the hanging space, ' + ins.hang + ' clear below the top');
      if (ins.cuts.length) part('Divider (lower part)', ins.cuts.length, n2(ins.bot - ins.divTop), Din, Ti, ibd, 'front', n2(ins.bot - ins.divTop), 'from ' + (ins.hang ? 'the fixed shelf' : 'the top') + ' down to ' + (tier ? 'the shelf over the lower doors' : 'the bottom') + ', centred behind the door gap');
      if (ins.drw) {
        var drRows = {}; ins.bays.forEach(function (b) { drRows[b] = (drRows[b] || 0) + 1; });
        Object.keys(drRows).forEach(function (b) { part('Fixed shelf', drRows[b], Number(b), Din, Ti, ibd, 'front', Number(b), 'under the drawers'); });
        // drawers behind the doors: Blum undermount; on each carcass side the runner sits on a packer (carcass board) so the box clears the hinges
        var runner = runnerFor_('', 0, 0, Din).runner, boxH = Math.max(60, Math.floor((ins.drw - 50) / 5) * 5), bt = Number(bxb.thickness), gap = boxGap_(bt), boxL = runner - 10;
        ins.runner = runner; ins.boxL = boxL; ins.boxH = boxH; ins.gap = gap; ins.bt = bt; ins.boxes = [];
        ins.bays.forEach(function (b, i) {
          var pl = i === 0 ? Ti : 0, pr = i === ins.bays.length - 1 ? Ti : 0;
          ins.boxes.push({ w: n2(b - 2 * gap - pl - pr), packL: pl, packR: pr });
        });
        var bxRows = {}; ins.boxes.forEach(function (bx) { bxRows[bx.w] = (bxRows[bx.w] || 0) + 1; });
        part('Drawer box side', 2 * ins.bays.length, boxL, boxH, bt, bxb, 'top', boxL, 'Blum undermount ' + runner + ', inside drawers');
        Object.keys(bxRows).forEach(function (w) {
          var q = bxRows[w]; w = Number(w);
          part('Drawer box front / back', 2 * q, n2(w - 2 * bt), boxFrontH_(boxH, Bb), bt, bxb, 'top', n2(w - 2 * bt), 'sits on the bottom');
          part('Drawer bottom', q, n2(w - 2 * bt), boxL, Bb, bxBot, '', 0, 'between the sides, ' + BLUM_UNDER + ' up from their underside');
        });
        part('Packer', 2, runner, 40, Ti, ibd, '', 0, 'on each carcass side, the runner screwed to it: the drawer clears the hinges');
        hwIns.push(['Blum undermount soft-close runner, ' + runner + ' mm (pair)', ins.bays.length]);
      }
      if (ins.shelves) ins.bays.forEach(function (b) { var k2 = (b - sLess) + 'x' + (Din - sLess); shelfRows[k2] = shelfRows[k2] || { qty: 0, l: n2(b - sLess), w: Din - sLess }; shelfRows[k2].qty += ins.shelves; });
      if (ins.hang) { hwIns.push(['Hanging rail, cut to ' + (W - 2 * T) + ' mm', 1]); hwIns.push(['Hanging rail end bracket', 2]); }
    }
    if (tier) {
      part('Fixed shelf', 1, W - 2 * T, Din, Ti, ibd, 'front', W - 2 * T, 'behind the gap between the lower and upper doors, underside ' + tier.shelfBot + ' above the carcass bottom');
      if (tier.shelves) { var tk = (W - 2 * T - sLess) + 'x' + (Din - sLess); shelfRows[tk] = shelfRows[tk] || { qty: 0, l: n2(W - 2 * T - sLess), w: Din - sLess }; shelfRows[tk].qty += tier.shelves; }
    }
    (ins ? [] : (s.shelves || [])).forEach(function (count, i) {
      if (!count || !bays[i]) return;
      var k = (bays[i] - sLess) + 'x' + (Din - sLess);
      shelfRows[k] = shelfRows[k] || { qty: 0, l: n2(bays[i] - sLess), w: Din - sLess };
      shelfRows[k].qty += count;
    });
    var fixedShelves = s.shelvesFixed === true || s.shelvesFixed === 'yes', shelfAt = typeof s.shelfAt === 'string' ? s.shelfAt.split(/[,\s]+/).filter(Boolean).map(Number) : (s.shelfAt || []);
    Object.keys(shelfRows).forEach(function (k) { part('Shelf', shelfRows[k].qty, shelfRows[k].l, shelfRows[k].w, Ts, sbd, 'front', shelfRows[k].l, (fixedShelves ? 'fixed' : pinHoleCount(s) === 1 ? 'on pins, removable (set height)' : pinHoleCount(s) ? 'on pins, ' + pinHoleCount(s) + ' holes per pin' : 'on pins') + (shelfAt.length ? ', ' + shelfAt.join(' / ') + ' clear from the bottom' : '')); });
    if (drw) {
      var shR = {}, fcR = {}, bxS = {}, bxF = {}, bxB = {}, tally = function (o, k, q) { o[k] = (o[k] || 0) + q; };
      drw.cols.forEach(function (col) { if (!col) return; if (col.shelves.length) tally(shR, col.bay, col.shelves.length);
        col.faces.forEach(function (f) { tally(fcR, f.h + 'x' + col.fw, 1); tally(bxS, f.boxH, 2); tally(bxF, n2(col.boxW - 2 * drw.bt) + 'x' + f.boxH, 2); tally(bxB, n2(col.boxW - 2 * drw.bt), 1); }); });
      var two = function (k) { return k.split('x').map(Number); };
      Object.keys(shR).forEach(function (b) { part('Fixed shelf', shR[b], Number(b), Din, Ti, ibd, 'front', Number(b), 'between the drawers'); });
      Object.keys(fcR).forEach(function (k3) { var f = two(k3); part('Drawer face', fcR[k3], f[1], f[0], Td, db, 'all round', 2 * (f[0] + f[1])); });
      Object.keys(bxS).forEach(function (h) { part('Drawer box side', bxS[h], drw.boxL, Number(h), drw.bt, bxb, 'top', drw.boxL, 'undermount runner ' + drw.runner); });
      Object.keys(bxF).forEach(function (k3) { var f = two(k3); part('Drawer box front / back', bxF[k3], f[0], boxFrontH_(f[1], Bb), drw.bt, bxb, 'top', f[0], 'sits on the bottom'); });
      Object.keys(bxB).forEach(function (w) { part('Drawer bottom', bxB[w], Number(w), drw.boxL, Bb, bxBot, '', 0, 'between the sides, ' + BLUM_UNDER + ' up from their underside'); });
    }
    var doorRows = {}, slatRows = {};
    doors.forEach(function (w, i) {
      if (isD(i)) return;
      var slatted = slatDoors.indexOf(i + 1) !== -1;
      var key = w + (slatted ? 's' : '');
      doorRows[key] = doorRows[key] || { qty: 0, w: w, slatted: slatted };
      doorRows[key].qty++;
    });
    var slatInfo = null;
    if (arch) {
      if (slatDoors.length) throw new Error('Arched doors: not together with slatted doors');
      [[doorH, tier ? ' (upper)' : '']].concat(tier ? [[tier.h, ' (lower)']] : []).forEach(function (row) {
        var fr = {}; doors.forEach(function (w, i) { if (!isD(i)) fr[w] = (fr[w] || 0) + 1; });
        Object.keys(fr).sort().reverse().forEach(function (w) {
          w = Number(w); var o = archOf_({ arch: arch }, w, row[0]);
          if (o.w < 50) throw new Error('Arched doors: ' + arch.side + ' each side leaves no arch in a door ' + w + ' wide');
          if (o.h < o.r) throw new Error('Arched doors: a door ' + w + ' wide needs an arch ' + o.r + ' high, but it is only ' + row[0] + ' high: use narrower doors');
          part('Door face, arch' + row[1], fr[w], row[0], w, Tf, { code: fcb.code, material: fcb.material }, '', 0, 'arch ' + o.w + ' x ' + o.h + ' high, R' + o.r + '; glue on door');
          parts[parts.length - 1].noFinish = true;            // the door under it already counts for the finish
        });
      });
    }
    if (tier) { if (slatDoors.length) throw new Error('Lower doors: not with slatted doors'); var lowRows = {}; doors.forEach(function (w) { lowRows[w] = (lowRows[w] || 0) + 1; });
      Object.keys(lowRows).sort().reverse().forEach(function (w) { part('Door (lower)', lowRows[w], tier.h, Number(w), Td, db, 'all round', 2 * (tier.h + Number(w)), 'under the fixed shelf'); }); }
    Object.keys(doorRows).sort().reverse().forEach(function (k) {
      var r = doorRows[k];
      if (!r.slatted) { part(tier ? 'Door (upper)' : 'Door', r.qty, doorH, r.w, Td, db, 'all round', 2 * (doorH + r.w), topOver ? dGap + ' below the top' : ''); return; }
      var sb = sl.doorBoard || db, sw = sl.width || 45, sg = sl.gap || 31, m0 = sl.margin == null ? 20 : sl.margin;
      var cnt = Math.max(1, Math.floor((r.w - 2 * m0 + sg) / (sw + sg))), marg = n2((r.w - cnt * sw - (cnt - 1) * sg) / 2);
      slatInfo = { count: cnt, width: sw, gap: sg, margin: marg, thickness: sl.thickness };
      part('Door (slatted)', r.qty, doorH, r.w, sb.thickness, sb, 'all round', 2 * (doorH + r.w), cnt + ' slats ' + sw + ' wide, ' + sg + ' apart, ' + marg + ' in from each edge');
      part('Slat', r.qty * cnt, doorH, sw, sl.thickness, sl, '', 0, 'glued to the slatted door face');
    });
    // cable holes through the back, one per compartment; where (Shane, 28 Nov): top / middle / bottom
    // (top = centre of the upper quarter) and left / middle / right (left = centre of the outer quarter)
    var bh = s.backHoles || {}, holeD = Number(bh.diameter) || 0, holeV = bh.vertical || 'top', holeH = bh.horizontal || 'middle', holeIn = holeComps(bh, nc), holeAll = holeIn.length === nc;
    if (!holeIn.length) holeD = 0;
    part('Back (rebated ' + R + ' mm)', 1, W - 2 * T + 2 * R, H - 2 * T + 2 * R, B, s.back, '', 0, holeD ? holeIn.length + ' x Ø' + holeD + (holeAll ? ' holes, one per compartment: ' : ' hole' + (holeIn.length > 1 ? 's' : '') + ', ' + compWords(holeIn) + ': ') + (holeAll ? holeWords(holeV, holeH, H - 2 * T, holeD) : holeWords(holeV, holeH, H - 2 * T, holeD).replace(/ \(at least \d+\)$/, '')) : '');
    var base = s.base, plinth = base.type === 'plinth', steel = [], mid = base.middleRails || 0, frameL, frameW, legH;
    if (noBase) { frameL = 0; frameW = 0; legH = 0; }
    else if (plinth) {                                  // a box of carcass board under the carcass, set in from the ends, front and back
      frameL = W - 2 * base.insetX; frameW = D - (base.insetFront || 0) - (base.insetBack || 0); legH = base.height;
      part('Plinth front/back', 2, frameL, base.height, T, s.board, '', 0, base.insetX + ' in from each end');
      part('Plinth side', 2, frameW - 2 * T, base.height, T, s.board, '', 0, 'between the plinth front and back');
      var crossN = base.crossMembers == null ? nc - 1 : Number(base.crossMembers) || 0;
      if (crossN > 0) part('Plinth cross member', crossN, frameW - 2 * T, base.height, T, s.board, '', 0, crossN === nc - 1 ? 'under each divider' : 'evenly spaced');
    } else {
      frameL = W - 2 * base.insetX; frameW = D - 2 * base.insetY; legH = base.height - base.tube;
      var bar = function (name, qty, len) { steel.push({ name: name, qty: qty, length: len, code: base.code, material: base.material }); };
      bar('Long rail', 2, frameL);
      bar('Cross rail', 2 + mid, frameW - 2 * base.tube);
      var midLegs = base.middleLegs === true || base.middleLegs === 'yes';
      bar('Leg', 4 + (midLegs ? 2 * mid : 0), legH);
    }
    // hardware: 2 hinges per door; a door hinged on an end side is full overlay; on a divider, half overlay
    var full = 0, half = 0;
    var perDoor = hingesFor(doorH), perLow = tier ? hingesFor(tier.h) : 0, rowsN = tier ? 2 : 1;
    hinge.forEach(function (side, i) { if (isD(i)) return; var outer = side === 'L' ? i === 0 : i === n - 1; if (outer) full += perDoor + perLow; else half += perDoor + perLow; });   // a pair's inner doors are hinged on the side / divider of their compartment
    var hw = [];
    function item(code, qty, name) { hw.push({ code: code, qty: qty, name: name }); }
    var hc = 1, op = s.openers || {};
    op = openerItemFix(op);
    if (full) item('H' + hc++, full, 'Hinge, full overlay');
    if (half) item('H' + hc++, half, 'Hinge, half overlay');
    if (full + half) item('H' + hc++, full + half, 'Hinge plate');
    var knobDoors = doors.map(function (d, i) { return i; }).filter(function (i) { return !isD(i) && (slatDoors.indexOf(i + 1) === -1 || op.slatted); });
    var handleDoors = (typeof op.doors === 'string' ? op.doors.split(/[,\s]+/).filter(Boolean).map(Number) : (op.doors || [])).filter(function (x) { return x >= 1 && x <= n && !isD(x - 1); });
    if (op.type === 'handle' && !handleDoors.length) handleDoors = knobDoors.map(function (i) { return i + 1; });
    if (!nDoors) { /* drawers only: nothing on doors */ }
    else if (op.type === 'pushToOpen') item('H' + hc++, nDoors * rowsN, op.item);   // no separate housing (Shane, 29 Dec 2026): one saved on an older design is ignored
    else if (op.type === 'handle') { item('H' + hc++, handleDoors.length * rowsN, op.item || 'Bar handle'); if (op.otherItem && handleDoors.length < nDoors) item('H' + hc++, (nDoors - handleDoors.length) * rowsN, op.otherItem); }
    else if (op.type === 'knob' && knobDoors.length) item('H' + hc++, knobDoors.length * (op.perDoor || 1) * rowsN, op.item || 'Knob');
    var slatPush = slatPushOf_(op, slatDoors, handleDoors);
    if (slatPush.length && !(op.type === 'handle' && op.otherItem)) item('H' + hc++, slatPush.length, op.slattedItem);
    var shelfCount = (s.shelves || []).reduce(function (a, b) { return a + b; }, 0);
    if (ins) shelfCount = ins.shelves * ins.bays.length;
    if (tier) shelfCount += tier.shelves;
    if (shelfCount && !fixedShelves) item('H' + hc++, 4 * shelfCount, 'Shelf support pin (if not fixed)');
    hwIns.forEach(function (h) { item('H' + hc++, h[1], h[0]); });
    if (drw) [[drw.runnerName, drw.total], [drw.pull === 'none' ? '' : drw.handleName, drw.total]].forEach(function (h) {      // the same handle on the doors: one line
      if (!h[0]) return; var same = hw.filter(function (x) { return x.name === h[0]; })[0]; if (same) same.qty += h[1]; else item('H' + hc++, h[1], h[0]);
    });
    // material totals (what costing needs), plus edging in metres per edging material
    var totals = {}, edging = {};
    parts.forEach(function (p) {
      totals[p.code] = totals[p.code] || { code: p.code, material: p.material, unit: 'm²', amount: 0 };
      totals[p.code].amount += p.qty * p.length * p.width / 1e6;
      if (p.edgeLen) { var ek = p.edgeCode || 'E1'; edging[ek] = edging[ek] || { code: ek, material: p.edgeName || 'Edging', unit: 'm', amount: 0 }; edging[ek].amount += p.qty * p.edgeLen / 1000; }
    });
    steel.forEach(function (b) {
      totals[b.code] = totals[b.code] || { code: b.code, material: b.material, unit: 'm', amount: 0 };
      totals[b.code].amount += b.qty * b.length / 1000;
    });
    if (wrapTop) {   // the wrap: top + edges + the turn under, all round, plus 10% for cutting
      var wl = W + 2 * (T + wrapUnder), ww = (topOver ? D : Dc) + 2 * (T + wrapUnder);
      totals[wrapTop.code] = totals[wrapTop.code] || { code: wrapTop.code, material: wrapTop.material, unit: 'm²', amount: 0 };
      totals[wrapTop.code].amount += wl * ww * 1.1 / 1e6;
    }
    var list = Object.keys(totals).sort().map(function (k) { return totals[k]; }).concat(Object.keys(edging).sort().map(function (k) { return edging[k]; }));
    var den = pickScale(function (k) { return (W + D) * k <= 255 && (H + baseH) * k <= 80 && D * k <= 62; });
    return { scale: '1:' + den, k: 1 / den, materials: materialsOf([s.board, db, fcb, nc > 1 || ins || tier || drw ? ibd : null, drw || (ins && ins.drw) ? bxb : null, (s.shelves || []).some(Number) || (ins && ins.shelves) || (tier && tier.shelves) ? sbd : null, s.slats && slatDoors.length ? sl.doorBoard : null, slatDoors.length ? sl : null, s.back, plinth || noBase ? null : s.base, wrapTop]),
      nc: nc, doorsPer: doorsPer, doorComp: doorComp, drw: drw, ins: ins, tier: tier, hingesLow: perLow, wrapTop: wrapTop, noBase: noBase, baseH: baseH,
      topOver: topOver, dGap: dGap, doorH: doorH, hingesPerDoor: perDoor, plinth: plinth, handleDoors: handleDoors, holeD: holeD, holeV: holeV, holeH: holeH, holeIn: holeIn,
      T: T, Td: Td, Tf: Tf, arch: arch, boardFace: fcb, Ts: Ts, Ti: Ti, boardInner: ibd, boardShelf: sbd, boardBox: drw || (ins && ins.drw) ? bxb : undefined, Bb: drw || (ins && ins.drw) ? Bb : undefined, B: B, R: R, W: W, D: D, H: H, n: n, Dc: Dc, Din: Din, sideH: sideH, divH: divH, bays: bays, doors: doors, cuts: cuts, hinge: hinge, slatDoors: slatDoors, slatInfo: slatInfo,
      crossN: plinth ? (base.crossMembers == null ? nc - 1 : Number(base.crossMembers) || 0) : 0,
      frameL: frameL, frameW: frameW, legH: legH, parts: parts, steel: steel, hardware: hw, totals: list, shelfAt: shelfAt, overall: { width: W, depth: D, height: H + baseH } };
  }

  // ---------------------------------------------------------------- SVG helpers -----------
  var FONT = "font-family=\"'Helvetica Neue',Arial,'DejaVu Sans',sans-serif\"";
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function n2(v) { return Math.round(v * 100) / 100; }
  function line(x1, y1, x2, y2, w, extra) { return '<line x1="' + n2(x1) + '" y1="' + n2(y1) + '" x2="' + n2(x2) + '" y2="' + n2(y2) + '" stroke="#111" stroke-width="' + (w || 0.25) + '"' + (extra || '') + '/>'; }
  function rect(x, y, w, h, sw, fill, extra) { return '<rect x="' + n2(x) + '" y="' + n2(y) + '" width="' + n2(w) + '" height="' + n2(h) + '" fill="' + (fill || 'none') + '" stroke="#111" stroke-width="' + (sw || 0.35) + '"' + (extra || '') + '/>'; }
  function text(x, y, t, size, opts) {
    opts = opts || {};
    return '<text x="' + n2(x) + '" y="' + n2(y) + '" ' + FONT + ' font-size="' + (size || 2.4) + '"' +
      (opts.anchor ? ' text-anchor="' + opts.anchor + '"' : '') + (opts.weight ? ' font-weight="' + opts.weight + '"' : '') +
      (opts.fill ? ' fill="' + opts.fill + '"' : ' fill="#111"') + (opts.spacing ? ' letter-spacing="' + opts.spacing + '"' : '') +
      (opts.rotate ? ' transform="rotate(' + opts.rotate + ' ' + n2(x) + ' ' + n2(y) + ')"' : '') + '>' + esc(t) + '</text>';
  }
  var DASH = ' stroke-dasharray="1.2 0.8"';
  function tick(x, y) { return line(x - 0.9, y + 0.9, x + 0.9, y - 0.9, 0.3); }
  // horizontal dimension chain: xs are drawing x positions (sorted), values the real sizes
  function chainHit_(a, b, gap) { return gap < (String(a).length + String(b).length) * 0.6 + 0.4; }   // two 2.1 labels this far apart touch
  function chainLbl_(v) { return v != null && v !== '' && v !== 0 && v !== '0'; }   // a chain value that gets a label
  function hChain(xs, values, y, objY) {
    var out = '';
    out += line(xs[0], y, xs[xs.length - 1], y, 0.18);
    xs.forEach(function (x) { out += line(x, Math.min(objY, y) - (objY < y ? -1 : 1.2) , x, y + (objY < y ? 1.2 : 1.2), 0.15) + tick(x, y); });
    var flip = false;                                                           // two short ones side by side: the 2nd goes below the line
    for (var i = 0; i < values.length; i++) {
      if (!chainLbl_(values[i])) { flip = false; continue; }                   // e.g. a plinth set in 0: no "0" label
      var mid = (xs[i] + xs[i + 1]) / 2, wide = (xs[i + 1] - xs[i]) > 4.5;
      flip = !wide && i > 0 && !flip && (xs[i] - xs[i - 1]) <= 4.5 && chainLbl_(values[i - 1]) && chainHit_(values[i - 1], values[i], mid - (xs[i - 1] + xs[i]) / 2);
      out += text(mid, wide ? y - 0.8 : flip ? y + 2.9 : y - 2.6, values[i], 2.1, { anchor: 'middle' });
    }
    return out;
  }
  function vChain(ys, values, x, objX) {
    var out = '';
    out += line(x, ys[0], x, ys[ys.length - 1], 0.18);
    ys.forEach(function (y) { out += line(Math.min(objX, x) + 1, y, x + 1.2, y, 0.15) + tick(x, y); });
    var flip = false;                                                           // two short ones side by side: the 2nd goes on the other side
    for (var i = 0; i < values.length; i++) {
      if (!chainLbl_(values[i])) { flip = false; continue; }
      var mid = (ys[i] + ys[i + 1]) / 2, tall = Math.abs(ys[i + 1] - ys[i]) > 4.5;
      flip = !tall && i > 0 && !flip && Math.abs(ys[i] - ys[i - 1]) <= 4.5 && chainLbl_(values[i - 1]) && chainHit_(values[i - 1], values[i], Math.abs(mid - (ys[i - 1] + ys[i]) / 2));
      out += text(tall ? x - 0.8 : flip ? x + 2.9 : x - 2.6, mid, values[i], 2.1, { anchor: 'middle', rotate: -90 });
    }
    return out;
  }
  function viewTitle(x, y, num, title, scale) {
    return '<circle cx="' + (x + 2.6) + '" cy="' + (y - 1.3) + '" r="2.6" fill="none" stroke="#111" stroke-width="0.3"/>' +
      text(x + 2.6, y - 0.4, num, 2.6, { anchor: 'middle', weight: 'bold' }) +
      text(x + 7, y, title, 3.6, { weight: 'bold' }) + text(x + 7, y + 3.8, 'Scale ' + scale, 2.2);
  }
  function tag(x, y, code) {   // material/hardware reference bubble
    return '<rect x="' + n2(x - 2.6) + '" y="' + n2(y - 1.9) + '" width="5.2" height="3.4" rx="1.7" fill="#fff" stroke="#111" stroke-width="0.25"/>' + text(x, y + 0.75, code, 2, { anchor: 'middle', weight: 'bold' });
  }

  // ---------------------------------------------------------------- views ------------------
  // All views at 1:10 (k = 0.1 drawing-mm per real mm). (ox, oy) = left end at floor level.
  // withDoors: true = doors on (client), false = doors off with the joiners' marks (workshop),
  // 'inside' = doors off for the client (Shane, 28 Nov): shelves and dividers, no workshop marks
  function frontView(s, m, ox, oy, withDoors, opt) {
    opt = opt || {};                                  // opt.dimsBelow: the widths under the unit (another unit stands on it)
    var inside = withDoors === 'inside'; if (inside) withDoors = false;
    var k = m.k, W = m.W * k, H = m.H * k, b = m.baseH * k, T = m.T * k, out = '';
    var top = oy - b - H;
    // base: a plinth box, or a steel frame (legs at each end, rail along the front), or none (stands on another unit)
    var lx = (s.base.insetX || 0) * k, tb = (s.base.tube || 0) * k;
    if (m.plinth) out += rect(ox + lx, oy - b, W - 2 * lx, b, 0.3, '#c9ab7f');
    else if (!m.noBase) { out += rect(ox + lx, oy - b, tb, b, 0.3, '#222') + rect(ox + W - lx - tb, oy - b, tb, b, 0.3, '#222'); out += rect(ox + lx, oy - b, W - 2 * lx, tb, 0.3, '#222'); }
    if (m.wrapTop && withDoors !== true) out += rect(ox, top - 0.6, W, 0.6, 0.15, '#b98d5f');   // the leather over the top
    if (!m.plinth && !m.noBase && (s.base.middleLegs === true || s.base.middleLegs === 'yes')) for (var ml = 1; ml <= (s.base.middleRails || 0); ml++) { var mx = ox + lx + (W - 2 * lx - tb) * ml / ((s.base.middleRails || 0) + 1); out += rect(mx, oy - b, tb, b, 0.3, '#222'); }
    if (withDoors) {
      var x = ox, op = s.openers || {}, dTop = m.topOver ? top + (m.T + m.dGap) * k : top, dH = m.doorH * k;
      out += rect(ox, top, W, H, 0.4, '#efe4d2');
      if (m.topOver) out += rect(ox, top, W, T, 0.3, '#d9c4a0');
      var doorRow = function (dTop, dH, op) { x = ox; m.doors.forEach(function (d, i) {
        if (isDrw_(m, i)) { out += drwFaces_(m, m.drw.cols[m.doorComp[i]], x, top, k, true); x += d * k + s.doorGap * k; return; }
        out += rect(x, dTop, d * k, dH, 0.3, '#e8d9c0');
        if (m.arch) { var ao = archOf_(m, d, dH / k); out += '<path d="' + archPath_(ao, x, dTop, dH / k, k) + '" fill="#d6c29d" stroke="#111" stroke-width="0.25"/>'; if (i === 0) out += text(x + d * k / 2, dTop + (ao.top + ao.r) * k, 'R' + ao.r, 1.8, { anchor: 'middle', fill: '#555' }); }
        if (op.type === 'handle' && m.handleDoors.indexOf(i + 1) !== -1) {
          var hy = dTop + pullTop_(op, dH / k) * k, hl = (op.length || 160) * k;
          if (op.mount === 'edge') { var lw = Math.max(0.8, 10 * k), lx2 = m.hinge[i] === 'L' ? x + d * k - lw : x; out += rect(lx2, hy, lw, hl, 0.2, '#333'); }   // lip handle on the door edge
          else { var hx = m.hinge[i] === 'L' ? x + d * k - (op.fromEdge || 30) * k : x + (op.fromEdge || 30) * k; out += rect(hx - Math.max(0.6, 8 * k), hy, Math.max(1.2, 16 * k), hl, 0.2, '#333'); }
        }
        var slatted = m.slatDoors.indexOf(i + 1) !== -1;
        if (slatted && m.slatInfo) { for (var q = 0; q < m.slatInfo.count; q++) { var sx = x + (m.slatInfo.margin + q * (m.slatInfo.width + m.slatInfo.gap)) * k; out += rect(sx, dTop, m.slatInfo.width * k, dH, 0.2, '#d6be98'); } }
        if (op.type === 'knob' && (!slatted || op.slatted)) { var kx = m.hinge[i] === 'L' ? x + d * k - (op.fromEdge || 50) * k : x + (op.fromEdge || 50) * k; out += circle(kx, dTop + pullTop_(op, dH / k) * k, Math.max(0.8, 15 * k), '#333', 0.2); }
        x += d * k + s.doorGap * k;
      }); };
      doorRow(dTop, dH, op);
      if (m.tier) doorRow(top + (m.H - m.tier.h) * k, m.tier.h * k, tierOp(op, m));     // the lower doors
    } else {
      out += rect(ox, top, W, H, 0.35, '#f7f1e6');
      out += rect(ox, top, W, T, 0.3, '#d9c4a0');                                   // top, full width
      out += rect(ox, top + T, T, H - T, 0.3, '#d9c4a0') + rect(ox + W - T, top + T, T, H - T, 0.3, '#d9c4a0'); // sides to the floor
      out += rect(ox + T, top + H - T, W - 2 * T, T, 0.3, '#d9c4a0');               // bottom, between the sides
      if (m.ins) out += insideFront(s, m, ox, top, inside);
      out += tierFront(s, m, ox, top, inside);
      var secH = m.tier ? (m.H - m.T - m.tier.shelfTop) * k : H - 2 * T, TS = (m.Ts || m.T) * k, TI = (m.Ti || m.T) * k;   // the part the shelves are spread over; shelf thickness
      var cx = ox + T;
      m.bays.forEach(function (bay, i) {
        var shelves = m.ins ? 0 : (s.shelves || [])[i] || 0;        // bays come from the model (dividers centred on the door gaps)
        for (var j = 1; j <= shelves; j++) {
          var at = m.shelfAt[j - 1], sy = at && !m.tier ? top + H - T - (at + m.Ts) * k : top + T + secH * j / (shelves + 1) - TS / 2;   // shelf: given clear height from the bottom, else evenly
          out += rect(cx + 0.1, sy, bay * k - 0.2, TS, 0.25, 'none', DASH);
          out += text(cx + bay * k / 2, sy - 1, inside ? ((s.shelvesFixed === true || s.shelvesFixed === 'yes') ? 'fixed shelf' : 'adjustable shelf') : 'shelf', 1.8, { anchor: 'middle' });
        }
        if (m.holeD && m.holeIn.indexOf(i + 1) !== -1) { var ha = holeAt(m.holeV, m.holeH, m.H - 2 * m.T, bay, m.holeD), hy = top + T + ha.y * k; out += circle(cx + ha.x * k, hy, m.holeD * k / 2, '#fff', 0.25) + (i + 1 === m.holeIn[0] ? text(cx + ha.x * k + m.holeD * k / 2 + 1, hy + 0.7, 'Ø' + m.holeD + ' in the back', 1.6, { fill: '#555' }) : ''); }
        if (m.drw && m.drw.cols[i]) out += drwInside_(m, m.drw.cols[i], cx, top, k, inside);
        cx += bay * k;
        if (i < m.bays.length - 1) { out += rect(cx, top + T, TI, H - 2 * T, 0.3, '#d9c4a0'); cx += TI; }
      });
      // hinge plates (Shane, 28 Nov: the joiners need to see where they go on the carcass)
      if (!inside) {
      var dt = m.topOver ? m.T + m.dGap : 0, hys = hingeYs(s, m), memX = [ox], acc = ox, pw = Math.max(0.9, 12 * k), ph = Math.max(1.6, 48 * k), opw = openerItemFix(s.openers || {});
      if (m.tier) hys = hys.concat(hingeYsFor(s, m.tier.h, m.hingesLow).map(function (y) { return n2(m.H - m.tier.h + y); }));   // the lower doors' hinges, from the carcass top too
      m.bays.forEach(function (bay, i) { acc += (i ? TI : T) + bay * k; memX.push(acc); });
      var dx0 = ox;
      m.doors.forEach(function (dw, i) {
        if (isDrw_(m, i)) { dx0 += (dw + s.doorGap) * k; return; }
        var c = m.doorComp[i], left = m.hinge[i] === 'L', px = left ? memX[c] + (c ? TI : T) : memX[c + 1] - pw;
        hys.forEach(function (y) { out += rect(px, top + (dt + y) * k - ph / 2, pw, ph, 0.15, '#333'); });
        var hasHandle = doorHasPull_(opw, m, i), pushDoor = opw.type === 'pushToOpen' || slatPushOf_(opw, m.slatDoors, m.handleDoors).indexOf(i + 1) !== -1;
        var lbl = dw * k < 30 ? 'D' + (i + 1) + ': hinge ' + (left ? 'L' : 'R') : 'D' + (i + 1) + (m.tier ? ' (both rows)' : '') + ': hinged ' + (left ? 'left' : 'right') + (hasHandle ? ', ' + (opw.type === 'knob' ? 'knob' : 'handle') + ' ' + (left ? 'right' : 'left') : pushDoor ? ', push to open' : '');
        out += text(dx0 + dw * k / 2, top + H - T - 1.6 - (m.n > m.nc && i % 2 ? 2.2 : 0), lbl, 1.6, { anchor: 'middle', fill: '#444' });
        dx0 += (dw + s.doorGap) * k;
      });
      var c0 = [top].concat(hys.map(function (y) { return top + (dt + y) * k; })), v0 = [dt + hys[0]].concat(hys.slice(1).map(function (y, i) { return y - hys[i]; }));
      var fd = firstDoor_(m), fc = fd < 0 ? 0 : m.doorComp[fd], hx0 = fc ? memX[fc] + TI : ox + T;      // the first compartment with a door
      if (!m.ins && !m.tier && fd >= 0) out += vChain(c0, v0, hx0 + 7, hx0);              // hinge heights, inside the first compartment

      if (fd >= 0) out += text(ox, oy + 9.5, '■ hinge plates on the sides / dividers, centred ' + ((s.setout || {}).pinRowsFromEdge || 37) + ' in from the front edge; heights from the top of the carcass ' + (m.ins || m.tier ? '(' + hys.join(' / ') + ')' : fc ? '(in compartment ' + (fc + 1) + ')' : '(in the first compartment)') + ', the same on every hinged side', 1.7, { fill: '#444' });
      }
    }
    // dimensions
    if (inside) {                                                   // the client's inside view: compartments and heights only
      var xi = [ox], vi = [], qi = ox, nb = m.bays.length, ti = m.Ti || m.T; xi.push(qi += T); vi.push(m.T);
      m.bays.forEach(function (bay, i) { var e = i < nb - 1 ? ti : m.T; xi.push(qi += bay * k); vi.push(bay); xi.push(qi += e * k); vi.push(e); });
      return out + hChain(xi, vi, top - 4, top) + (m.ins ? insideChain(m, ox, top) : carcChain(m, ox, top));
    }
    var yW = opt.dimsBelow ? oy + 15 : top - 9, yD = opt.dimsBelow ? oy + 10 : top - 4, objY = opt.dimsBelow ? oy : top;
    out += hChain([ox, ox + W], [m.W], yW, objY);
    if (withDoors) {
      var xs = [ox], vals = [];
      var p = ox;
      m.doors.forEach(function (d, i) { p += d * k; xs.push(p); vals.push(d); if (i < m.doors.length - 1) { p += s.doorGap * k; xs.push(p); vals.push(s.doorGap); } });
      out += hChain(xs, vals, yD, objY);
    } else {
      var xs2 = [ox], vals2 = [], q = ox;
      var nb2 = m.bays.length, ti2 = m.Ti || m.T; xs2.push(q += T); vals2.push(m.T);
      m.bays.forEach(function (bay, i) { var e2 = i < nb2 - 1 ? ti2 : m.T; xs2.push(q += bay * k); vals2.push(bay); xs2.push(q += e2 * k); vals2.push(e2); });
      out += hChain(xs2, vals2, top - 4, top);
    }
    if (!withDoors) out += m.ins ? insideChain(m, ox, top) : carcChain(m, ox, top);
    else if (m.topOver) out += vChain([top, top + T, top + T + m.dGap * k, top + H], [m.T, m.dGap, m.doorH], ox - 5, ox);
    var vx = opt.vLeft ? ox : ox + W, vs = opt.vLeft ? -1 : 1;                   // opt.vLeft: another unit stands on the right
    var vo = opt.vLeft && withDoors && m.topOver ? 6 : 0;                         // clear of the door chain at ox - 5
    if (m.noBase) { out += vChain([top, oy], [m.H], vx + (5 + vo) * vs, vx); return out; }
    if (withDoors && m.tier) out += vChain([top, top + m.tier.upH * k, oy - b - m.tier.h * k, oy - b, oy], [m.tier.upH, s.doorGap, m.tier.h, m.baseH], vx + (5 + vo) * vs, vx);   // upper doors, gap, lower doors
    else out += vChain([top, oy - b, oy], [m.H, m.baseH], vx + (5 + vo) * vs, vx);
    out += vChain([top, oy], [m.H + m.baseH], vx + (11 + vo) * vs, vx);
    if (m.plinth) out += hChain([ox, ox + lx, ox + W - lx, ox + W], [s.base.insetX, m.frameL, s.base.insetX], oy + 5, oy);
    else { var lxs = [ox, ox + lx, ox + lx + tb, ox + W - lx - tb, ox + W - lx, ox + W]; out += hChain(lxs, [s.base.insetX, s.base.tube, m.frameL - 2 * s.base.tube, s.base.tube, s.base.insetX], oy + 5, oy); }
    return out;
  }
  // The faces of a compartment with drawers, from outside. (x, top) = the face's left and the top of the carcass, k = scale; dims = heights too.
  function drwFaces_(m, col, x, top, k, dims) {
    var D = m.drw, w = col.fw * k, out = '';
    col.faces.forEach(function (f) {
      var y = top + f.y * k; out += rect(x, y, w, f.h * k, 0.3, '#e8d9c0');
      if (D.pull === 'edge') out += rect(x + (w - D.handleL * k) / 2, y, D.handleL * k, Math.max(0.8, 16 * k), 0.2, '#333');
      else if (D.pull === 'bar') out += rect(x + (w - D.handleL * k) / 2, y + D.fromTop * k - Math.max(0.4, 6 * k), D.handleL * k, Math.max(0.8, 12 * k), 0.2, '#333');
      else if (D.pull === 'knob') out += circle(x + w / 2, y + D.fromTop * k, Math.max(0.8, 15 * k), '#333', 0.2);
    });
    if (dims) { var p = [], v = []; col.faces.forEach(function (f, i) { p.push(top + f.y * k, top + (f.y + f.h) * k); if (i) v.push(n2(f.y - col.faces[i - 1].y - col.faces[i - 1].h)); v.push(f.h); }); out += vChain(p, v, x + Math.min(8, w * 0.2), x + Math.min(8, w * 0.2) - 1); }
    return out;
  }
  // The same compartment with the faces off: the fixed shelves between the drawers and the boxes (dashed for the workshop)
  function drwInside_(m, col, x, top, k, client) {
    var D = m.drw, out = '';
    col.shelves.forEach(function (y) { out += rect(x, top + y * k, col.bay * k, m.Ti * k, 0.3, '#d9c4a0'); });
    col.faces.forEach(function (f) {
      out += rect(x + D.side * k, top + f.boxY * k, col.boxW * k, f.boxH * k, 0.25, client ? '#efe4d2' : 'none', client ? '' : DASH);
      out += text(x + col.bay * k / 2, top + (f.boxY + f.boxH / 2) * k + 0.6, 'drawer', 1.7, { anchor: 'middle', fill: '#444' });
    });
    if (!client) { var p = [], v = []; col.faces.forEach(function (f, i) { if (i) v.push(n2(f.openTop - col.faces[i - 1].openTop - col.faces[i - 1].open)); p.push(top + f.openTop * k, top + (f.openTop + f.open) * k); v.push(f.open); });
      if (!D.shelf) { p = p.filter(function (a, i) { return i === 0 || Math.abs(a - p[i - 1]) > 0.001; }); v = v.filter(Boolean); }
      out += vChain(p, v, x + col.bay * k - 3, x + col.bay * k - 4); }
    return out;
  }
  // The inside of a one-compartment cabinet (Lambro's tall unit, Shane 12 Dec 2026): fixed shelves, the lower
  // divider(s), the hanging rail, the drawers and the shelves of the lower part. (ox, top) = the carcass's top left.
  function insideFront(s, m, ox, top, client) {
    var k = m.k, T = m.T * k, ti = m.Ti || m.T, TI = ti * k, I = m.ins, out = '', W = m.W * k, H = m.H * k;
    I.panels.forEach(function (pn) { out += rect(ox + T, top + pn.y * k, W - 2 * T, TI, 0.3, '#d9c4a0'); });
    I.cuts.forEach(function (cx) { out += rect(ox + (cx - ti / 2) * k, top + I.divTop * k, TI, (I.bot - I.divTop) * k, 0.3, '#d9c4a0'); });
    if (I.hang) {
      var ry = top + (m.T + I.railFromTop) * k;
      out += line(ox + T + 0.6, ry, ox + W - T - 0.6, ry, Math.max(0.5, 25 * k), ' stroke="#6b6b6b" stroke-linecap="round"');
      out += text(ox + W / 2, ry - 1.6, 'hanging rail', 1.7, { anchor: 'middle', fill: '#444' });
      out += text(ox + W / 2, top + (m.T + I.hang * 0.62) * k, 'hanging space', 1.8, { anchor: 'middle', fill: '#777' });
    }
    var lefts = [m.T]; I.cuts.forEach(function (cx) { lefts.push(cx + ti / 2); });
    I.bays.forEach(function (b, i) {
      var x0 = ox + lefts[i] * k, bw = b * k;
      if (I.drw) {
        var bx = I.boxes[i], by0 = top + (I.drawerTop + (I.drw - I.boxH) / 2) * k;
        out += rect(x0 + (I.gap + bx.packL) * k, by0, bx.w * k, I.boxH * k, 0.25, '#efe4d2');
        out += text(x0 + bw / 2, by0 + I.boxH * k / 2 + 0.7, 'drawer', 1.7, { anchor: 'middle', fill: '#444' });
      }
      for (var j = 1; j <= I.shelves; j++) {
        var TS = (m.Ts || m.T) * k, sy = top + (I.lowTop + I.lowH * j / (I.shelves + 1)) * k - TS / 2;
        out += rect(x0 + 0.1, sy, bw - 0.2, TS, 0.25, 'none', DASH);
        out += text(x0 + bw / 2, sy - 1, client ? 'shelf' : (s.shelvesFixed === true || s.shelvesFixed === 'yes' ? 'fixed shelf' : 'adjustable shelf'), 1.7, { anchor: 'middle' });
      }
    });
    return out;
  }
  function insideChain(m, ox, top) {             // the heights down the left: top, hanging space, shelf, drawers, shelf, lower part, bottom
    var k = m.k, I = m.ins, ys = [0, m.T], vs = [m.T], y = m.T, ti = m.Ti || m.T;
    if (I.hang) { ys.push(y += I.hang); vs.push(I.hang); ys.push(y += ti); vs.push(ti); }
    if (I.drw) { ys.push(y += I.drw); vs.push(I.drw); ys.push(y += ti); vs.push(ti); }
    ys.push(y += I.lowH); vs.push(Math.round(I.lowH * 10) / 10);
    if (m.tier) { ys.push(y += ti); vs.push(ti); ys.push(y += m.tier.lowClear); vs.push(m.tier.lowClear); }
    ys.push(m.H); vs.push(m.T);
    var out = vChain(ys.map(function (v) { return top + v * k; }), vs, ox - 5, ox);
    if (I.hang) out += vChain([top + m.T * k, top + (m.T + I.railFromTop) * k], [I.railFromTop], ox + m.T * k + 6, ox + m.T * k);
    return out;
  }
  // knob / handle on the lower doors: as the upper ones, but its own distance from the (lower) door top
  function tierOp(op, m) { var o = {}; for (var q in op) o[q] = op[q]; if (m.tier && m.tier.fromTop != null) o.fromTop = m.tier.fromTop; return o; }
  // the shelf behind the gap over the lower doors and the shelves under it (front views, carcass and inside)
  function tierFront(s, m, ox, top, client) {
    if (!m.tier) return '';
    var k = m.k, T = m.T * k, W = m.W * k, t = m.tier, out = rect(ox + T, top + (m.H - t.shelfTop) * k, W - 2 * T, (m.Ti || m.T) * k, 0.3, '#d9c4a0');
    if (!client) out += text(ox + W / 2, top + (m.H - t.shelfBot) * k + 2.2, 'fixed shelf (behind the door gap)', 1.5, { anchor: 'middle', fill: '#444' });
    for (var j = 1; j <= t.shelves; j++) {
      var TS = (m.Ts || m.T) * k, sy = top + (m.H - t.shelfBot + t.lowClear * j / (t.shelves + 1)) * k - TS / 2;
      out += rect(ox + T + 0.1, sy, W - 2 * T - 0.2, TS, 0.25, 'none', DASH) + text(ox + W / 2, sy - 1, client ? 'shelf' : (s.shelvesFixed === true || s.shelvesFixed === 'yes' ? 'fixed shelf' : 'adjustable shelf'), 1.7, { anchor: 'middle' });
    }
    return out;
  }
  function carcChain(m, ox, top) {               // heights down the left of a carcass with no inside layout
    var k = m.k, T = m.T * k, H = m.H * k;
    if (!m.tier) return vChain([top, top + T, top + H - T, top + H], [m.T, m.H - 2 * m.T, m.T], ox - 5, ox);
    var t = m.tier, a = top + (m.H - t.shelfTop) * k, b2 = top + (m.H - t.shelfBot) * k;
    return vChain([top, top + T, a, b2, top + H - T, top + H], [m.T, n2(m.H - m.T - t.shelfTop), m.Ti || m.T, t.lowClear, m.T], ox - 5, ox);
  }
  // shelf pin holes (Shane, 29 Nov): 'run' = a full run, height adjustable; 1 = one hole per pin (shelf removable
  // at a set height); 3 / 5 = that many holes per pin, centred on the set height
  function pinHoleCount(s) { var v = String(s.pinHoles == null || s.pinHoles === '' ? 'run' : s.pinHoles); return v === 'run' ? 0 : Math.max(1, Number(v) || 1); }
  function pinWords(s, pitch) { var c = pinHoleCount(s); return c ? (c === 1 ? 'one hole per pin, at the shelf height (removable, not adjustable)' : c + ' holes per pin, ' + pitch + ' apart, centred on the shelf height') : 'a full run ' + pitch + ' apart (height adjustable)'; }
  var PIN_BELOW = 3;   // hole centre below the shelf underside (Ø5 pin, the shelf sits on it)
  function shelfUndersides(m, n, ih) {   // from the top of the bottom panel, lowest first; as drawn in the front view
    var out = [];
    for (var j = 1; j <= n; j++) { var at = (m.shelfAt || [])[j - 1]; out.push(at ? at : ih * (n + 1 - j) / (n + 1) - (m.Ts || m.T) / 2); }
    return out.sort(function (a, b) { return a - b; });
  }
  function isFixed_(s) { return s.shelvesFixed === true || s.shelvesFixed === 'yes'; }
  // Fixed shelves have no pin holes to go by, so the workshop gets their heights (Shane, 29 Dec 2026): the undersides above the
  // bottom panel (or above the shelf over the lower doors), lowest first, for a compartment with n shelves; as they are drawn.
  function fixedUndersides(m, n) { return m.tier ? shelfUndersides({ T: m.T, Ts: m.Ts }, n, m.H - m.T - m.tier.shelfTop) : shelfUndersides(m, n, m.H - 2 * m.T); }
  function sideView(s, m, ox, oy, section, opt) {
    opt = opt || {};                                  // opt.noTopDims: another unit stands on this one
    var k = m.k, D = m.D * k, H = m.H * k, b = m.baseH * k, T = m.T * k, TS = (m.Ts || m.T) * k, B = m.B * k, R = m.R * k, Dc = m.Dc * k, out = '';
    var top = oy - b - H;
    out += rect(ox, top, Dc, H, 0.35, section ? '#f7f1e6' : '#efe4d2');          // side panel / carcass
    if (m.wrapTop) out += rect(ox - 0.6, top - 0.6, Dc + 0.6, T + 1.2, 0.15, '#b98d5f');   // the leather wrapped over the top
    if (section) {
      out += rect(ox, top, Dc, T, 0.3, '#d9c4a0') + rect(ox, top + H - T, Dc, T, 0.3, '#d9c4a0');
      out += rect(ox, top + T - R, B, H - 2 * T + 2 * R, 0.3, '#c9b48e');        // back in its rebate
      if (m.ins) {
        var I = m.ins;
        I.panels.forEach(function (pn) { out += rect(ox + B, top + pn.y * k, m.Din * k, (m.Ti || m.T) * k, 0.3, '#d9c4a0'); });
        if (I.hang) { out += circle(ox + Dc / 2, top + (m.T + I.railFromTop) * k, Math.max(0.6, 12 * k), '#888', 0.2) + text(ox + Dc / 2, top + (m.T + I.railFromTop) * k - 1.4, 'rail', 1.5, { anchor: 'middle', fill: '#444' }); }
        if (I.drw) { var by0 = top + (I.drawerTop + (I.drw - I.boxH) / 2) * k, bx0 = ox + Dc - (I.boxL + 2) * k; out += rect(bx0, by0, I.boxL * k, I.boxH * k, 0.2, 'none', DASH) + line(bx0, by0 + I.boxH * k + 0.6, bx0 + I.boxL * k, by0 + I.boxH * k + 0.6, 0.4) + text(bx0 + I.boxL * k / 2, by0 + I.boxH * k / 2 + 0.6, 'drawer', 1.5, { anchor: 'middle', fill: '#444' }); }
        for (var j = 1; j <= I.shelves; j++) { var sy = top + (I.lowTop + I.lowH * j / (I.shelves + 1)) * k - TS / 2; out += rect(ox + B + 0.1, sy, (m.Din - (isFixed_(s) ? 0 : 1)) * k, TS, 0.25, 'none', DASH); }
      } else {
      // the shelves as the front view draws them (Shane, 16 Dec 2026: the section showed one shelf in the middle
      // whatever the count): the first compartment that has shelves, the one the pin holes are dimensioned for
      var sc0 = 0, shA = s.shelves || []; while (sc0 < shA.length - 1 && !(shA[sc0] > 0)) sc0++;
      var nSh = shA[sc0] || 0, secH = m.tier ? (m.H - m.T - m.tier.shelfTop) * k : H - 2 * T;
      for (var sj = 1; sj <= nSh; sj++) {
        var sat = (m.shelfAt || [])[sj - 1], shy = sat && !m.tier ? top + H - T - (sat + (m.Ts || m.T)) * k : top + T + secH * sj / (nSh + 1) - TS / 2;
        out += rect(ox + B + 0.1, shy, (m.Din - (isFixed_(s) ? 0 : 1)) * k, TS, 0.25, 'none', DASH);
        out += text(ox + B + 2, shy - 1, 'shelf', 1.8);
      }
      }
      if (m.tier) {
        var tt = m.tier;
        out += rect(ox + B, top + (m.H - tt.shelfTop) * k, m.Din * k, (m.Ti || m.T) * k, 0.3, '#d9c4a0');
        for (var tj = 1; tj <= tt.shelves; tj++) { var tsy = top + (m.H - tt.shelfBot + tt.lowClear * tj / (tt.shelves + 1)) * k - TS / 2; out += rect(ox + B + 0.1, tsy, (m.Din - (isFixed_(s) ? 0 : 1)) * k, TS, 0.25, 'none', DASH); }
      }
      out += text(ox + B + 1.2, top + T + 3 + (m.ins && m.ins.hang ? (m.ins.railFromTop + 40) * k : 0), 'back in rebate', 1.6, { fill: '#555' });
      // shelf pin holes on the inside face of the sides / dividers (Shane, 28 Nov), when the shelves are adjustable
      var so = s.setout || {}, rowsIn = so.pinRowsFromEdge || 37, pitch = so.pinPitch || 32, shelfN = m.ins ? 0 : (s.shelves || []).reduce(function (a, b) { return a + b; }, 0);
      if (nSh && !m.ins && isFixed_(s)) {
        var fy = top + H - (m.tier ? m.tier.shelfTop : m.T) * k, fp = [fy], fv = [], at0 = 0, Tsh = m.Ts || m.T;
        fixedUndersides(m, nSh).forEach(function (u) { fp.push(fy - u * k, fy - (u + Tsh) * k); fv.push(n2(u - at0), Tsh); at0 = u + Tsh; });
        fp.push(top + T); fv.push(n2((fy - top - T) / k - at0));
        out += vChain(fp.reverse(), fv.reverse(), ox + Dc - 12, ox + Dc - 8);
      }
      if (shelfN && !isFixed_(s)) {
        var ihm = m.H - 2 * m.T, first = 100, ys = [], xr = [ox + (m.B + rowsIn) * k, ox + Dc - rowsIn * k], rr = Math.max(0.3, 2.5 * k), pc = pinHoleCount(s);
        if (!pc) for (var py = first; py <= ihm - 100 + 0.01; py += pitch) ys.push(py);
        else {
          var comp = 0; while (comp < (s.shelves || []).length - 1 && !(s.shelves[comp] > 0)) comp++;
          var cs = shelfUndersides(m, s.shelves[comp] || 0, ihm).map(function (u) { return Math.round((u - PIN_BELOW) * 10) / 10; });
          cs.forEach(function (c0) { for (var q = 0; q < pc; q++) ys.push(c0 + (q - (pc - 1) / 2) * pitch); });
        }
        ys.forEach(function (py) { xr.forEach(function (px) { out += circle(px, top + H - T - py * k, rr, '#fff', 0.12); }); });
        if (ys.length && pc) {
          var y1 = top + H - T, pts = [top + T], vals = [], prev = ihm;
          cs.slice().reverse().forEach(function (c0) { pts.push(y1 - c0 * k); vals.push(Math.round((prev - c0) * 10) / 10); prev = c0; });
          pts.push(y1); vals.push(prev);
          out += vChain(pts, vals, ox + Dc - rowsIn * k - 4, ox + Dc - rowsIn * k);
          out += hChain([ox + B, xr[0]], [rowsIn], y1 - 2.5, y1) + hChain([xr[1], ox + Dc], [rowsIn], y1 - 2.5, y1);
          out += text(ox + B + 1.2, top + T + 6, 'Ø5 pin holes, ' + pc + ' per pin' + ((s.shelves || []).length > 1 ? ' (comp. ' + (comp + 1) + ')' : ''), 1.4, { fill: '#555' });
        } else if (ys.length) {
          var yTop = ys[ys.length - 1], y0 = top + H - T;
          out += vChain([top + T, y0 - yTop * k, y0 - first * k, y0], [Math.round(ihm - yTop), Math.round(yTop - first), first], ox + Dc - rowsIn * k - 4, ox + Dc - rowsIn * k);
          out += hChain([ox + B, xr[0]], [rowsIn], y0 - 2.5, y0) + hChain([xr[1], ox + Dc], [rowsIn], y0 - 2.5, y0);
          out += text(ox + Dc / 2, y0 - first * 0.45 * k, 'Ø5 shelf pin holes, ' + pitch + ' apart', 1.5, { anchor: 'middle', fill: '#555' });
        }
      }
    }
    if (m.topOver) out += rect(ox, top, D, T, 0.3, '#d9c4a0') + rect(ox + Dc, top + (m.T + m.dGap) * k, m.Td * k, m.doorH * k, 0.3, '#e8d9c0');   // top over the door
    else if (m.tier) out += rect(ox + Dc, top, m.Td * k, m.tier.upH * k, 0.3, '#e8d9c0') + rect(ox + Dc, top + (m.H - m.tier.h) * k, m.Td * k, m.tier.h * k, 0.3, '#e8d9c0');   // upper and lower doors
    else out += rect(ox + Dc, top, m.Td * k, H, 0.3, '#e8d9c0');                  // door
    if (m.Tf) { var fx = ox + Dc + m.Td * k, fr = m.topOver ? [[m.T + m.dGap, m.doorH]] : m.tier ? [[0, m.tier.upH], [m.H - m.tier.h, m.tier.h]] : [[0, m.H]]; fr.forEach(function (q) { out += rect(fx, top + q[0] * k, m.Tf * k, q[1] * k, 0.2, '#d6c29d'); }); }   // the arched face on the door
    var dpX = [ox + Dc, ox + Dc + m.Td * k], dpV = [n2(m.Td + m.Tf)]; if (m.Tf) { dpX[1] = ox + D; if (!opt.noTopDims) out += text(ox + D + 1.5, top - 3.3, m.Td + ' + ' + m.Tf, 1.8, { fill: '#555' }); }   // door with its face, and the two apart
    var by = (s.base.insetY || 0) * k, tb = (s.base.tube || 0) * k, pb = (s.base.insetBack || 0) * k, pf = (s.base.insetFront || 0) * k;
    if (m.noBase) {
      out += hChain([ox, ox + D], [m.D], top - 9, top);
      out += section ? hChain([ox, ox + B].concat(dpX), [m.B, m.Din].concat(dpV), top - 4, top) : hChain([ox].concat(dpX), [m.Dc].concat(dpV), top - 4, top);
      return out + vChain([top, oy], [m.H], ox + D + 5, ox + D);
    }
    if (m.plinth) out += rect(ox + pb, oy - b, D - pb - pf, b, 0.3, '#c9ab7f');
    else { out += rect(ox + by, oy - b, tb, b, 0.3, '#222') + rect(ox + D - by - tb, oy - b, tb, b, 0.3, '#222'); out += rect(ox + by, oy - b, D - 2 * by, tb, 0.3, '#222'); }
    if (!opt.noTopDims) {
    out += hChain([ox, ox + D], [m.D], top - 9, top);
    out += section ? hChain([ox, ox + B].concat(dpX), [m.B, m.Din].concat(dpV), top - 4, top) : hChain([ox].concat(dpX), [m.Dc].concat(dpV), top - 4, top);
    }
    if (opt.noVDims) return out;                      // a shorter unit drawn behind a taller one beside it
    out += vChain([top, oy - b, oy], [m.H, m.baseH], ox + D + 5, ox + D);
    if (m.plinth) { var px = [ox + pb], pv = [m.frameW]; if (pb > 0) { px.unshift(ox); pv.unshift(s.base.insetBack); } px.push(ox + D - pf); if (pf > 0) { px.push(ox + D); pv.push(s.base.insetFront); } out += hChain(px, pv, oy + 5, oy); }
    else out += hChain([ox, ox + by, ox + by + tb, ox + D - by - tb, ox + D - by, ox + D], [s.base.insetY, s.base.tube, m.frameW - 2 * s.base.tube, s.base.tube, s.base.insetY], oy + 5, oy);
    return out;
  }
  function topView(s, m, ox, oy) {        // (ox, oy) = back-left corner
    var k = m.k, W = m.W * k, D = m.D * k, T = m.T * k, B = m.B * k, Dc = m.Dc * k, out = '';
    out += rect(ox, oy, W, m.topOver ? D : Dc, 0.35, '#efe4d2');
    var x = ox;
    if (!m.topOver) m.doors.forEach(function (d) { out += rect(x, oy + Dc, d * k, m.Td * k, 0.25, '#e8d9c0'); x += d * k + s.doorGap * k; });
    else out += text(ox + W / 2, oy + D - 1.5, 'top runs over the doors', 1.7, { anchor: 'middle', fill: '#666' });
    var cx = ox + T;
    var TI = (m.Ti || m.T) * k;
    m.bays.forEach(function (bay, i) { cx += bay * k; if (i < m.bays.length - 1) out += line(cx, oy + B, cx, oy + Dc, 0.2, DASH) + line(cx + TI, oy + B, cx + TI, oy + Dc, 0.2, DASH); cx += TI; });
    out += line(ox + T, oy + B, ox + W - T, oy + B, 0.2, DASH);                  // back, hidden in its rebate
    out += hChain([ox, ox + W], [m.W], oy - 4, oy);
    out += m.topOver ? vChain([oy, oy + D], [m.D], ox + W + 5, ox + W) : vChain([oy, oy + Dc, oy + D], [m.Dc, n2(m.Td + m.Tf)], ox + W + 5, ox + W);
    return out;
  }
  // the setting-out door's scale: 1:10 when it fits (its width beside the notes, its height above the cutting list), else smaller
  // the setting-out scale: the largest door that leaves room for its notes (beside it, or under it) above the view
  // title (Shane, 16 Dec 2026: Pano's notes ran over the title and the cutting list)
  var SETOUT_Y0 = 134, SETOUT_YMAX = 199;
  function setoutLayout(s, m, pw) {
    var L = [10, 15, 20, 25, 30, 40], notes = setoutNotes(s, m), first = null, dw0 = m.doors[setoutDoor_(openerItemFix(s.openers || {}), m)];
    function notesH(nw) { return notes.reduce(function (a, t) { return a + wrapLines(t, nw, 1.7).length * 1.7 * 1.3 + 1.2; }, 0); }
    for (var i = 0; i < L.length; i++) {
      if (!(dw0 / L[i] <= pw * 0.55 && m.doorH / L[i] <= 64)) continue;
      var dw = dw0 / L[i], dh = m.doorH / L[i], nw = pw - dw - 14, lay;
      lay = nw >= 40 ? { den: L[i], beside: true, h: Math.max(dh + 6, notesH(nw) + 2) } : { den: L[i], beside: false, h: dh + 8 + notesH(pw) };
      if (!first) first = lay;
      if (SETOUT_Y0 + lay.h <= SETOUT_YMAX) return lay;
    }
    return first || { den: 40, beside: dw0 / 40 + 54 <= pw };
  }
  function setoutDen(s, m, pw) { return setoutLayout(s, m, pw).den; }
  // hardware setting out: one door seen from the inside, hinge cups and handle dimensioned, notes
  function cabSetout(s, m, x0, y0, pw) {
    var so = s.setout || {}, fromEnd = so.hingeFromEnd || 100, cup = so.cupDia || 35, cupE = so.cupFromEdge || 22, rows = so.pinRowsFromEdge || 37, pitch = so.pinPitch || 32;
    var op = openerItemFix(s.openers || {}), di = setoutDoor_(op, m), pull = doorHasPull_(op, m, di);
    var d = m.doors[di], H = m.doorH, lay = setoutLayout(s, m, pw), kd = 1 / lay.den, dw = d * kd, dh = H * kd, out = '';
    if (firstDoor_(m) < 0) { var dy = y0 + 2; setoutNotes(s, m).forEach(function (t) { out += wrap(t, x0, dy, pw, 1.9); dy += wrapLines(t, pw, 1.9).length * 1.9 * 1.3 + 1.4; }); return out; }   // drawers only
    var hingeLeft = m.hinge[di] === 'L';          // seen from the inside the hinge side is mirrored
    var hx = hingeLeft ? x0 + dw - cupE * kd : x0 + cupE * kd;
    out += rect(x0, y0, dw, dh, 0.3, '#efe4d2');
    var ys = hingeYs(s, m);
    ys.forEach(function (y) { out += circle(hx, y0 + y * kd, cup / 2 * kd, '#fff', 0.25) + line(hx - 2, y0 + y * kd, hx + 2, y0 + y * kd, 0.12) + line(hx, y0 + y * kd - 2, hx, y0 + y * kd + 2, 0.12); });
    out += vChain([y0].concat(ys.map(function (y) { return y0 + y * kd; })).concat([y0 + dh]), [ys[0]].concat(ys.slice(1).map(function (y, i) { return y - ys[i]; })).concat([H - ys[ys.length - 1]]), hingeLeft ? x0 + dw + 5 : x0 - 5, hingeLeft ? x0 + dw : x0);
    out += hingeLeft ? hChain([hx, x0 + dw], [cupE], y0 - 4, y0) : hChain([x0, hx], [cupE], y0 - 4, y0);
    if (pull) {
      var len = op.type === 'handle' ? (op.length || 160) : 0, ft = pullTop_(op, H), central = op.type === 'handle' && !(Number(op.fromTop) > 0), edgeX = hingeLeft ? x0 : x0 + dw;
      if (op.type === 'handle') out += rect(op.mount === 'edge' ? (hingeLeft ? x0 : x0 + dw - 1) : (hingeLeft ? x0 + (op.fromEdge || 30) * kd - 0.6 : x0 + dw - (op.fromEdge || 30) * kd - 0.6), y0 + ft * kd, op.mount === 'edge' ? 1 : 1.2, len * kd, 0.2, '#333');
      else out += circle(hingeLeft ? x0 + (op.fromEdge || 50) * kd : x0 + dw - (op.fromEdge || 50) * kd, y0 + ft * kd, 1, '#333', 0.2);
      if (!central) out += vChain([y0, y0 + ft * kd].concat(len ? [y0 + (ft + len) * kd] : []), [ft].concat(len ? [len] : []), hingeLeft ? x0 - 5 : x0 + dw + 5, edgeX);
    }
    if (m.arch) {
      var ar = archOf_(m, d, H), acx = x0 + dw / 2, acy = y0 + (ar.top + ar.r) * kd;
      out += '<path d="' + archPath_(ar, x0, y0, H, kd) + '" fill="none" stroke="#111" stroke-width="0.25"' + DASH + '/>' + line(acx - 1.5, acy, acx + 1.5, acy, 0.15) + line(acx, acy - 1.5, acx, acy + 1.5, 0.15) + text(acx + 2, acy - 1, 'R' + ar.r, 1.8);
      out += vChain([y0, y0 + ar.top * kd, y0 + dh], [ar.top, ar.h], hingeLeft ? x0 - (op.type === 'knob' || op.type === 'handle' ? 10 : 5) : x0 + dw + (op.type === 'knob' || op.type === 'handle' ? 10 : 5), hingeLeft ? x0 : x0 + dw);
      out += hChain([x0, x0 + ar.side * kd, x0 + dw - ar.side * kd, x0 + dw], [ar.side, ar.w, ar.side], y0 + dh + 4, y0 + dh);
    }
    out += text(x0 + dw / 2, y0 + dh + (m.arch ? 8 : 4), (m.tier ? 'upper door ' : 'door ') + (di + 1) + ', inside face' + (m.arch ? '; arch dashed' : ''), 1.7, { anchor: 'middle', fill: '#555' });
    var notes = setoutNotes(s, m);
    var nx = x0 + dw + 14, nw = pw - dw - 14, ny = y0 + 2;
    if (!lay.beside) { nx = x0; nw = pw; ny = y0 + dh + 8; }
    notes.forEach(function (t) { out += wrap(t, nx, ny, nw, 1.7); ny += wrapLines(t, nw, 1.7).length * 1.7 * 1.3 + 1.2; });
    return out;
  }
  function setoutNotes(s, m) {
    var so = s.setout || {}, fromEnd = so.hingeFromEnd || 100, cup = so.cupDia || 35, cupE = so.cupFromEdge || 22, rows = so.pinRowsFromEdge || 37, pitch = so.pinPitch || 32, op = openerItemFix(s.openers || {});
    var notes = [
      'Hinges: Ø' + cup + ' cups, centre ' + cupE + ' from the hinge edge, ' + fromEnd + ' from top and bottom; ' + (m.tier ? m.hingesPerDoor + ' per upper door, ' + m.hingesLow + ' per lower door' : m.hingesPerDoor + ' per door') + '.',
      'Hinge plates: on the side / divider at the same heights, ' + rows + ' in from the front.'
    ];
    if (firstDoor_(m) < 0) { notes = []; op = { type: 'none' }; }
    if (m.drw) notes.push('Drawers in ' + compWords(m.drw.cols.map(function (c, i) { return c ? i + 1 : 0; }).filter(Boolean)) + ': see the drawers sheet.');
    if (m.arch) notes.push('Door face: ' + m.Tf + ' mm ' + m.boardFace.code + ', the size of the door, arch cut out ' + m.arch.side + ' in from each side and ' + m.arch.top + ' below the top, a half circle, open at the bottom; glued on the outside of the door.');
    if (op.type === 'handle') notes.push((op.mount === 'edge' ? 'Lip handle on the door edge' : 'Bar handle') + ' away from the hinge, ' + (Number(op.fromTop) > 0 ? op.fromTop + ' from the door top, ' : 'in the middle of the door\'s height, ') + (op.length || 160) + ' long' + (op.mount === 'edge' ? '' : ', ' + (op.fromEdge || 30) + ' from the edge') + '.');
    if (op.type === 'knob') notes.push('Knob ' + (op.fromEdge || 50) + ' from the edge away from the hinge, ' + (op.fromTop || 110) + ' from the top' + (m.tier ? ' of the upper doors; on the lower doors ' + (tierOp(op, m).fromTop || 110) + ' from their top' : '') + '.');
    if (m.tier) notes.push('Lower doors: ' + m.tier.h + ' high from the carcass bottom, the upper doors ' + m.tier.upH + ' above a ' + s.doorGap + ' gap; a fixed shelf behind the gap, underside ' + m.tier.shelfBot + ' above the carcass bottom' + (m.tier.shelves ? '; ' + m.tier.shelves + ' shelf' + (m.tier.shelves > 1 ? 'ves' : '') + ' on pins under it' : '') + '.');
    var sp = slatPushOf_(op, m.slatDoors, m.handleDoors);
    if (sp.length) notes.push('Slatted door' + (sp.length > 1 ? 's ' : ' ') + sp.join(', ') + ' (from the left): push to open at the top, on the edge away from the hinge; no ' + op.type + '.');
    if (op.type === 'pushToOpen') notes.push('Push to open: one per ' + (m.drw ? 'door (not the drawers)' : 'door') + ' at the top, on the edge away from the hinge.');
    var shelfN = (s.shelves || []).reduce(function (a, b) { return a + b; }, 0), fixed = s.shelvesFixed === true || s.shelvesFixed === 'yes';
    if (shelfN && fixed && !m.ins) {
      var hs = (s.shelves || []).slice(0, m.bays.length).map(function (c) { return c > 0 ? fixedUndersides(m, c).map(n2).join(' / ') : ''; }), one = hs.filter(function (h, i) { return h && hs.indexOf(h) === i; });
      notes.push('Fixed shelves, underside above the ' + (m.tier ? 'shelf over the lower doors' : 'bottom panel') + ': ' + (one.length === 1 ? one[0] + (hs.length > 1 && hs.indexOf('') === -1 ? ' in every compartment' : '') : hs.map(function (h, i) { return h ? 'compartment ' + (i + 1) + ': ' + h : ''; }).filter(Boolean).join('; ')) + '. No pin holes.');
    }
    if (shelfN && !fixed) notes.push(pinHoleCount(s)
      ? 'Shelf pins: Ø5 holes in the sides / dividers (both faces of a divider, each face at its own compartment\'s shelf heights), 2 rows: ' + rows + ' from the front edge and ' + rows + ' from the back panel; ' + pinWords(s, pitch) + '; hole centre ' + PIN_BELOW + ' below the shelf underside (see the side section).'
      : 'Shelf pins: Ø5 holes in the sides / dividers (both faces of a divider), 2 rows: ' + rows + ' from the front edge and ' + rows + ' from the back panel, ' + pitch + ' apart, from 100 above the bottom to 100 below the top (see the side section).');
    if (m.holeD) notes.push('Back: Ø' + m.holeD + ' hole in ' + (m.holeIn.length === m.nc ? 'each compartment' : compWords(m.holeIn)) + ', ' + holeWords(m.holeV, m.holeH, m.H - 2 * m.T, m.holeD) + '.');
    if (m.n > m.nc) notes.push('Pairs of doors meet in the middle of their compartment (no divider behind them); each hinged on its own side / divider.');
    if (m.wrapTop) notes.push('Top: ' + m.T + ' board wrapped in ' + m.wrapTop.material + ' (' + m.wrapTop.code + ') over the front, ends and back edges, turned ' + (m.wrapTop.under === '' || m.wrapTop.under == null ? 30 : m.wrapTop.under) + ' under; no edging on the top.');
    if (m.ins) {
      var I = m.ins;
      if (I.hang) notes.push('Hanging space ' + I.hang + ' clear under the top, then a fixed shelf; rail ' + I.railFromTop + ' below the top, centred front to back, on 2 end brackets.');
      if (I.drw) notes.push('Inside drawers (row ' + I.drw + ' clear, a fixed shelf under it): boxes ' + I.boxH + ' high on Blum undermount ' + I.runner + ' runners; on each carcass side the runner is screwed to ' + (/^(8|11|18)/.test(String(m.Ti || m.T)) ? 'an ' : 'a ') + (m.Ti || m.T) + ' packer so the drawer clears the hinges. ' + boxWords_(I.gap, I.bt).replace('the opening', 'the opening (between the packers)'));
      if (I.cuts.length) notes.push('Lower part: ' + (I.cuts.length + 1) + ' compartments, the divider centred behind the door gap, from ' + (I.hang ? 'the fixed shelf' : 'the top') + ' to ' + (m.tier ? 'the shelf over the lower doors' : 'the bottom') + '.');
    }
    if (m.noBase) notes.push('No base: the unit stands on another unit (or the floor).');
    return notes;
  }
  function baseTopView(s, m, ox, oy) {
    var k = m.k, L = m.frameL * k, Wd = m.frameW * k, tb = (s.base.tube || 0) * k, out = '';
    if (m.plinth) {
      var T2 = m.T * k, ib = (s.base.insetBack || 0) * k;
      out += rect(ox - s.base.insetX * k, oy - ib, m.W * k, m.D * k, 0.2, 'none', DASH);
      out += text(ox - s.base.insetX * k + 1, oy - ib + m.D * k + 3, 'dashed: carcass outline above' + (m.crossN ? ' · ' + m.crossN + ' cross member' + (m.crossN > 1 ? 's' : '') + (m.crossN === m.nc - 1 ? ' under the dividers' : '') : ''), 1.8, { fill: '#666' });   // one line: a second ran into the view title (16 Dec 2026)
      out += rect(ox, oy, L, Wd, 0.3, '#c9ab7f') + rect(ox + T2, oy + T2, L - 2 * T2, Wd - 2 * T2, 0.25, '#fff');
      out += rect(ox, oy, L, T2, 0.2, '#b8956a') + rect(ox, oy + Wd - T2, L, T2, 0.2, '#b8956a');
      for (var cm = 0; cm < m.crossN; cm++) {                       // cross members: under the dividers, else evenly
        var cxm = m.crossN === m.nc - 1 ? m.cuts[cm] - s.base.insetX : m.frameL * (cm + 1) / (m.crossN + 1);
        out += rect(ox + (cxm - m.T / 2) * k, oy + T2, T2, Wd - 2 * T2, 0.2, '#b8956a');
      }
      out += hChain([ox, ox + L], [m.frameL], oy - 9, oy) + hChain([ox, ox + T2, ox + L - T2, ox + L], [m.T, m.frameL - 2 * m.T, m.T], oy - 4, oy);
      out += vChain([oy, oy + T2, oy + Wd - T2, oy + Wd], [m.T, m.frameW - 2 * m.T, m.T], ox + L + 5, ox + L);
      return out;
    }
    out += rect(ox - s.base.insetX * k, oy - s.base.insetY * k, m.W * k, m.D * k, 0.2, 'none', DASH);
    out += text(ox - s.base.insetX * k + 1, oy + m.D * k - s.base.insetY * k + 3, 'dashed: carcass outline above', 1.8, { fill: '#666' });
    out += rect(ox, oy, L, tb, 0.3, '#333') + rect(ox, oy + Wd - tb, L, tb, 0.3, '#333');
    var cross = 2 + (s.base.middleRails || 0);
    for (var i = 0; i < cross; i++) { var cx = ox + (L - tb) * i / (cross - 1); out += rect(cx, oy + tb, tb, Wd - 2 * tb, 0.3, '#333'); }
    var xs = [ox, ox + tb], vals = [s.base.tube];
    var gap = (m.frameL - cross * s.base.tube) / (cross - 1);
    for (var j = 1; j < cross; j++) { xs.push(xs[xs.length - 1] + gap * k); vals.push(Math.round(gap)); xs.push(xs[xs.length - 1] + tb); vals.push(s.base.tube); }
    out += hChain([ox, ox + L], [m.frameL], oy - 9, oy);
    out += hChain(xs, vals, oy - 4, oy);
    out += vChain([oy, oy + tb, oy + Wd - tb, oy + Wd], [s.base.tube, m.frameW - 2 * s.base.tube, s.base.tube], ox + L + 5, ox + L);
    return out;
  }
  // simple isometric line drawing with material tags
  // 3D for the client (Shane, 28 Nov: "isn't showing details correctly"): each door its own panel with
  // the gaps between them, the top as its own slab when it runs over the doors, the handles / knobs,
  // and the base (plinth set back in shadow, or steel legs). Fitted to the box (bx, by, bw, bh).
  function iso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.34;   // sn: a lower eye than true isometric, so a set-back plinth shows
    var us = m.units || [{ s: s, m: m, dx: 0, dy: 0 }];
    var W = 0, D = 0, Ht = 0; us.forEach(function (u) { W = Math.max(W, u.dx + u.m.W); D = Math.max(D, u.m.D); Ht = Math.max(Ht, (u.dy || 0) + u.m.H + u.m.baseH); });
    var sc = Math.min(bw / ((W + D) * c), bh / ((W + D) * sn + Ht));
    var cx = bx + (bw - (W + D) * c * sc) / 2 + D * c * sc, cy = by + (bh - ((W + D) * sn + Ht) * sc) / 2 + Ht * sc;
    function P0(x, y, z) { return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    // left to right, then bottom up: a unit nearer the eye (to the right, or on top) is drawn over the one before; back edges in line
    return us.slice().sort(function (a, b) { return a.dx - b.dx || (a.dy || 0) - (b.dy || 0); })
      .map(function (u) { return isoUnit_(u.s, u.m, function (x, y, z) { return P0(x + u.dx, y + (u.dy || 0), z); }, sc); }).join('');
  }
  function isoUnit_(s, m, P, sc) {
    var W = m.W, D = m.D, H = m.H, b = m.baseH, out = '';
    function poly(pts, fill, sw, stroke) { return '<polygon points="' + pts.map(function (p) { return n2(p[0]) + ',' + n2(p[1]); }).join(' ') + '" fill="' + fill + '" stroke="' + (stroke || '#111') + '" stroke-width="' + (sw || 0.3) + '" stroke-linejoin="round"/>'; }
    function front(x0, x1, y0, y1, z, fill, sw) { return poly([P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)], fill, sw); }
    function side(x, y0, y1, z0, z1, fill, sw) { return poly([P(x, y0, z1), P(x, y0, z0), P(x, y1, z0), P(x, y1, z1)], fill, sw); }
    function top(x0, x1, y, z0, z1, fill, sw) { return poly([P(x0, y, z0), P(x1, y, z0), P(x1, y, z1), P(x0, y, z1)], fill, sw); }
    // base
    if (m.noBase) { /* stands on another unit */ }
    else if (m.plinth) {
      var px0 = s.base.insetX, px1 = W - s.base.insetX, pz0 = s.base.insetBack || 0, pz1 = D - (s.base.insetFront || 0);
      out += front(px0, px1, 0, b, pz1, '#6e5537', 0.2) + side(px1, 0, b, pz0, pz1, '#5c472e', 0.2);       // set back, in shadow
    } else {
      var t = s.base.tube;
      [[s.base.insetX, D - s.base.insetY], [W - s.base.insetX - t, D - s.base.insetY], [W - s.base.insetX - t, s.base.insetY + t]].forEach(function (q) {
        out += front(q[0], q[0] + t, 0, b, q[1], '#222', 0.2) + side(q[0] + t, 0, b, q[1] - t, q[1], '#111', 0.2);
      });
    }
    // carcass: sides and top; the doors in front of it (carcass depth Dc, doors Td in front)
    var y0 = b, y1 = b + H, Dc = m.Dc, Td = m.Td, T = m.T;
    var dTop = m.topOver ? y1 - T - m.dGap : y1, dBot = y0 + (m.topOver ? H - T - m.dGap - m.doorH : H - m.doorH);
    out += side(W, y0, y1, 0, Dc, '#d8c4a2');                                                                     // right side of the carcass
    if (m.topOver) out += top(0, W, y1, 0, D, '#eadfc8') + front(0, W, y1 - T, y1, D, '#dcc7a4') + side(W, y1 - T, y1, Dc, D, '#cdb690');   // top over the doors
    else out += top(0, W, y1, 0, Dc, m.wrapTop ? '#c9a27a' : '#eadfc8');
    var op0 = openerItemFix(s.openers || {}), x = 0;
    var isoRow = function (dBot, dTop, op) { x = 0; m.doors.forEach(function (d, i) {
      if (isDrw_(m, i)) {
        var C = m.drw.cols[m.doorComp[i]], zf = Dc + Td, P2 = m.drw.pull, hl2 = m.drw.handleL, xm = x + d / 2;
        if (!m.topOver) out += top(x, x + d, dTop, Dc, zf, '#e6d6b8', 0.2);
        C.faces.forEach(function (f) { var yt = y1 - f.y; out += front(x, x + d, yt - f.h, yt, zf, '#e8d8bb', 0.3); if (i === m.doors.length - 1) out += side(x + d, yt - f.h, yt, Dc, zf, '#cbb48d', 0.2);
          if (P2 === 'edge') out += front(xm - hl2 / 2, xm + hl2 / 2, yt - 16, yt, zf + 15, '#2b2b2b', 0.12); else if (P2 === 'bar') out += front(xm - hl2 / 2, xm + hl2 / 2, yt - m.drw.fromTop - 6, yt - m.drw.fromTop + 6, zf + 0.5, '#2b2b2b', 0.12);
          else if (P2 === 'knob') { var kq = P(xm, yt - m.drw.fromTop, zf); out += '<ellipse cx="' + n2(kq[0]) + '" cy="' + n2(kq[1]) + '" rx="' + n2(Math.max(0.5, 16 * sc)) + '" ry="' + n2(Math.max(0.5, 16 * sc)) + '" fill="#2b2b2b"/>'; } });
        x += d + s.doorGap; return;
      }
      var slat = m.slatDoors.indexOf(i + 1) !== -1;
      if (!m.topOver) out += top(x, x + d, dTop, Dc, D, '#e6d6b8', 0.2);                                         // door top edge
      out += front(x, x + d, dBot, dTop, D, slat ? '#dcc6a3' : '#e8d8bb', 0.3);
      if (m.arch) {
        var av = archOf_(m, d, dTop - dBot), ap = [P(x + av.side, dBot, D)]; for (var aq = 0; aq <= 24; aq++) { var th = Math.PI * (1 - aq / 24); ap.push(P(x + d / 2 + av.r * Math.cos(th), dTop - av.top - av.r + av.r * Math.sin(th), D)); }
        ap.push(P(x + d - av.side, dBot, D)); out += poly(ap, '#cfb98f', 0.25);
      }
      if (i === m.doors.length - 1) out += side(x + d, dBot, dTop, Dc, D, '#cbb48d', 0.2);                    // last door's edge
      if (slat && m.slatInfo) for (var q = 0; q < m.slatInfo.count; q++) {
        var sx = x + m.slatInfo.margin + q * (m.slatInfo.width + m.slatInfo.gap);
        out += front(sx, sx + m.slatInfo.width, dBot, dTop, D, '#d2b88f', 0.12);
      }
      var hingeL = m.hinge[i] === 'L', far = hingeL ? x + d : x;                                               // opener on the edge away from the hinge
      if (op.type === 'handle' && m.handleDoors.indexOf(i + 1) !== -1) {
        var hy = dTop - pullTop_(op, dTop - dBot), hl = op.length || 160;
        if (op.mount === 'edge') out += front(hingeL ? far - 14 : far, hingeL ? far : far + 14, hy - hl, hy, D + 0.5, '#2b2b2b', 0.12);
        else { var hx = hingeL ? far - (op.fromEdge || 30) - 12 : far + (op.fromEdge || 30); out += front(hx, hx + 12, hy - hl, hy, D + 0.5, '#2b2b2b', 0.12); }
      } else if (op.type === 'knob' && (!slat || op.slatted)) {
        var kp = P(hingeL ? far - (op.fromEdge || 50) : far + (op.fromEdge || 50), dTop - pullTop_(op, dTop - dBot), D);
        out += '<ellipse cx="' + n2(kp[0]) + '" cy="' + n2(kp[1]) + '" rx="' + n2(Math.max(0.5, 16 * sc)) + '" ry="' + n2(Math.max(0.5, 16 * sc)) + '" fill="#2b2b2b"/>';
      }
      x += d + s.doorGap;
    }); };
    if (m.tier) isoRow(y0, y0 + m.tier.h, tierOp(op0, m));                                                    // the lower doors first (the upper ones overlap nothing)
    isoRow(dBot, dTop, op0);
    var dbc = ((s.doorBoard && s.doorBoard.material) ? s.doorBoard : s.board).code, tD = P(m.doors[0] * 0.5, (dBot + dTop) / 2, D), tTop = P(W * 0.55, y1, D * 0.5);
    var tB = m.noBase ? null : m.plinth ? P(s.base.insetX + 80, b * 0.5, D - (s.base.insetFront || 0)) : P(s.base.insetX + 10, b * 0.5, D - s.base.insetY);
    if (m.arch) { var tF = P(W - 0.09 * m.doors[m.n - 1], dTop - 0.09 * m.doors[m.n - 1], D); out += tag(tF[0], tF[1], m.boardFace.code); }
    out += tag(tD[0], tD[1], dbc) + tag(tTop[0], tTop[1], m.wrapTop ? m.wrapTop.code : s.board.code) + (tB ? tag(tB[0] - 4, tB[1] + 4, m.plinth ? s.board.code : s.base.code) : '');
    return out;
  }

  // ---------------------------------------------------------------- the sheet -------------
  var PAGE_W = 420, PAGE_H = 297, M = 10, TB_X = 328, BAND_Y = 232;
  function frame(s, sheetNo, sheetCount, stamp, stampColor, sheetText) {
    var out = rect(M, M, PAGE_W - 2 * M, PAGE_H - 2 * M, 0.6) + line(TB_X, M, TB_X, PAGE_H - M, 0.5);
    var x = TB_X + 4, w = PAGE_W - M - TB_X - 8, y = M + 4;
    if (LOGO) out += '<image href="' + LOGO + '" x="' + x + '" y="' + y + '" width="' + w + '" height="' + n2(w * 420 / 2400) + '" preserveAspectRatio="xMidYMid meet"/>';
    else out += text(x + w / 2, y + 9, 'BRANSCOMBE', 7.4, { anchor: 'middle', spacing: '2.1' });
    out += text(x + w / 2, y + 16, 'Natalie Branscombe (Pty) Ltd', 2.3, { anchor: 'middle', fill: '#555' });
    y += 19;
    out += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="9" fill="' + stampColor + '"/>' + text(x + w / 2, y + 6.1, stamp, 3.4, { anchor: 'middle', weight: 'bold', fill: '#fff' });
    y += 13;
    var rows = [['JOB NO', s.job], ['PRODUCT', s.product], ['CLIENT', s.client], ['PROJECT', s.project], ['QUANTITY', s.quantity],
      ['DRAWN', s.drawnBy], ['CHECKED', s.checkedBy], ['DATE', (s.revisions[s.revisions.length - 1] || {}).date || ''], ['SCALE', SCALE + ' at A3'],
      ['SHEET', sheetText || (sheetNo + ' of ' + sheetCount)], ['REVISION', (s.revisions[s.revisions.length - 1] || {}).rev || '']];
    rows.forEach(function (r) {
      if (r[0] === 'JOB NO' && !String(r[1] || '').trim()) { out += text(x, y + 3.2, r[0], 2, { fill: '#666' }) + text(x + 20, y + 3.2, 'Given when saved', 2.3, { fill: '#999' }) + line(x, y + 5, x + w, y + 5, 0.12); y += 5.6; return; }
      out += text(x, y + 3.2, r[0], 2, { fill: '#666' }) + text(x + 20, y + 3.2, r[1], 2.6, { weight: r[0] === 'JOB NO' || r[0] === 'PRODUCT' ? 'bold' : 'normal' });
      out += line(x, y + 5, x + w, y + 5, 0.12);
      y += 5.6;
    });
    // What is different on an order from the customer range: THIS ORDER on every workshop sheet (the client sheet has it
    // under Notes), because the workshop works from these sheets only.
    var own = sheetNo > 1 ? (s.notes || []).filter(function (t) { return /^THIS ORDER: /.test(t); }).map(function (t) { return t.slice(12); }).join('; ') : '';
    if (own) {
      var ol = wrapLines(own, w - 5, 2.8), oh = 6.5 + ol.length * 3.8;
      out += rect(x, y + 1, w, oh, 0.5, '#fbe9d0') + text(x + 2.5, y + 5, 'DIFFERENT ON THIS ORDER', 2.2, { weight: 'bold' });
      ol.forEach(function (t, i) { out += text(x + 2.5, y + 9 + i * 3.8, t, 2.8, { weight: 'bold' }); });
      y += oh + 2;
    }
    y += 3;
    out += text(x, y, 'REVISIONS', 2.4, { weight: 'bold' }); y += 1.6;
    out += line(x, y, x + w, y, 0.2);
    s.revisions.forEach(function (r) {
      y += 4;
      out += text(x, y, r.rev, 2.2, { weight: 'bold' }) + text(x + 5, y, r.date, 2.2) + text(x + 23, y, r.note.length > 34 ? r.note.slice(0, 33) + '…' : r.note, 2.1);
    });
    var jb = PAGE_H - M - 4 - 16, job = String(s.job || '').trim();        // job number, large, at the foot of the title block
    out += rect(x, jb, w, 16, 0.4, '#fff') + text(x + 2.5, jb + 4.2, 'JOB NO', 2.1, { fill: '#666' }) +
      text(x + w / 2, jb + 12.6, job || 'Given when saved', job ? 8 : 3.6, { anchor: 'middle', weight: job ? 'bold' : 'normal', fill: job ? '#111' : '#999', spacing: job ? '0.6' : null }) +
      text(x + w - 2.5, jb + 4.2, sheetText ? sheetText.toUpperCase() : 'SHEET ' + sheetNo + ' / ' + sheetCount, 2.1, { anchor: 'end', fill: '#666' });
    return { svg: out, y: y + 5, x: x, w: w };
  }
  function table(x, y, cols, rows, opts) {
    opts = opts || {};
    var rh = opts.rowH || 3.9, out = '', cx = x;
    cols.forEach(function (c) { out += text(cx + (c.align === 'end' ? c.w - 1 : 0.5), y, c.title, 2, { weight: 'bold', fill: '#444', anchor: c.align === 'end' ? 'end' : null }); cx += c.w; });
    var total = cols.reduce(function (a, c) { return a + c.w; }, 0);
    out += line(x, y + 1.3, x + total, y + 1.3, 0.25);
    var fs = opts.size || 2.3, step = fs * 1.15, yy = y + 1.3 - 1;
    rows.forEach(function (r, i) {
      var cells = cols.map(function (c, j) { return opts.wrap && c.align !== 'end' ? cellLines(r[j], c.w - 1, fs) : [r[j]]; });
      var n = Math.max.apply(null, cells.map(function (l) { return l.length; })), h = rh + (n - 1) * step, cx2 = x;
      yy += rh;
      if (opts.zebra && i % 2) out += '<rect x="' + x + '" y="' + n2(yy - rh + 1.2) + '" width="' + total + '" height="' + n2(h) + '" fill="#f3f0ea"/>';
      cols.forEach(function (c, j) { cells[j].forEach(function (l, k) { out += text(cx2 + (c.align === 'end' ? c.w - 1 : 0.5), yy + k * step, l, fs, { anchor: c.align === 'end' ? 'end' : null, weight: j === 0 && opts.boldFirst ? 'bold' : null }); }); cx2 += c.w; });
      yy += h - rh;
    });
    return out;
  }
  // a cell's text split into lines that fit its column (same glyph estimate as wrap(); a word longer than
  // the column is cut, never left to run into the next column)
  function cellLines(t, width, size) {
    t = t == null ? '' : String(t);
    var max = Math.max(3, Math.floor(width / (size * 0.52))), lines = [''];
    if (t.length <= max) return [t];
    t.split(' ').forEach(function (wd) {
      while (wd.length > max) { if (lines[lines.length - 1]) lines.push(''); lines[lines.length - 1] = wd.slice(0, max); lines.push(''); wd = wd.slice(max); }
      var cur = lines[lines.length - 1], nx = (cur + ' ' + wd).trim();
      if (nx.length > max && cur) lines.push(wd); else lines[lines.length - 1] = nx;
    });
    return lines.filter(function (l, i) { return l !== '' || i === 0; });
  }

  function sheetClient(s, m, tpl) {
    var f = frame(s, 1, m.sheetCount || 2, 'FOR CLIENT APPROVAL', '#2f5d6b');
    var out = f.svg;
    // approval box
    var x = f.x, w = f.w, y = f.y + 2;
    out += rect(x, y, w, 46, 0.35, '#f6f8f8');
    out += text(x + 2, y + 5, 'CLIENT APPROVAL', 2.8, { weight: 'bold' });
    ['I approve the design, dimensions, materials,', 'finishes and quantity shown on this drawing.', 'Changes after approval may affect price and', 'delivery date.'].forEach(function (l, i) { out += text(x + 2, y + 10 + i * 3.2, l, 2.1); });
    ['Name', 'Signature', 'Date'].forEach(function (l, i) { var yy = y + 26 + i * 6.5; out += text(x + 2, yy, l, 2.1, { fill: '#666' }) + line(x + 17, yy + 0.5, x + w - 2, yy + 0.5, 0.2); });
    // views
    out += tpl.clientViews(s, m);
    // bottom band: materials, hardware, notes
    out += line(M, BAND_Y, TB_X, BAND_Y, 0.5);
    var mats = m.materials.map(function (x) { return [x.code, x.material + planedTo(m, x), x.colour || (x.hidden ? '' : (x.stoneIn ? '' : openColour(s, x.material))), x.finish || (x.hidden ? '' : (x.stoneIn ? '' : openFinish(s, x.material)))]; });
    out += text(14, BAND_Y + 5.5, 'MATERIALS & FINISHES', 2.6, { weight: 'bold' });
    out += table(14, BAND_Y + 10, [{ title: 'REF', w: 8 }, { title: 'MATERIAL', w: 34 }, { title: 'COLOUR', w: 27 }, { title: 'FINISH', w: 26 }], mats, { boldFirst: true, size: 2.1, rowH: 3.5, wrap: true });
    out += line(110, BAND_Y, 110, PAGE_H - M, 0.3);
    out += text(114, BAND_Y + 5.5, 'HARDWARE', 2.6, { weight: 'bold' });
    out += table(114, BAND_Y + 10, [{ title: 'REF', w: 9 }, { title: 'QTY', w: 8, align: 'end' }, { title: 'ITEM', w: 72 }], m.hardware.map(function (h) { return [h.code, h.qty, h.name]; }), { boldFirst: true, wrap: true });
    out += line(206, BAND_Y, 206, PAGE_H - M, 0.3);
    out += text(210, BAND_Y + 5.5, 'INFORMATION FROM CLIENT', 2.6, { weight: 'bold' });
    out += wrap(s.informationFromClient || '-', 210, BAND_Y + 10, 112, 2.3);
    out += text(210, BAND_Y + 25, 'NOTES', 2.6, { weight: 'bold' });
    (s.notes || []).forEach(function (n, i) { out += wrap((i + 1) + '. ' + n, 210, BAND_Y + 29.5 + i * 7, 112, 2.2); });
    if (m.fam && m.fam.own) out += text(210, PAGE_H - M - 7.5, 'The client supplies the fabric (about ' + m.totals.filter(function (x) { return x.code === m.fam.fabricRef; }).reduce(function (a, x) { return a + x.amount; }, 0).toFixed(1) + ' m²): not included in our price.', 2.4, { weight: 'bold' });
    else if (m.hasTop === false) out += text(210, PAGE_H - M - 7.5, 'Base only: the top is not included in our price.', 2.4, { weight: 'bold' });
    else if (m.materials.some(function (x) { return x.stoneIn; })) out += text(210, PAGE_H - M - 7.5, 'Our price includes the stone top.', 2.4, { weight: 'bold' });
    else if (m.materials.some(function (x) { return isStone(x.material); })) out += text(210, PAGE_H - M - 7.5, 'Stone is not included in our price. It is charged separately, once chosen.', 2.4, { weight: 'bold' });
    out += text(210, PAGE_H - M - 3, 'Solid wood and veneer move with the seasons and vary in colour; samples are indicative only. Indoor and covered outdoor use.', 1.8, { fill: '#666' });
    return svgDoc(out);
  }

  // A range product (R1, R2...) has no colours of its own: they are chosen with each order (Shane, 28 Dec 2026).
  function openWord(s) { return /^R\d+$/.test(String(s.job || '').trim()) ? 'per order' : 'to confirm'; }
  function openColour(s, mat) { return openWord(s) === 'per order' && !/\bfoam\b/i.test(mat || '') ? 'per order' : ''; }
  function openFinish(s, mat) { return /\b(foam|fabric|leather)\b/i.test(mat || '') ? '' : openWord(s); }

  function sheetWorkshop(s, m, tpl, sheetNo, sheetCount, stamp) {
    var f = frame(s, sheetNo || 2, sheetCount || m.sheetCount || 2, stamp || 'WORKSHOP · FOR PRODUCTION', '#7a4b1f');
    var out = f.svg, x = f.x, w = f.w, y = f.y + 2;
    out += text(x, y + 2, 'HARDWARE', 2.6, { weight: 'bold' });
    out += table(x, y + 7, [{ title: 'REF', w: 8 }, { title: 'QTY', w: 7, align: 'end' }, { title: 'ITEM', w: w - 15 }], m.hardware.map(function (h) { return [h.code, h.qty, h.name]; }), { size: 2.1, rowH: 3.6, boldFirst: true });
    var hy = y + 9 + 3.6 * (m.hardware.length + 1) + 4;
    out += text(x, hy, 'MATERIAL TOTALS (for costing)', 2.4, { weight: 'bold' });
    out += table(x, hy + 5, [{ title: 'REF', w: 8 }, { title: 'MATERIAL', w: w - 26 }, { title: 'AMOUNT', w: 18, align: 'end' }],
      m.totals.map(function (t) { return [t.code, t.material, t.amount.toFixed(2) + ' ' + t.unit]; }), { size: 2.1, rowH: 3.6, boldFirst: true });
    var fy = hy + 7 + 3.6 * (m.totals.length + 1) + 4;
    out += text(x, fy, 'FINISHING', 2.4, { weight: 'bold' });
    out += table(x, fy + 5, [{ title: 'REF', w: 8 }, { title: 'COLOUR', w: (w - 8) / 2 }, { title: 'FINISH', w: (w - 8) / 2 }],
      m.materials.map(function (x2) { return [x2.code, x2.colour || (x2.hidden ? '' : (x2.stoneIn ? '' : openColour(s, x2.material))), x2.finish || (x2.hidden ? '' : (x2.stoneIn ? '' : openFinish(s, x2.material)))]; }), { size: 2.1, rowH: 3.6, boldFirst: true, wrap: true });
    out += tpl.workshopViews(s, m);
    // cutting list
    out += line(M, BAND_Y - 22, TB_X, BAND_Y - 22, 0.5);
    out += text(14, BAND_Y - 16.5, 'CUTTING LIST', 2.8, { weight: 'bold' });
    out += text(48, BAND_Y - 16.5, 'per unit · ' + s.quantity + ' unit(s) · L = along the grain', 2.1, { fill: '#666' });
    var rows = cutRows(m), fit = CUT_FIT, rh = Math.min(3.75, CUT_AVAIL / (rows.length + 1));
    if (rows.length > fit) { rows = rows.slice(0, fit - 1).concat([['', '… ' + (rows.length - fit + 1) + ' more lines on sheet 3', '', '', '', '', '', '']]); rh = CUT_AVAIL / (fit + 1); }
    out += table(14, BAND_Y - 11, [{ title: 'REF', w: 9 }, { title: 'PART', w: 30 }, { title: 'QTY', w: 9, align: 'end' }, { title: 'L', w: 13, align: 'end' }, { title: 'W', w: 13, align: 'end' }, { title: 'T', w: 9, align: 'end' }, { title: '', w: 4 }, { title: 'MATERIAL', w: 52 }, { title: 'EDGING / NOTE', w: 50 }],
      rows.map(function (r) { return [r[0], r[1], r[2], r[3], r[4], r[5], '', r[6], r[7]]; }), { zebra: true, rowH: rh, size: rh < 3.2 ? 1.9 : 2.2, boldFirst: true });
    return svgDoc(out);
  }
  // cutting list lines; long lists shrink to fit (down to 2.6 mm rows), the rest go on a third sheet
  var CUT_AVAIL = PAGE_H - M - (BAND_Y - 11) - 2.5, CUT_FIT = Math.floor(CUT_AVAIL / 2.6) - 1;
  function cutRows(m) {
    return m.parts.map(function (p) { return [p.code, p.name, p.qty, p.length, p.width, p.thickness, p.material, p.layers > 1 && p.edge ? p.note + '; ' + p.edge : p.edge || p.note || '']; })
      .concat((m.steel || []).map(function (b) { return [b.code, b.name, b.qty, b.length, String(b.w || 25), String(b.t || 25), b.material, b.note || 'weld, grind'];})).concat(m.bought || []);
  }
  // A sheet to send to the laser cutters: the ring on its own, every size and radius they need.
  function sheetLaser(s, m, no, count) {
    var den = pickScale(function (k) { return m.H * k <= 215 && m.W * k <= 150; }), k = 1 / den, was = SCALE; SCALE = '1:' + den;
    var f = frame(s, no, count, 'FOR LASER CUTTING', '#444c52'), out = f.svg, g = m.ring; SCALE = was;
    function r1(v) { return Math.round(v * 10) / 10; }
    var ox = 60, oy = 34, a = g.inset, b = g.inset + g.w, gm = m.geom, O = [ox - a * k, oy - a * k], W = g.W * k, H = g.L * k;
    function pt(x, y) { return [O[0] + x * k, O[1] + y * k]; }
    out += '<path d="' + pathOf(place(g.outer, k, O[0], O[1]), true) + ' ' + pathOf(place(g.inner, k, O[0], O[1]).reverse(), true) + '" fill="#d5dadd" fill-rule="evenodd" stroke="#111" stroke-width="0.3"/>';
    function sideTop(d) { var r = m.Rs + d; return gm.ny + Math.sqrt(Math.max(0, r * r - d * d)); }
    var c = pt(gm.cx, gm.cy), sh = pt(m.W, gm.ny), yo = pt(0, sideTop(a))[1], yi = pt(0, sideTop(b))[1], bot = oy + H;
    out += hChain([ox, ox + W], [n2(g.W)], oy - 12, oy) + hChain([ox, ox + g.w * k, ox + W - g.w * k, ox + W], [g.w, n2(g.W - 2 * g.w), g.w], bot + 8, bot);
    out += vChain([oy, bot], [n2(g.L)], ox - 22, ox) + vChain([oy, yo, bot], [r1(sideTop(a) - a), r1(m.H - a - sideTop(a))], ox - 11, ox);
    out += vChain([oy, oy + g.w * k, yi, bot - g.w * k, bot], [g.w, r1(sideTop(b) - b), r1(m.H - b - sideTop(b)), g.w], ox + W + 11, ox + W);
    out += line(c[0] - 3, c[1], c[0] + 3, c[1], 0.15) + line(c[0], c[1] - 3, c[0], c[1] + 3, 0.15) + line(sh[0] - 2, sh[1], sh[0] + 2, sh[1], 0.15) + line(sh[0], sh[1] - 2, sh[0], sh[1] + 2, 0.15);
    [[a, -0.66, 0.42], [b, -0.44, 0.42]].forEach(function (q) { var r = (m.Rc - q[0]) * k, w = Math.PI * q[1]; out += line(c[0], c[1], c[0] + r * Math.cos(w), c[1] + r * Math.sin(w), 0.18) + text(c[0] + r * q[2] * Math.cos(w) + (q[1] < -0.5 ? -2 : 2), c[1] + r * q[2] * Math.sin(w), 'R' + n2(m.Rc - q[0]), 2.4, { anchor: q[1] < -0.5 ? 'end' : 'start' }); });
    [[a, 0.82, 'outside'], [b, 0.68, 'inside']].forEach(function (q, i) { var r = (m.Rs + q[0]) * k, w = Math.PI * q[1]; out += line(sh[0], sh[1], sh[0] + r * Math.cos(w), sh[1] + r * Math.sin(w), 0.18) + text(ox + W + 20, sh[1] - 3 + i * 3.6, 'R' + n2(m.Rs + q[0]) + ' ' + q[2], 2.4); });
    out += viewTitle(24, Math.min(276, bot + 24), 1, 'LASER-CUT RING', '1:' + den);
    var tx = Math.max(ox + W + 52, 214), ty = 40, notes = [
      ['Cut from', g.t + ' mm mild steel'], ['Quantity', String(s.quantity) + (Number(s.quantity) > 1 ? ' (one per mirror)' : '')], ['Outside size', n2(g.W) + ' x ' + n2(g.L)], ['Ring width', g.w + ' all round'],
      ['Crown', 'R' + n2(m.Rc - a) + ' outside, R' + n2(m.Rc - b) + ' inside'], ['Crown centre', 'on the middle line, ' + n2(gm.cy - a) + ' below the top'],
      ['Shoulders', 'R' + n2(m.Rs + a) + ' outside, R' + n2(m.Rs + b) + ' inside'], ['Shoulder centres', n2(a) + ' outside each side, ' + (gm.ny >= a ? r1(gm.ny - a) + ' below' : r1(a - gm.ny) + ' above') + ' the top'],
      ['Cut length', n2(perimOf(g.outer) / 1000) + ' m outside + ' + n2(perimOf(g.inner) / 1000) + ' m inside'] ];
    notes.forEach(function (n, i) { out += text(tx, ty + i * 6, n[0], 2.2, { fill: '#666' }) + text(tx + 27, ty + i * 6, n[1], 2.4); });
    out += wrap('The ring is ' + a + ' mm smaller all round than the finished mirror (' + m.W + ' x ' + m.H + '), because the ' + s.rim.thickness + ' mm flat bar is welded around its edge. The shoulder arcs touch the crown arc. All sizes in millimetres.', tx, ty + notes.length * 6 + 5, TB_X - tx - 6, 2.2);
    return svgDoc(out);
  }
  // The drawers of a cabinet, as on the original AOC1912 (A102): faces with the handles, the boxes behind them, a section, one box from above, all sizes.
  function sheetDrawers(s, m, no, count) {
    var D = m.drw, den = pickScale(function (k) { return m.W * k <= 165 && (m.H + m.baseH) * k <= 62; }), k = 1 / den, was = SCALE; SCALE = 'as shown';
    var f = frame(s, no, count, 'WORKSHOP · DRAWERS', '#7a4b1f'), out = f.svg, cols = D.cols.filter(Boolean), c0 = cols[0]; SCALE = was;
    var ox = 36, W = m.W * k, H = m.H * k, T = m.T * k, TI = m.Ti * k, y1 = 36, y2 = y1 + H + 46, g = Number(s.doorGap) || 0;
    // 1: the front
    out += rect(ox, y1, W, H, 0.35, '#efe4d2'); if (m.topOver) out += rect(ox, y1, W, T, 0.3, '#d9c4a0');
    var x = ox, xs = [ox], vals = [], dT = (m.H - m.doorH) * k;
    m.doors.forEach(function (d, i) {
      var c = isDrw_(m, i) && D.cols[m.doorComp[i]];
      if (c) out += drwFaces_(m, c, x, y1, k, true); else out += rect(x, y1 + dT, d * k, m.doorH * k, 0.25, '#f7f1e6') + text(x + d * k / 2, y1 + H / 2, 'door', 2, { anchor: 'middle', fill: '#777' });
      if (c === c0 && (D.pull === 'edge' || D.pull === 'bar')) { var a = (d - D.handleL) / 2; out += hChain([x, x + a * k, x + (a + D.handleL) * k, x + d * k], [n2(a), D.handleL, n2(a)], y1 + H + 5, y1 + H); }
      x += d * k; xs.push(x); vals.push(d); if (i < m.doors.length - 1) { x += g * k; xs.push(x); vals.push(g); }
    });
    out += hChain(xs, vals, y1 - 4, y1) + hChain([ox, ox + W], [m.W], y1 - 10, y1);
    out += m.topOver ? vChain([y1, y1 + T, y1 + dT, y1 + H], [m.T, m.dGap, m.doorH], ox + W + 5, ox + W) : vChain([y1, y1 + H], [m.H], ox + W + 5, ox + W);
    out += viewTitle(24, y1 + H + 14, 1, 'DRAWER FACES, FRONT', '1:' + den);
    // 2: the boxes
    out += rect(ox, y2, W, H, 0.35, '#f7f1e6') + rect(ox, y2, W, T, 0.3, '#d9c4a0') + rect(ox, y2 + T, T, H - T, 0.3, '#d9c4a0') + rect(ox + W - T, y2 + T, T, H - T, 0.3, '#d9c4a0') + rect(ox + T, y2 + H - T, W - 2 * T, T, 0.3, '#d9c4a0');
    var bx = ox + T, bxs = [ox, bx], bv = [m.T];
    m.bays.forEach(function (b, i) {
      var c = D.cols[i], e = i < m.bays.length - 1 ? TI : T;
      if (c) { out += drwInside_(m, c, bx, y2, k, false);
        c.faces.forEach(function (q) { out += text(bx + 3 + D.side * k, y2 + (q.boxY + q.boxH) * k - 1.2, n2(c.boxW) + ' x ' + q.boxH, 1.7); });
        bxs.push(bx + D.side * k, bx + (b - D.side) * k); bv.push('', c.boxW, ''); } else { bv.push(b); }
      bx += b * k; bxs.push(bx); if (i < m.bays.length - 1) { out += rect(bx, y2 + T, TI, H - 2 * T, 0.3, '#d9c4a0'); }
      bx += e; bxs.push(bx); bv.push(i < m.bays.length - 1 ? m.Ti : m.T);
    });
    out += hChain(bxs, bv, y2 - 4, y2) + viewTitle(24, y2 + H + 12, 2, 'DRAWER BOXES, FRONT (faces off)', '1:' + den);
    // 3: section through the first compartment with drawers
    var ds = pickScale(function (q) { return m.D * q <= 58 && m.H * q <= 96; }), q = 1 / ds, sx = 318 - 15 - m.D * q, sy = 36, Ts = m.T * q, Hs = m.H * q, Ds = m.D * q, Bs = m.B * q, Dcs = m.Dc * q, xf = sx + Dcs, bxL = D.boxL * q, bt = D.bt * q;
    out += rect(sx, sy, Dcs, Hs, 0.35, '#f7f1e6') + rect(sx, sy, m.topOver ? Ds : Dcs, Ts, 0.3, '#d9c4a0') + rect(sx, sy + Hs - Ts, Dcs, Ts, 0.3, '#d9c4a0') + rect(sx, sy + Ts - m.R * q, Bs, Hs - 2 * Ts + 2 * m.R * q, 0.3, '#c9b48e');
    c0.shelves.forEach(function (y) { out += rect(sx + Bs, sy + y * q, m.Din * q, m.Ti * q, 0.3, '#d9c4a0'); });
    var lp = [], lv = [], rp = [sy], rv = [], end = 0;
    c0.faces.forEach(function (F) {
      var by = sy + F.boxY * q, bh = F.boxH * q, fy = sy + F.y * q;
      out += rect(xf - bxL, by, bxL, bh, 0.25, '#efe4d2') + rect(xf - bxL, by, bt, bh - (BLUM_UNDER + m.B) * q, 0.25, '#e0cda8') + rect(xf - bt, by, bt, bh - (BLUM_UNDER + m.B) * q, 0.25, '#e0cda8') + rect(xf - bxL, by + bh - (BLUM_UNDER + m.B) * q, bxL, m.B * q, 0.25, '#c9b48e');
      out += rect(xf, fy, m.Td * q, F.h * q, 0.3, '#e8d9c0');
      if (D.pull === 'edge') out += line(xf, fy, xf + m.Td * q + 2, fy, 0.5) + line(xf + m.Td * q + 2, fy, xf + m.Td * q + 2, fy + 2.4, 0.5);
      else if (D.pull === 'bar' || D.pull === 'knob') out += rect(xf + m.Td * q, fy + D.fromTop * q - 0.6, 2.4, 1.2, 0.2, '#333');
      lp.push(sy + F.openTop * q, by, by + bh, sy + (F.openTop + F.open) * q); lv.push(n2(F.boxY - F.openTop), F.boxH, D.raise);
      if (F.openTop + F.open < m.H - m.T - 0.01 && D.shelf) lv.push(m.Ti);
      if (F.y > end) { rp.push(fy); rv.push(n2(F.y - end)); } rp.push(fy + F.h * q); rv.push(F.h); end = F.y + F.h;
    });
    lp = lp.filter(function (a, i) { return i === 0 || Math.abs(a - lp[i - 1]) > 0.001; });
    out += vChain(lp, lv, sx - 5, sx) + vChain(rp, rv, sx + Ds + 6, sx + Ds);
    var gx = [sx, sx + Bs, xf - bxL, xf], gv = [m.B, n2(m.Din - D.boxL), D.boxL]; gx.push(xf + m.Td * q); gv.push(m.Td); if (m.Tf) { gx.push(sx + Ds); gv.push(m.Tf); }
    out += hChain(gx, gv, sy - 4, sy) + hChain([sx, sx + Ds], [m.D], sy - 10, sy) + viewTitle(sx - 12, sy + Hs + 9, 3, 'SECTION, DRAWERS', '1:' + ds);
    // 4: one box from above
    var py = Math.max(sy + Hs + 30, 152), dp = pickScale(function (r) { return c0.boxW * r <= 64 && D.boxL * r <= 40; }), r = 1 / dp, bw = c0.boxW * r, bl = D.boxL * r, br = D.bt * r, px = 318 - 12 - bw;
    out += rect(px, py, bw, bl, 0.35, '#f7f1e6') + rect(px, py, br, bl, 0.25, '#e0cda8') + rect(px + bw - br, py, br, bl, 0.25, '#e0cda8') + rect(px + br, py, bw - 2 * br, br, 0.25, '#e0cda8') + rect(px + br, py + bl - br, bw - 2 * br, br, 0.25, '#e0cda8');
    out += hChain([px, px + br, px + bw - br, px + bw], [D.bt, n2(c0.boxW - 2 * D.bt), D.bt], py - 4, py) + hChain([px, px + bw], [c0.boxW], py - 10, py) + vChain([py, py + bl], [D.boxL], px + bw + 5, px + bw) + text(px + bw / 2, py + bl - br - 1, 'front', 1.8, { anchor: 'middle', fill: '#666' });
    out += viewTitle(px - 12, py + bl + 9, 4, 'DRAWER BOX, FROM ABOVE', '1:' + dp);
    // every drawer
    var ty = Math.max(y2 + H + 28, py + bl + 24), rows = [];
    cols.forEach(function (c) { c.faces.forEach(function (F, i) { rows.push([String(c.c + 1), String(i + 1), F.h + ' x ' + c.fw, F.open + ' x ' + n2(c.bay), n2(c.boxW) + ' x ' + F.boxH + ' x ' + D.boxL, n2(c.boxW - 2 * D.bt), String(D.runner)]); }); });
    var room = Math.floor((PAGE_H - M - ty - 8) / 3.5);
    out += text(14, ty, 'EVERY DRAWER', 2.8, { weight: 'bold' }) + text(48, ty, 'per unit', 2.1, { fill: '#666' });
    var hd = [{ title: 'COMP.', w: 12 }, { title: 'FROM TOP', w: 17 }, { title: 'FACE H x W', w: 26 }, { title: 'OPENING H x W', w: 26 }, { title: 'BOX W x H x L', w: 30 }, { title: 'INSIDE W', w: 16 }, { title: 'RUNNER', w: 14 }];
    out += table(14, ty + 5, hd, rows.slice(0, room), { zebra: true, rowH: 3.5, size: 2.1 });
    if (rows.length > room) out += table(14 + 146, ty + 5, hd, rows.slice(room, 2 * room), { zebra: true, rowH: 3.5, size: 2.1 });
    var notes = [boxWords_(D.side, D.bt).replace('Drawer boxes: ' + D.bt + ' mm', 'Drawer boxes: ' + D.bt + ' mm ' + ((m.boardBox || {}).code || '')), 'Each box sits ' + D.raise + ' above the shelf / bottom, its front in line with the carcass edge.',
      'Runners: ' + D.runnerName + ', ' + D.total + (D.total === 1 ? ' set' : ' sets') + '.',
      { edge: D.handleName + ', ' + D.handleL + ' wide, over the top edge of every face, in the middle of its width.', bar: D.handleName + ', ' + D.handleL + ' long, centre ' + D.fromTop + ' below the top of every face, in the middle of its width.', knob: D.handleName + ', ' + D.fromTop + ' below the top of every face, in the middle of its width.', pushToOpen: D.handleName + ' on every drawer; no handles.', none: 'No handles on the drawers.' }[D.pull],
      D.shelf && m.drw.cols.some(function (c) { return c && c.shelves.length; }) ? 'A fixed ' + m.Ti + ' shelf behind each gap between two faces.' : ''].filter(Boolean);
    if (m.Tf) notes.push('Drawer faces are in line with the door boards, ' + m.Tf + ' behind the front of the ' + (m.arch ? 'arched door faces' : 'slats') + '.');
    if (rows.length <= room) { var ny = ty; notes.forEach(function (t) { out += wrap(t, 160, ny, TB_X - 166, 2.1); ny += wrapLines(t, TB_X - 166, 2.1).length * 2.1 * 1.3 + 1.6; }); }
    return svgDoc(out);
  }
  function sheetCutMore(s, m) {
    var f = frame(s, 3, m.sheetCount || 3, 'WORKSHOP · CUTTING LIST (cont.)', '#7a4b1f'), out = f.svg, rows = cutRows(m).slice(CUT_FIT - 1);
    out += text(14, 20, 'CUTTING LIST (continued)', 2.8, { weight: 'bold' });
    out += table(14, 27, [{ title: 'REF', w: 9 }, { title: 'PART', w: 30 }, { title: 'QTY', w: 9, align: 'end' }, { title: 'L', w: 13, align: 'end' }, { title: 'W', w: 13, align: 'end' }, { title: 'T', w: 9, align: 'end' }, { title: '', w: 4 }, { title: 'MATERIAL', w: 52 }, { title: 'EDGING / NOTE', w: 160 }],
      rows.map(function (r) { return [r[0], r[1], r[2], r[3], r[4], r[5], '', r[6], r[7]]; }), { zebra: true, rowH: 3.75, size: 2.2, boldFirst: true });
    return svgDoc(out);
  }

  function wrapLines(t, width, size) {      // crude word wrap (average glyph width ~0.5em)
    var words = String(t).split(' '), lines = [''], max = width / (size * 0.5);
    words.forEach(function (wd) { var cur = lines[lines.length - 1]; if ((cur + ' ' + wd).trim().length > max) lines.push(wd); else lines[lines.length - 1] = (cur + ' ' + wd).trim(); });
    return lines;
  }
  function wrap(t, x, y, width, size) {
    var lines = wrapLines(t, width, size);
    return lines.map(function (l, i) { return text(x, y + i * size * 1.3, l, size); }).join('');
  }
  function svgDoc(body) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297"><rect width="420" height="297" fill="#fff"/>' + body + '</svg>';
  }

  var LOGO = '';   // data URI of the Branscombe logo (assets/branscombe-logo.png), set by the caller
  var SCALE = '1:10';
  // A second cabinet standing on this one (Lambro). spec.upper = { width (0 / blank = none), depth (blank = the same),
  // carcassHeight, align left | right | centre, columns, doorsPer, compWidths, doorWidths, hingeSides, shelves, inside,
  // openers {fromTop, fromEdge} }; boards, doors, back, finishes, knobs and setting out are the lower unit's. Its back is in
  // line with the lower unit's back; it has no base and a plain board top.
  function upperSpec(s) {
    var u = s.upper || {}, w = Number(u.width) || 0;
    if (!(w > 0)) return null;
    var out = {}; for (var k in s) if (s.hasOwnProperty(k) && k !== 'upper') out[k] = s[k];
    ['columns', 'doorsPer', 'compWidths', 'doorWidths', 'hingeSides', 'shelves', 'shelfAt', 'inside', 'drawers'].forEach(function (k2) { out[k2] = u[k2] == null ? (k2 === 'columns' ? 1 : k2 === 'shelves' ? [] : null) : u[k2]; });
    out.width = w; out.depth = Number(u.depth) || s.depth; out.carcassHeight = Number(u.carcassHeight) || 0;
    out.base = { type: 'none', height: 0, insetX: 0 }; out.topWrap = {}; out.topOverDoors = 'no'; out.slats = { doors: [] }; out.backHoles = { diameter: 0 };
    out.openers = {}; var op = s.openers || {}; for (var k3 in op) out.openers[k3] = op[k3];
    if (u.openers) for (var k4 in u.openers) if (u.openers[k4] !== '' && u.openers[k4] != null) out.openers[k4] = u.openers[k4];
    out.product = (s.product || 'Cabinet') + ' - upper unit';
    if (!(out.carcassHeight > 100)) throw new Error('Unit on top: give it a carcass height');
    if (w > s.width) throw new Error('Unit on top: it is ' + w + ' wide, wider than the unit under it (' + s.width + ')');
    return out;
  }
  // A second cabinet standing beside this one, on the floor (Lambro, Shane 12 Dec 2026: the boards are 2800 long, so the
  // tall unit and the part under it are one unit and the two compartments on the left another). spec.beside = { width
  // (0 / blank = none), side right | left, depth (blank = the same), carcassHeight, columns, doorsPer, compWidths, doorWidths,
  // hingeSides, shelves, shelfAt, inside, tier (lower doors), openers {fromTop, fromEdge}, topWrap (blank = a plain top) };
  // boards, doors, back, base, knobs and setting out are this unit's. Fronts and backs in line.
  function besideSpec(s) {
    var u = s.beside || {}, w = Number(u.width) || 0;
    if (!(w > 0)) return null;
    var out = {}; for (var k in s) if (s.hasOwnProperty(k) && k !== 'upper' && k !== 'beside') out[k] = s[k];
    ['columns', 'doorsPer', 'compWidths', 'doorWidths', 'hingeSides', 'shelves', 'shelfAt', 'inside', 'tier', 'drawers'].forEach(function (k2) { out[k2] = u[k2] == null ? (k2 === 'columns' ? 1 : k2 === 'shelves' ? [] : null) : u[k2]; });
    out.width = w; out.depth = Number(u.depth) || s.depth; out.carcassHeight = Number(u.carcassHeight) || 0;
    out.topWrap = u.topWrap && u.topWrap.material ? u.topWrap : {}; out.topOverDoors = 'no'; out.slats = { doors: [] }; out.backHoles = { diameter: 0 };
    out.openers = {}; var op = s.openers || {}; for (var k3 in op) out.openers[k3] = op[k3];
    if (u.openers) for (var k4 in u.openers) if (u.openers[k4] !== '' && u.openers[k4] != null) out.openers[k4] = u.openers[k4];
    if (out.tier && (out.tier.fromTop === '' || out.tier.fromTop == null)) { var t2 = {}; for (var k5 in out.tier) t2[k5] = out.tier[k5]; t2.fromTop = op.fromTop; out.tier = t2; }   // lower doors: knobs as on this unit's doors
    out.product = (s.product || 'Cabinet') + ' - ' + (u.side === 'left' ? 'left' : 'right') + ' unit';
    if (!(out.carcassHeight > 100)) throw new Error('Unit beside: give it a carcass height');
    return out;
  }
  function buildCarcassJob(s) {
    var main = buildCarcass(s), su = upperSpec(s), sb = besideSpec(s);
    if (!su && !sb) return main;
    if (main.boardFace) [su, sb].forEach(function (u) { if (!u) return; var f = {}; for (var kf in s.doorFace) f[kf] = s.doorFace[kf]; f.code = main.boardFace.code; u.doorFace = f; });   // the arched face: one ref on both units
    if (su && sb) throw new Error('A unit on top and a unit beside in one design are not drawn yet: use one of them (or make two designs)');
    var units;
    if (su) {
      var upper = buildCarcass(su), al = (s.upper || {}).align || 'right';
      units = [{ label: 'LOWER UNIT', tag: '', s: s, m: main, dx: 0, dy: 0 },
        { label: 'UPPER UNIT', tag: 'Upper unit: ', s: su, m: upper, dx: al === 'left' ? 0 : al === 'centre' ? (s.width - su.width) / 2 : s.width - su.width, dy: main.H + main.baseH }];
    } else {
      var bes = buildCarcass(sb), left = (s.beside || {}).side === 'left';
      units = [{ label: left ? 'RIGHT UNIT' : 'LEFT UNIT', tag: left ? 'Right unit: ' : 'Left unit: ', s: s, m: main, dx: left ? sb.width : 0, dy: 0 },
        { label: left ? 'LEFT UNIT' : 'RIGHT UNIT', tag: left ? 'Left unit: ' : 'Right unit: ', s: sb, m: bes, dx: left ? 0 : s.width, dy: 0, beside: true }];
    }
    var job = {}; for (var k in main) job[k] = main[k];
    job.parts = [];
    units.forEach(function (u) { u.m.parts.forEach(function (p) { var q = {}; for (var k2 in p) q[k2] = p[k2]; q.name = u.tag + p.name; job.parts.push(q); }); });
    var hw = [], byName = {};
    units.forEach(function (u) { u.m.hardware.forEach(function (h) { if (byName[h.name]) byName[h.name].qty += h.qty; else { byName[h.name] = { code: 'H' + (hw.length + 1), qty: h.qty, name: h.name }; hw.push(byName[h.name]); } }); });
    job.hardware = hw;
    var tot = {}, order = [];
    units.forEach(function (u) { u.m.totals.forEach(function (t) { var key = t.code + '|' + t.unit; if (!tot[key]) { tot[key] = { code: t.code, material: t.material, unit: t.unit, amount: 0 }; order.push(key); } tot[key].amount += t.amount; }); });
    job.totals = order.map(function (key) { return tot[key]; });
    job.materials = materialsOf(units.reduce(function (a, u) { return a.concat(u.m.materials); }, []));
    var ow = 0, oh = 0, od = 0; units.forEach(function (u) { ow = Math.max(ow, u.dx + u.m.W); oh = Math.max(oh, u.dy + u.m.H + u.m.baseH); od = Math.max(od, u.m.D); });
    job.overall = { width: ow, depth: od, height: oh };
    job.units = units;
    // the client sheet shows them at one scale
    var den = su ? pickScale(function (k3) { return (s.width + od) * k3 + 40 <= 205 && oh * k3 <= 108 && su.width * k3 <= 82; })
      : pickScale(function (k3) { var tall = units.reduce(function (a, u) { return u.m.H > a.m.H ? u : a; }); return (ow + od + tall.m.W) * k3 <= 238 && oh * k3 <= 108; });
    job.scale = '1:' + den; job.k = 1 / den;
    return job;
  }
  function withScale(m, k) { var o = {}; for (var key in m) o[key] = m[key]; o.k = k; return o; }
  // client sheet of a unit with another on top: both in one front and side view, each one's inside, one 3D
  // client sheet of two units side by side: one front view (the left unit's heights on its left), the taller unit's side,
  // the taller unit's inside beside the side view, the other's under the front view, one 3D
  function besideClientViews(s, m) {
    var k = m.k, us = m.units.slice().sort(function (a, b) { return a.dx - b.dx; }), oy = 24 + m.overall.height * k, out = '';
    var ox = 24 + (us[0].m.topOver ? 6 : 0);                                     // room for the left unit's door chain too
    us.forEach(function (u, i) { out += frontView(u.s, withScale(u.m, k), ox + u.dx * k, oy, true, { vLeft: i === 0 && us.length > 1 }); });
    out += hChain([ox, ox + m.overall.width * k], [m.overall.width], oy + 12, oy);                       // the whole width, under the plinths
    out += viewTitle(24, oy + 25, 1, 'FRONT VIEW', m.scale);
    var tall = us.reduce(function (a, u) { return u.m.H + u.m.baseH > a.m.H + a.m.baseH ? u : a; }), Dmax = m.overall.depth * k, sx = ox + m.overall.width * k + 30;
    us.filter(function (u) { return u !== tall; }).forEach(function (u) { out += sideView(u.s, withScale(u.m, k), sx, oy, false, { noTopDims: true, noVDims: true }); });
    out += sideView(tall.s, withScale(tall.m, k), sx, oy, false);
    out += viewTitle(sx, oy + 25, 2, 'SIDE VIEW', m.scale);
    var T2 = withScale(tall.m, k), ux = Math.min(sx + Dmax + 26, 318 - T2.W * k), uy = 24 + T2.H * k + 6;
    out += frontView(tall.s, T2, ux, uy, 'inside') + viewTitle(ux, uy + 12, 3, 'INSIDE, ' + tall.label, m.scale);
    var lx = ox, ly = oy + 46, num = 4;
    us.filter(function (u) { return u !== tall; }).forEach(function (u) {
      var L = withScale(u.m, k);
      if (ly + L.H * k + 12 <= 226) { out += frontView(u.s, L, lx + 6, ly + L.H * k, 'inside') + viewTitle(lx, ly + L.H * k + 12, num++, 'INSIDE, ' + u.label, m.scale); lx += L.W * k + 20; }
    });
    var ix = Math.max(lx, ox + 20), iy = Math.max(uy + 18, oy + 32);
    if (ix > ux - 40) { ix = ox + m.overall.width * k * 0.55; }
    out += iso(s, m, ix, iy, 318 - ix, 222 - iy - 12) + viewTitle(ix, 222, num, '3D VIEW', 'not to scale');
    return out;
  }
  function jobClientViews(s, m) {
    if (m.units[1].beside) return besideClientViews(s, m);
    var k = m.k, L = withScale(m.units[0].m, k), U = withScale(m.units[1].m, k), su = m.units[1].s, dx = m.units[1].dx;
    var ox = 24, oy = 24 + m.overall.height * k, lowTop = oy - (L.H + L.baseH) * k, W = L.W * k, Dmax = m.overall.depth * k;
    var out = frontView(s, L, ox, oy, true, { dimsBelow: true }) + frontView(su, U, ox + dx * k, lowTop, true);
    out += vChain([oy - m.overall.height * k, oy], [m.overall.height], ox + W + 17, ox + W);                    // the whole height
    out += viewTitle(24, oy + 25, 1, 'FRONT VIEW', m.scale);
    var sx = ox + W + 30;
    out += sideView(s, L, sx, oy, false, { noTopDims: true }) + sideView(su, U, sx, lowTop, false);
    out += vChain([oy - m.overall.height * k, oy], [m.overall.height], sx + Dmax + 11, sx + Dmax);
    out += viewTitle(sx, oy + 25, 2, 'SIDE VIEW', m.scale);
    // insides: the upper beside the side view, the lower under the front view
    var ux = sx + Dmax + 26, uy = 24 + U.H * k + 6;
    if (ux + U.W * k > 318) { ux = 318 - U.W * k; }
    out += frontView(su, U, ux, uy, 'inside') + viewTitle(ux, uy + 12, 3, 'INSIDE, UPPER UNIT', m.scale);
    var ly = oy + 40 + L.H * k;
    if (ly + 12 <= 226) out += frontView(s, L, ox, ly, 'inside') + viewTitle(24, ly + 12, 4, 'INSIDE, LOWER UNIT', m.scale);
    var ix = Math.max(ux - 4, ox + W + 30), iy = uy + 18;
    out += iso(s, m, ix, iy, 318 - ix, 222 - iy - 12) + viewTitle(ix, 222, 5, '3D VIEW', 'not to scale');
    return out;
  }
  var TEMPLATES = {
    carcass: {
      build: buildCarcassJob,
      clientViews: function (s, m) {
        if (m.units) return jobClientViews(s, m);
        var k = m.k, sx = 24 + m.W * k + 34, ix = 24 + m.W * k + 14, size = Math.min(80, 318 - ix);
        return frontView(s, m, 24, 104, true) + viewTitle(24, 118, 1, 'FRONT VIEW', m.scale) +
          sideView(s, m, sx, 104, false) + viewTitle(sx, 118, 2, 'SIDE VIEW', m.scale) +
          frontView(s, m, 24, 134 + (m.H + m.baseH) * k, 'inside') + viewTitle(24, 146 + (m.H + m.baseH) * k, 3, m.drw ? 'INSIDE (doors and drawer faces off)' : 'INSIDE (doors off)', m.scale) +
          iso(s, m, ix, 126, 318 - ix, 80) + viewTitle(ix, 212, 4, '3D VIEW', 'not to scale');
      },
      workshopViews: function (s, m) {
        var k = m.k, sx = 24 + m.W * k + 34, px = Math.min(sx, 232);
        return frontView(s, m, 24, 104, false) + viewTitle(24, 118, 1, 'CARCASS FRONT (doors off)', m.scale) +
          sideView(s, m, sx, 104, true) + viewTitle(sx, 118, 2, 'CARCASS SIDE SECTION', m.scale) +
          cabSetout(s, m, px + 6, SETOUT_Y0, 318 - px - 6) + viewTitle(px, 205, 4, 'HARDWARE SETTING OUT', '1:' + setoutDen(s, m, 318 - px - 6)) +
          (m.noBase ? '' : baseTopView(s, m, 24 + s.base.insetX * k, 146) + viewTitle(24, 204, 3, m.plinth ? 'PLINTH, PLAN' : 'STEEL BASE, PLAN', m.scale));
      }
    }
  };
  // ================================================================ template: pedestal ======
  // Chelsea-style pedestal (AOC1446 / AOC2055): stacked drawers between four round legs under
  // a stone top. Construction, from the detailed AOC1446 drawing:
  //  - no carcass top: the stone sits on the sides and is notched round the legs;
  //  - sides (solid) are routed into the legs and run leg centre to leg centre; the inner face
  //    of each side lines up with the inside of the legs;
  //  - the back (solid) sits between the sides, full height;
  //  - drawer faces (solid) are inset flush between the sides, with a gap all round;
  //  - base (veneer board) between the sides, between the back and the faces;
  //  - drawer rails are two veneer strips (front and back), centred on the gap between faces;
  //  - drawer boxes are the opening less the runner clearance each side, and sit 10 mm above
  //    the base / rail (undermount runners).
  var OAK = '#c9a77c', VENEER = '#dcc09a', STONE = '#dedcd6', LIGHT = '#f1e9dc', FACE = '#cfae84';
  function buildPedestal(s) {
    var W = s.width, D = s.depth, H = s.height, L = s.legs.diameter, S = s.stoneTop.thickness;
    var cb = s.carcassBoard, fb = s.frontBoard, pb = s.panelBoard, db = s.drawerBox, bb = s.drawerBottom || s.drawerBox;
    var T = cb.thickness, ft = fb.thickness, pT = pb.thickness, ch = s.carcass.height, n = s.drawers.length;
    var inner = W - 2 * L, cw = inner + 2 * T, sideLen = D - L, cx0 = (W - cw) / 2, cz0 = L / 2;
    var Din = sideLen - T - ft, legBelow = H - S - ch, g = s.drawerGap, tg = s.topGap == null ? g : s.topGap;
    var fronts = s.drawers.map(function (d) { return d.front; });
    var sum = fronts.reduce(function (a, b) { return a + b; }, 0) + tg + (n - 1) * g;
    if (sum !== ch) throw new Error('Drawer faces + gaps = ' + sum + ' mm, but the carcass is ' + ch + ' mm high');
    var fw = inner - 2 * g, railW = s.railWidth || 80;
    var y = tg, rails = [], frontTops = [];
    fronts.forEach(function (f, i) { frontTops.push(y); y += f; if (i < n - 1) { rails.push(Math.round(y + g / 2 - pT / 2)); y += g; } });
    var openings = [];
    for (var i = 0; i < n; i++) {
      var oTop = i === 0 ? 0 : rails[i - 1] + pT, oBot = i === n - 1 ? ch - pT : rails[i];
      openings.push({ top: oTop, height: oBot - oTop });
    }
    var bt = Number(db.thickness), clr = boxGap_(bt, s.runners.sideGap), boxW = inner - 2 * clr, boxIn = boxW - 2 * bt;
    var rnf = runnerFor_(s.runners.item, s.runners.length, s.runners.boxLength, Din), boxLen = rnf.boxL, raise = s.runners.boxRaise == null ? 10 : s.runners.boxRaise;   // boxes sit 10 mm above the rail / base
    var boxes = s.drawers.map(function (d, i) { return { height: d.boxHeight, top: openings[i].top + openings[i].height - raise - d.boxHeight }; });
    var slotFrom = S, slotLen = ch;
    var parts = [];
    function part(name, qty, l, w, t, mat, edge, edgeLen, extra) {
      var same = parts.filter(function (p) { return p.name === name && p.length === l && p.width === w && p.thickness === t; })[0];
      if (same) { same.qty += qty; return; }
      var p = { name: name, qty: qty, length: l, width: w, thickness: t, code: mat.code, material: mat.material, edge: edge || '', edgeLen: edgeLen || 0 };
      for (var k in extra || {}) p[k] = extra[k];
      parts.push(p);
    }
    part('Side', 2, ch, sideLen, T, cb, '', 0, { note: 'into the leg slots' });
    part('Back', 1, inner, ch, T, cb);
    fronts.forEach(function (f) { part('Drawer face', 1, fw, f, ft, fb, '', 0, { note: 'inset, ' + g + ' mm gap' }); });
    part('Base', 1, inner, Din, pT, pb);
    if (n > 1) part('Drawer rail', 2 * (n - 1), inner, railW, pT, pb, '', 0, { note: 'front and back' });
    boxes.forEach(function (b) {
      part('Drawer box side', 2, boxLen, b.height, bt, db, 'top', boxLen);
      part('Drawer box front/back', 2, boxIn, boxFrontH_(b.height, bb.thickness), bt, db, 'top', boxIn, { note: 'stands on the bottom' });
      part('Drawer bottom', 1, boxIn, boxLen, bb.thickness, bb, '', 0, { note: 'between the sides, ' + BLUM_UNDER + ' up from their underside' });
    });
    part('Leg', 4, H, L, L, s.legs, '', 0, { note: 'Ø' + L + ', slot ' + T + ' x ' + L / 2 + ' deep x ' + slotLen + ', from ' + slotFrom + ' below the top', unit: 'm' });
    var notchR = L / 2 + (s.stoneTop.notchClearance == null ? 1 : s.stoneTop.notchClearance);
    var stIn = s.stoneTop.inPrice === 'yes';     // the stone is part of our price (Shane, 2 Jan 2027: the Chelsea pedestal including and excluding stone)
    part('Stone top', 1, cw, sideLen, S, s.stoneTop, '', 0, { note: '4 corner notches R' + notchR + ' round the legs' });
    if (stIn) parts[parts.length - 1].stoneIn = 1;
    var hw = [{ code: 'H1', qty: n, name: runnerName_(s.runners.item, rnf.runner) + ' (pair)' }, { code: 'H2', qty: n, name: s.handles.item }];
    var totals = {}, edging = 0;
    parts.forEach(function (p) {
      var u = p.unit || 'm²';
      totals[p.code] = totals[p.code] || { code: p.code, material: p.material, unit: u, amount: 0 };
      totals[p.code].amount += u === 'm' ? p.qty * p.length / 1000 : p.qty * p.length * p.width / 1e6;
      edging += p.qty * p.edgeLen;
    });
    var list = Object.keys(totals).sort().map(function (k) { return totals[k]; });
    var edger = [db, pb, fb].filter(function (x) { return x.edging; })[0] || {};
    if (edging) list.push({ code: edger.edgingCode || 'E1', material: edger.edging || 'Edging', unit: 'm', amount: edging / 1000 });
    var seen = {}, mats = [];
    // parts sharing a ref are one material: the first one wins, gaps filled from the others
    [cb, fb, pb, db, bb, s.legs, s.stoneTop].forEach(function (x) {
      var have = seen[x.code];
      if (!have) { seen[x.code] = have = { code: x.code, material: x.material, colour: x.colour || '', finish: x.finish || '', thickness: x.thickness, edging: x.edging, edgingCode: x.edgingCode }; if (x.hidden) have.hidden = 1; mats.push(have); return; }
      ['colour', 'finish', 'edging', 'edgingCode'].forEach(function (k) { if (!have[k] && x[k]) have[k] = x[k]; });
    });
    if (stIn && seen[s.stoneTop.code]) seen[s.stoneTop.code].stoneIn = 1;
    mats.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    return { scale: '1:8', k: 1 / 8, materials: mats, W: W, D: D, H: H, L: L, S: S, cw: cw, sideLen: sideLen, ch: ch, T: T, pT: pT, legBelow: legBelow,
      g: g, tg: tg, fronts: fronts, frontTops: frontTops, fw: fw, ft: ft, inner: inner, Din: Din, cx0: cx0, cz0: cz0, rails: rails, railW: railW,
      openings: openings, clr: clr, bt: bt, boxW: boxW, boxIn: boxIn, boxLen: boxLen, boxes: boxes, notchR: notchR,
      parts: parts, hardware: hw, totals: list };
  }

  function circle(cx, cy, r, fill, sw, extra) { return '<circle cx="' + n2(cx) + '" cy="' + n2(cy) + '" r="' + n2(r) + '" fill="' + (fill || 'none') + '" stroke="#111" stroke-width="' + (sw || 0.3) + '"' + (extra || '') + '/>'; }

  // stone outline (plan) with a notch round each leg. (x, y) = stone back-left corner on paper
  function stonePath(m, x, y) {
    var k = m.k, w = m.cw * k, d = m.sideLen * k, r = m.notchR * k;
    var dx = (m.L / 2 - m.cx0) * k, dz = (m.L / 2 - m.cz0) * k;       // leg centre from the stone corner
    var a = Math.sqrt(r * r - dz * dz) + dx, b = Math.sqrt(r * r - dx * dx) + dz, R = n2(r);
    function arc(px, py) { return ' A' + R + ' ' + R + ' 0 0 0 ' + n2(px) + ',' + n2(py); }
    return '<path d="M' + n2(x + a) + ',' + n2(y) + ' L' + n2(x + w - a) + ',' + n2(y) + arc(x + w, y + b) +
      ' L' + n2(x + w) + ',' + n2(y + d - b) + arc(x + w - a, y + d) + ' L' + n2(x + a) + ',' + n2(y + d) + arc(x, y + d - b) +
      ' L' + n2(x) + ',' + n2(y + b) + arc(x + a, y) + ' Z" fill="' + STONE + '" stroke="#111" stroke-width="0.35"/>';
  }

  // front elevation. section = the carcass with the faces off. (ox, oy) = left leg face at the floor
  function pedFront(s, m, ox, oy, section) {
    var k = m.k, W = m.W * k, H = m.H * k, L = m.L * k, S = m.S * k, out = '', top = oy - H;
    var ctop = oy - (m.legBelow + m.ch) * k, cx = ox + m.cx0 * k, T = m.T * k, pT = m.pT * k, ix = cx + T, iw = m.inner * k;
    if (!section) {
      out += rect(ix, ctop, iw, m.ch * k, 0.2, '#5b4a36');                                  // shadow in the gaps
      m.fronts.forEach(function (f, i) {
        var fy = ctop + m.frontTops[i] * k;
        out += rect(ix + m.g * k, fy, m.fw * k, f * k, 0.3, FACE);
        out += circle(ox + W / 2, fy + s.handles.fromTop * k, 1.5, '#9c7a48', 0.25);
      });
      out += rect(cx, top, m.cw * k, S, 0.3, STONE);
      out += rect(cx, ctop, T, m.ch * k, 0.3, OAK) + rect(cx + m.cw * k - T, ctop, T, m.ch * k, 0.3, OAK);
      out += rect(ox, top, L, H, 0.3, OAK) + rect(ox + W - L, top, L, H, 0.3, OAK);
      out += hChain([ox, ox + W], [m.W], top - 9, top);
      out += hChain([ox, ox + L, ox + L + m.g * k, ox + W - L - m.g * k, ox + W - L, ox + W], [m.L, m.g, m.fw, m.g, m.L], top - 4, top);
      var ys = [top, top + S], vals = [m.S], p = top + S;
      ys.push(p += m.tg * k); vals.push(m.tg);
      m.fronts.forEach(function (f, i) { ys.push(p += f * k); vals.push(f); if (i < m.fronts.length - 1) { ys.push(p += m.g * k); vals.push(m.g); } });
      ys.push(oy); vals.push(m.legBelow);
      out += vChain(ys, vals, ox + W + 5, ox + W);
      out += vChain([top, oy], [m.H], ox + W + 13, ox + W);
      return out;
    }
    out += rect(ox, top, L, H, 0.2, LIGHT, DASH) + rect(ox + W - L, top, L, H, 0.2, LIGHT, DASH);
    out += rect(cx, top, m.cw * k, S, 0.2, 'none', DASH) + text(ox + W / 2, top + S - 0.6, 'stone', 1.6, { anchor: 'middle', fill: '#666' });
    out += rect(ix, ctop, iw, m.ch * k, 0.3, '#f7f1e6');                                    // the back, seen from the front
    out += rect(cx, ctop, T, m.ch * k, 0.3, OAK) + rect(cx + m.cw * k - T, ctop, T, m.ch * k, 0.3, OAK);
    out += rect(ix, ctop + (m.ch - m.pT) * k, iw, pT, 0.3, VENEER);
    m.rails.forEach(function (r) { out += rect(ix, ctop + r * k, iw, pT, 0.3, VENEER); });
    m.boxes.forEach(function (b, i) {
      var bx = ix + m.clr * k, by = ctop + b.top * k, bw = m.boxW * k, bh = b.height * k, t = m.bt * k;
      out += rect(bx, by, bw, bh, 0.3, VENEER) + rect(bx, by, t, bh, 0.25, '#c8aa80') + rect(bx + bw - t, by, t, bh, 0.25, '#c8aa80');
      out += text(bx + bw / 2, by + bh / 2 + 0.8, 'drawer ' + (i + 1) + ', box ' + b.height + ' high', 1.8, { anchor: 'middle' });
      if (i === m.boxes.length - 1) out += hChain([bx, bx + t, bx + bw - t, bx + bw], [m.bt, m.boxIn, m.bt], by + 3.5, by + 3.5);
    });
    out += hChain([ix, ix + m.clr * k, ix + iw - m.clr * k, ix + iw], [m.clr, m.boxW, m.clr], ctop - 4, ctop);
    out += hChain([cx, ix, ix + iw, cx + m.cw * k], [m.T, m.inner, m.T], ctop - 9, ctop);
    var ys2 = [ctop], v2 = [];
    m.openings.forEach(function (o, i) { ys2.push(ctop + (o.top + o.height) * k); v2.push(o.height); ys2.push(ys2[ys2.length - 1] + pT); v2.push(m.pT); });
    out += vChain(ys2, v2, ox - 5, ox);
    var ys3 = [ctop], v3 = [], last = 0;                                                    // where the boxes sit
    m.boxes.forEach(function (b) { ys3.push(ctop + b.top * k); v3.push(b.top - last); ys3.push(ctop + (b.top + b.height) * k); v3.push(b.height); last = b.top + b.height; });
    ys3.push(ctop + (m.ch - m.pT) * k); v3.push(m.ch - m.pT - last);
    out += vChain(ys3, v3, ox + W + 5, ox + W);
    out += vChain([ctop, ctop + m.ch * k, oy], [m.ch, m.legBelow], ox + W + 12, ox + W);
    return out;
  }

  // side elevation, back on the left. section = cut through the middle with the drawer boxes
  function pedSide(s, m, ox, oy, section) {
    var k = m.k, D = m.D * k, H = m.H * k, L = m.L * k, S = m.S * k, out = '', top = oy - H;
    var ctop = oy - (m.legBelow + m.ch) * k, cz = ox + m.cz0 * k, sl = m.sideLen * k, T = m.T * k, ch = m.ch * k, pT = m.pT * k;
    if (!section) {
      out += rect(cz, ctop, sl, ch, 0.3, OAK);
      out += rect(cz, top, sl, S, 0.3, STONE);
      out += rect(ox, top, L, H, 0.3, OAK) + rect(ox + D - L, top, L, H, 0.3, OAK);
      out += hChain([ox, ox + D], [m.D], top - 9, top);
      out += hChain([ox, ox + L, ox + D - L, ox + D], [m.L, m.D - 2 * m.L, m.L], top - 4, top);
      out += vChain([top, top + S, ctop + ch, oy], [m.S, m.ch, m.legBelow], ox + D + 5, ox + D);
      out += vChain([top, oy], [m.H], ox + D + 13, ox + D);
      return out;
    }
    var fz = cz + T + m.Din * k;                                                            // back of the faces
    out += rect(ox, top, L, H, 0.2, LIGHT, DASH) + rect(ox + D - L, top, L, H, 0.2, LIGHT, DASH);
    out += rect(cz, top, sl, S, 0.2, 'none', DASH);
    out += rect(cz, ctop, sl, ch, 0.35, '#f7f1e6');
    out += rect(cz, ctop, T, ch, 0.3, OAK);                                                 // back
    out += rect(cz + T, ctop + ch - pT, m.Din * k, pT, 0.3, VENEER);                        // base
    m.rails.forEach(function (r) { out += rect(cz + T, ctop + r * k, m.railW * k, pT, 0.3, VENEER) + rect(fz - m.railW * k, ctop + r * k, m.railW * k, pT, 0.3, VENEER); });
    m.fronts.forEach(function (f, i) { out += rect(fz, ctop + m.frontTops[i] * k, m.ft * k, f * k, 0.3, FACE); });
    m.boxes.forEach(function (b) { out += rect(fz - m.boxLen * k, ctop + b.top * k, m.boxLen * k, b.height * k, 0.3, 'none', DASH); });
    out += text(cz + T + 1, ctop + 3, 'back', 1.6, { fill: '#555' });
    out += hChain([fz - m.boxLen * k, fz], [m.boxLen], ctop - 9, ctop);
    out += hChain([cz, cz + T, fz, fz + m.ft * k], [m.T, m.Din, m.ft], ctop - 4, ctop);
    if (m.rails.length) out += hChain([cz + T, cz + T + m.railW * k, fz - m.railW * k, fz], [m.railW, m.Din - 2 * m.railW, m.railW], ctop + ch + 4, ctop + ch) + text(cz + T, ctop + ch + 7.5, 'drawer rails (front and back strips)', 1.6, { fill: '#555' });
    out += vChain([ctop, ctop + ch, oy], [m.ch, m.legBelow], ox + D + 5, ox + D);
    return out;
  }

  // plan views, back at the top. mode: 'top' (client), 'carcass' (section through a drawer), 'stone'
  function pedPlan(s, m, ox, oy, mode) {
    var k = m.k, W = m.W * k, D = m.D * k, r = m.L / 2 * k, out = '', cx = ox + m.cx0 * k, cz = oy + m.cz0 * k, T = m.T * k, sl = m.sideLen * k;
    var legs = [[r, r], [W - r, r], [r, D - r], [W - r, D - r]];
    if (mode === 'stone') {
      out += stonePath(m, ox, oy);
      out += text(ox + m.cw * k - 1, oy + 7, 'R' + m.notchR, 1.9, { anchor: 'end' });
      out += text(ox + m.cw * k / 2, oy + sl / 2 - 1, s.stoneTop.material, 2.1, { anchor: 'middle', fill: '#333' });
      out += text(ox + m.cw * k / 2, oy + sl / 2 + 2.5, '4 corner notches round the legs (leg + ' + (m.notchR - m.L / 2) + ' mm)', 1.8, { anchor: 'middle', fill: '#555' });
      out += text(ox + m.cw * k / 2, oy + sl / 2 + 5.2, 'template off the made carcass before cutting', 1.8, { anchor: 'middle', fill: '#555' });
      out += hChain([ox, ox + m.cw * k], [m.cw], oy - 4, oy);
      out += vChain([oy, oy + sl], [m.sideLen], ox + m.cw * k + 5, ox + m.cw * k);
      return out;
    }
    if (mode === 'top') {
      out += stonePath(m, cx, cz);
      legs.forEach(function (p) { out += circle(ox + p[0], oy + p[1], r, OAK, 0.3); });
      out += text(ox + W / 2, oy + D / 2, 'stone top', 2, { anchor: 'middle', fill: '#555' });
      out += text(ox + W / 2, oy + D / 2 + 3.5, 'legs Ø' + m.L + ' solid oak', 1.8, { anchor: 'middle', fill: '#666' });
      out += hChain([ox, ox + W], [m.W], oy - 9, oy);
      out += hChain([ox, cx, cx + m.cw * k, ox + W], [m.cx0, m.cw, m.cx0], oy - 4, oy);
      out += vChain([oy, cz, cz + sl, oy + D], [m.cz0, m.sideLen, m.cz0], ox + W + 5, ox + W);
      out += vChain([oy, oy + D], [m.D], ox + W + 13, ox + W);
      return out;
    }
    var ix = cx + T, iw = m.inner * k, fz = cz + T + m.Din * k;
    out += rect(ix, cz + T, iw, m.Din * k, 0.2, '#f7f1e6');
    out += rect(cx, cz, T, sl, 0.3, OAK) + rect(cx + m.cw * k - T, cz, T, sl, 0.3, OAK);
    out += rect(ix, cz, iw, T, 0.3, OAK);
    out += rect(ix + m.g * k, fz, m.fw * k, m.ft * k, 0.3, FACE);
    legs.forEach(function (p) { out += circle(ox + p[0], oy + p[1], r, LIGHT, 0.25); });
    var bx = ix + m.clr * k, bz = fz - m.boxLen * k, bw = m.boxW * k, bl = m.boxLen * k, t = m.bt * k;
    out += rect(bx, bz, t, bl, 0.25, VENEER) + rect(bx + bw - t, bz, t, bl, 0.25, VENEER);
    out += rect(bx + t, bz, bw - 2 * t, t, 0.25, VENEER) + rect(bx + t, bz + bl - t, bw - 2 * t, t, 0.25, VENEER);
    out += text(bx + bw / 2, bz + bl / 2, 'drawer box', 1.8, { anchor: 'middle', fill: '#555' });
    out += text(ox + W / 2, fz + m.ft * k + 3.2, 'drawer face, inset', 1.6, { anchor: 'middle', fill: '#555' });
    out += hChain([ox, ox + W], [m.W], oy - 9, oy);
    out += hChain([cx, ix, ix + iw, cx + m.cw * k], [m.T, m.inner, m.T], oy - 4, oy);
    out += hChain([ix, ix + m.g * k, ix + iw - m.g * k, ix + iw], [m.g, m.fw, m.g], oy + D + 6, oy + D);
    out += vChain([cz, cz + T, fz, fz + m.ft * k], [m.T, m.Din, m.ft], ox + W + 5, ox + W);
    out += vChain([cz, cz + sl], [m.sideLen], ox + W + 12, ox + W);
    out += vChain([bz, bz + t, bz + bl - t, bz + bl], [m.bt, m.boxLen - 2 * m.bt, m.bt], ox - 5, ox);
    return out;
  }

  // 3D view fitted into the box (x, y, w, h)
  function pedIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, W = m.W, D = m.D, H = m.H;
    var spanX = (W + D) * c, spanY = H + (W + D) * sn, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + (bw - spanX * sc) / 2 + D * c * sc, cy = by + (bh - spanY * sc) / 2 + H * sc;
    function P(x, y, z) { return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    function poly(pts, fill, sw) { return '<polygon points="' + pts.map(function (p) { return n2(p[0]) + ',' + n2(p[1]); }).join(' ') + '" fill="' + fill + '" stroke="#111" stroke-width="' + (sw || 0.3) + '" stroke-linejoin="round"/>'; }
    function box(x0, y0, z0, x1, y1, z1, fTop, fFront, fRight) {
      return poly([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], fTop) +
        poly([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], fFront) +
        poly([P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1)], fRight);
    }
    var r = m.L / 2, rx = r * Math.SQRT2 * c * sc, ry = r * Math.SQRT2 * sn * sc;
    function leg(xc, zc) {
      var b = P(xc, 0, zc), t = P(xc, H, zc);
      return '<ellipse cx="' + n2(b[0]) + '" cy="' + n2(b[1]) + '" rx="' + n2(rx) + '" ry="' + n2(ry) + '" fill="#b8956a" stroke="#111" stroke-width="0.25"/>' +
        '<rect x="' + n2(t[0] - rx) + '" y="' + n2(t[1]) + '" width="' + n2(2 * rx) + '" height="' + n2(b[1] - t[1]) + '" fill="#b8956a"/>' +
        line(t[0] - rx, t[1], b[0] - rx, b[1], 0.25) + line(t[0] + rx, t[1], b[0] + rx, b[1], 0.25) +
        '<ellipse cx="' + n2(t[0]) + '" cy="' + n2(t[1]) + '" rx="' + n2(rx) + '" ry="' + n2(ry) + '" fill="#d6b88f" stroke="#111" stroke-width="0.25"/>';
    }
    var out = '', y0 = m.legBelow, y1 = m.legBelow + m.ch, x0 = m.cx0, x1 = m.cx0 + m.cw, z0 = m.cz0, z1 = m.cz0 + m.sideLen;
    out += leg(r, r);
    out += box(x0, y0, z0, x1, y1, z1, '#cdb08a', '#5b4a36', '#c4a378');
    out += poly([P(x0, y0, z1), P(x0 + m.T, y0, z1), P(x0 + m.T, y1, z1), P(x0, y1, z1)], '#c4a378');      // side edges on the front
    out += poly([P(x1 - m.T, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x1 - m.T, y1, z1)], '#c4a378');
    m.fronts.forEach(function (f, i) {
      var ft = y1 - m.frontTops[i], fb = ft - f, a = x0 + m.T + m.g, b = x1 - m.T - m.g;
      out += poly([P(a, fb, z1), P(b, fb, z1), P(b, ft, z1), P(a, ft, z1)], '#d2b48b');
      var kn = P(W / 2, ft - s.handles.fromTop, z1);
      out += '<ellipse cx="' + n2(kn[0]) + '" cy="' + n2(kn[1]) + '" rx="0.9" ry="1.1" fill="#9c7a48" stroke="#111" stroke-width="0.2"/>';
    });
    out += box(x0, H - m.S, z0, x1, H, z1, '#e4e2dc', '#cfccc4', '#c6c3bb');
    out += leg(W - r, r) + leg(r, D - r) + leg(W - r, D - r);
    var tS = P(W * 0.45, H, D * 0.45), tF = P(W * 0.3, y1 - m.fronts[0] * 0.5, z1), tC = P(x1, (y0 + y1) / 2, z0 + m.sideLen * 0.4), tL = P(r, m.legBelow * 0.5, D - r);
    out += tag(tS[0], tS[1], s.stoneTop.code) + tag(tF[0], tF[1], s.frontBoard.code) + tag(tC[0] + 4, tC[1], s.carcassBoard.code) + tag(tL[0] - 5, tL[1], s.legs.code);
    return out;
  }

  TEMPLATES.pedestal = {
    build: buildPedestal,
    clientViews: function (s, m) {
      return pedFront(s, m, 24, 104, false) + viewTitle(24, 118, 1, 'FRONT VIEW', '1:8') +
        pedSide(s, m, 140, 104, false) + viewTitle(140, 118, 2, 'SIDE VIEW', '1:8') +
        pedPlan(s, m, 24, 142, 'top') + viewTitle(24, 212, 3, 'TOP VIEW', '1:8') +
        pedIso(s, m, 140, 128, 120, 78) + viewTitle(140, 212, 4, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      return pedFront(s, m, 24, 104, true) + viewTitle(24, 118, 1, 'CARCASS FRONT (faces off)', '1:8') +
        pedSide(s, m, 140, 104, true) + viewTitle(140, 118, 2, 'CARCASS SIDE SECTION', '1:8') +
        pedPlan(s, m, 232, 40, 'carcass') + viewTitle(232, 118, 3, 'PLAN THROUGH A DRAWER', '1:8') +
        pedPlan(s, m, 24, 134, 'stone') + viewTitle(24, 204, 4, 'STONE TOP, PLAN', '1:8') + wrap(boxWords_(m.clr, m.bt), 140, 132, 84, 2.1);
    }
  };
  // ---------------------------------------------------------------- shared --------------
  function pickScale(fits) {             // first workshop scale (1:n) at which fits(k) is true
    var list = [5, 7, 8, 10, 15, 20, 25, 30, 40, 50];
    for (var i = 0; i < list.length; i++) if (fits(1 / list[i])) return list[i];
    return 50;
  }
  function materialsOf(list) {           // one entry per ref; the first wins, gaps filled from the others
    var seen = {}, mats = [];
    list.forEach(function (x) {
      if (!x) return;
      var have = seen[x.code];
      if (!have) { seen[x.code] = have = { code: x.code, material: x.material, colour: x.colour || '', finish: x.finish || '', thickness: x.thickness, edging: x.edging, edgingCode: x.edgingCode }; if (x.hidden) have.hidden = 1; mats.push(have); return; }
      ['colour', 'finish', 'edging', 'edgingCode'].forEach(function (k) { if (!have[k] && x[k]) have[k] = x[k]; });
    });
    return mats.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
  }
  function totalsOf(parts) {
    var totals = {};
    parts.forEach(function (p) {
      var u = p.unit || 'm²';
      var key = p.code + (u === 'm' ? '|m' : '');                       // a material in m² and in m: two lines
      totals[key] = totals[key] || { code: p.code, material: p.material, unit: u, amount: 0 };
      totals[key].amount += u === 'm' ? p.qty * p.length / 1000 : p.qty * p.length * p.width / 1e6;
    });
    return Object.keys(totals).sort().map(function (k) { return totals[k]; });
  }
  // CNC rule (Shane, 26 Nov 2026): anything cut on the CNC needs 50 mm extra on its length and
  // its width so it can be clamped down; the cutting list gives the blank, the note the finished size.
  var CNC_MARGIN = 50;
  function pathOf(pts, close) { return 'M' + pts.map(function (p) { return n2(p[0]) + ',' + n2(p[1]); }).join(' L') + (close ? ' Z' : ''); }
  function poly2(pts, fill, sw, extra) { return '<path d="' + pathOf(pts, true) + '" fill="' + (fill || 'none') + '" stroke="#111" stroke-width="' + (sw || 0.3) + '" stroke-linejoin="round"' + (extra || '') + '/>'; }
  function hull(pts) {                   // convex hull (monotone chain), for drawing a prism in 3D
    pts = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lo = [], up = [];
    pts.forEach(function (p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); });
    for (var i = pts.length - 1; i >= 0; i--) { var p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }

  // ================================================================ template: table =========
  // Round table on blade legs (from the 1400 Venezia drawing, AOC1892): a solid top with a
  // mitre (bevel) under its edge, screwed to a round MDF sub-base; flat blade legs, rounded at
  // both ends, radiate from the centre at equal angles and are fixed to the sub-base. In plan
  // each blade ends `fromEdge` in from the sub-base edge and runs `length` towards the centre.
  // Option legs.type 'round' (from AOC1690 Contour side table): turned round legs, centres on a
  // circle of radius legs.placeRadius, fixed straight to the top. subBase.diameter 0 = no sub-base.
  // top.thickness 0 = base only (Shane, 29 Dec 2026: some customers put their own stone top on): the sub-base is then the
  // highest part and sets the size; subBase.edgeThickness = a mitre under its edge, like the top's. legs.join 'under' = blade legs stop under the sub-base instead of going up through it.
  function buildTable(s) {
    var H = s.height, tp = s.top || {}, sb = s.subBase || {}, lg = s.legs, fx = s.fixings || {};
    var round = lg.type === 'round', hasSub = Number(sb.diameter) > 0, hasTop = Number(tp.thickness) > 0;
    if (!hasTop && !hasSub) throw new Error('A table without a top needs a sub-base to hold the legs: switch on the sub-base, or the top');
    var D = hasTop ? s.diameter : Number(sb.diameter), under = hasSub && (round || lg.join === 'under');
    var T = hasTop ? tp.thickness : 0, St = hasSub ? sb.thickness : 0, Ds = hasSub ? sb.diameter : 0, n = lg.count;
    var t = round ? lg.diameter : lg.thickness, L = round ? lg.diameter : lg.length, base = hasSub ? Ds : D, baseName = hasSub ? 'sub-base' : 'top';
    var clr = sb.cutoutClearance == null ? 1 : sb.cutoutClearance, r1, r2, bladeH;
    var edge = !hasTop || tp.edgeThickness == null ? T : tp.edgeThickness, ang = tp.bevelAngle || 45;
    var bevel = edge < T ? Math.round((T - edge) / Math.tan(ang * Math.PI / 180)) : 0;
    var sEdge = !hasSub || !(Number(sb.edgeThickness) > 0) ? St : Math.min(St, Number(sb.edgeThickness)), sAng = sb.bevelAngle || 45, sBevel = sEdge < St ? Math.round((St - sEdge) / Math.tan(sAng * Math.PI / 180)) : 0;   // blank = a square edge
    if (hasSub && Ds > D) throw new Error('The sub-base (Ø' + Ds + ') is bigger than the top (Ø' + D + ')');
    if (!(n >= 1)) throw new Error('A table needs at least 1 leg');
    if (round) {
      r1 = r2 = n === 1 ? 0 : lg.placeRadius;
      bladeH = H - T - St;                                                         // round legs sit under the sub-base, if there is one
      if (n > 1 && 2 * r1 * Math.sin(Math.PI / n) < t + 1) throw new Error('The legs overlap: put their centres at least ' + Math.ceil((t + 1) / (2 * Math.sin(Math.PI / n))) + ' mm from the middle');
      if (r1 + t / 2 > base / 2) throw new Error('The legs stick out past the ' + baseName + ': centres at most ' + Math.floor(base / 2 - t / 2) + ' mm from the middle');
    } else {
      r2 = base / 2 - lg.fromEdge; r1 = r2 - L; bladeH = H - T - (under ? St : 0);   // blades tuck into sub-base cut-outs (Shane, 26 Nov) and run up to the top, or stop under it
      if (r1 < 0) throw new Error('The legs (' + L + ' long, ' + lg.fromEdge + ' in from the edge) run past the centre of the ' + baseName);
      if (n < 2) throw new Error('A table needs at least 2 blade legs');
      if (L <= t) throw new Error('The legs are shorter than they are thick: ' + L + ' long, ' + t + ' thick');
      var minR1 = n === 2 ? 0 : (t / 2) / Math.sin(Math.PI / n) - t / 2 + 2;
      if (r1 < minR1) throw new Error('The legs touch in the middle: start them at least ' + Math.ceil(minR1) + ' mm from the centre (shorter legs or further in from the edge)');
    }
    if (sBevel && (round ? r1 + t / 2 : r2) > Ds / 2 - sBevel) throw new Error('The legs reach into the mitre under the sub-base: keep them at least ' + sBevel + ' mm in from its edge');
    if (bladeH <= St) throw new Error('The height is less than the top and sub-base');
    var parts = [];
    function part(name, qty, l, w, th, mat, note, unit) { parts.push({ name: name, qty: qty, length: l, width: w, thickness: th, code: mat.code, material: mat.material, edge: '', edgeLen: 0, note: note || '', unit: unit }); }
    if (hasTop) part('Top (CNC blank)', 1, D + CNC_MARGIN, D + CNC_MARGIN, T, tp, 'CNC to Ø' + D + ' (+' + CNC_MARGIN + ' to clamp)' + (bevel ? '; ' + ang + '° mitre under the edge, ' + edge + ' left' : ''));
    if (hasSub) part('Sub-base (CNC blank)', 1, Ds + CNC_MARGIN, Ds + CNC_MARGIN, St, sb, 'CNC to Ø' + Ds + ' (+' + CNC_MARGIN + ' to clamp)' + (under ? '' : '; ' + n + ' leg cut-outs, leg + ' + clr + ' all round') + (sBevel ? '; ' + sAng + '° mitre under the edge, ' + sEdge + ' left' : ''));
    if (round) part('Leg', n, bladeH, t, t, lg, 'turned Ø' + t + ', round', 'm');
    else part('Blade leg', n, bladeH, L, t, lg, 'both ends rounded R' + n2(t / 2) + ' (in plan)');
    var hw = [], hc = 1;
    if (fx.perLeg) hw.push({ code: 'H' + hc++, qty: fx.perLeg * n, name: fx.legItem || 'Leg fixing' });
    if (fx.topQty && hasTop) hw.push({ code: 'H' + hc++, qty: fx.topQty, name: fx.topItem || 'Top fixing' });
    var angles = [];
    for (var i = 0; i < n; i++) angles.push(-Math.PI / 2 + i * 2 * Math.PI / n);   // first blade points to the back
    var den = pickScale(function (k) { return D * k <= 86 && H * k <= 78; });
    return { scale: '1:' + den, k: 1 / den, materials: materialsOf([hasTop ? tp : null, hasSub ? sb : null, lg]), hasTop: hasTop, under: under, D: D, H: H, T: T, St: St, Ds: Ds, n: n, t: t, L: L, r1: r1, r2: r2, clr: clr,
      round: round, hasSub: hasSub, base: base, baseName: baseName,
      bladeH: bladeH, edge: edge, bevel: bevel, ang: ang, sEdge: sEdge, sBevel: sBevel, sAng: sAng, angles: angles, parts: parts, hardware: hw, totals: totalsOf(parts),
      overall: { width: D, depth: D, height: H } };
  }
  // stadium (blade with rounded ends) in plan, centred on (cx, cy), at angle a (radians)
  // m.r1 / m.r2 are the very ends of the blade; its rounded ends are struck from half a thickness inside them (Shane, 31 Dec 2026,
  // R16: they were struck from the ends themselves, so the plan and the cut-outs were a thickness longer than the leg)
  function bladePlan(m, cx, cy, a, k, fill, extra, grow) {
    var en = m.round ? 0 : m.t / 2, q1 = m.r1 + en, q2 = m.r2 - en, r = (m.t / 2 + (grow || 0)) * k, c = Math.cos(a), s = Math.sin(a), nx = -s, ny = c, p1 = [cx + c * q1 * k, cy + s * q1 * k], p2 = [cx + c * q2 * k, cy + s * q2 * k], R = n2(r);
    return '<path d="M' + n2(p1[0] + nx * r) + ',' + n2(p1[1] + ny * r) + ' L' + n2(p2[0] + nx * r) + ',' + n2(p2[1] + ny * r) +
      ' A' + R + ' ' + R + ' 0 0 0 ' + n2(p2[0] - nx * r) + ',' + n2(p2[1] - ny * r) + ' L' + n2(p1[0] - nx * r) + ',' + n2(p1[1] - ny * r) +
      ' A' + R + ' ' + R + ' 0 0 0 ' + n2(p1[0] + nx * r) + ',' + n2(p1[1] + ny * r) + ' Z" fill="' + (fill || 'none') + '" stroke="#111" stroke-width="0.3"' + (extra || '') + '/>';
  }
  // front elevation; (ox, oy) = left edge of the top at floor level
  function tableFront(s, m, ox, oy) {
    var k = m.k, D = m.D * k, H = m.H * k, T = m.T * k, St = m.St * k, top = oy - H, cx = ox + D / 2, out = '';
    var bh = m.bladeH * k, sbw = m.Ds * k, e = m.edge * k, b = m.bevel * k;
    var order = m.angles.slice().sort(function (a, c) { return Math.sin(a) - Math.sin(c); });  // back first
    order.forEach(function (a) {
      var c = Math.cos(a), en = m.round ? 0 : m.t / 2, xs = [(m.r1 + en) * c, (m.r2 - en) * c].sort(function (p, q) { return p - q; });
      var x0 = cx + (xs[0] - m.t / 2) * k, x1 = cx + (xs[1] + m.t / 2) * k;                // rounded ends: half a thickness past their centres, from every side
      out += rect(x0, oy - bh, Math.max(x1 - x0, 0.4), bh, 0.3, Math.sin(a) > 0.01 ? FACE : OAK);
    });
    if (m.sBevel) { var sx = cx - sbw / 2, se = m.sEdge * k, sv = m.sBevel * k; out += poly2([[sx, top + T], [sx + sbw, top + T], [sx + sbw, top + T + se], [sx + sbw - sv, top + T + St], [sx + sv, top + T + St], [sx, top + T + se]], '#d9d4c8', 0.3) + line(sx, top + T + se, sx + sbw, top + T + se, 0.12); }
    else if (m.hasSub) out += rect(cx - sbw / 2, top + T, sbw, St, 0.3, '#d9d4c8', ' fill-opacity="0.85"');
    if (m.hasTop) out += poly2([[ox, top], [ox + D, top], [ox + D, top + e], [ox + D - b, top + T], [ox + b, top + T], [ox, top + e]], OAK, 0.35);
    out += hChain([ox, ox + D], [m.D], top - 5, top);
    if (!m.hasTop) return out + (m.under ? vChain([top, oy - bh, oy], [m.St, m.bladeH], ox + D + 8, ox + D) : '') + vChain([top, oy], [m.H], ox + D + 15, ox + D) + text(ox, oy + 4, 'base only, no top; ' + (m.under ? 'sub-base ' + m.St : 'legs run up through the ' + m.St + ' sub-base'), 1.8, { fill: '#555' });
    out += vChain([oy - bh, oy], [m.bladeH], ox + D + 5, ox + D) + text(ox + D + 3, top - 1.2, 'top ' + m.T + (!m.hasSub ? '' : m.under ? '; sub-base ' + m.St : '; legs run up through the ' + m.St + ' sub-base'), 1.8, { fill: '#555' });
    out += vChain([top, oy], [m.H], ox + D + 12, ox + D);
    return out;
  }
  // plan; mode 'top' (client: top with the base dashed under it) or 'layout' (workshop: sub-base + legs)
  function tablePlan(s, m, cx, cy, mode) {
    var k = m.k, R = m.D / 2 * k, Rs = m.base / 2 * k, out = '';
    if (mode === 'top' && !m.hasTop) {
      out += circle(cx, cy, R, '#e3dccd', 0.35);
      if (m.sBevel) out += circle(cx, cy, R - m.sBevel * k, 'none', 0.15, DASH);
      m.angles.forEach(function (a) { out += m.round ? circle(cx + Math.cos(a) * m.r1 * k, cy + Math.sin(a) * m.r1 * k, m.t / 2 * k, 'none', 0.2, DASH) : bladePlan(m, cx, cy, a, k, m.under ? 'none' : OAK, m.under ? DASH : ''); });
      return out + hChain([cx - R, cx + R], [m.D], cy - R - 5, cy - R) + text(cx, cy + R + 4.5, m.under ? 'legs shown dashed' : 'legs flush with the sub-base', 1.8, { anchor: 'middle', fill: '#666' });
    }
    if (mode === 'top') {
      out += circle(cx, cy, R, OAK, 0.35);
      if (m.bevel) out += circle(cx, cy, R - m.bevel * k, 'none', 0.15, DASH);
      if (m.hasSub) out += circle(cx, cy, Rs, 'none', 0.2, DASH);
      m.angles.forEach(function (a) { out += bladePlan(m, cx, cy, a, k, 'none', DASH); });
      out += hChain([cx - R, cx + R], [m.D], cy - R - 5, cy - R);
      out += text(cx, cy + R + 4.5, 'base shown dashed', 1.8, { anchor: 'middle', fill: '#666' });
      return out;
    }
    out += circle(cx, cy, Rs, m.hasSub ? '#efebe3' : '#e6d3b6', 0.35);
    if (!m.hasSub && m.bevel) out += circle(cx, cy, Rs - m.bevel * k, 'none', 0.15, DASH);
    if (m.sBevel) out += circle(cx, cy, Rs - m.sBevel * k, 'none', 0.15, DASH);
    if (m.round) {
      if (m.n > 1) out += circle(cx, cy, m.r1 * k, 'none', 0.15, DASH);
      m.angles.forEach(function (a) { out += circle(cx + Math.cos(a) * m.r1 * k, cy + Math.sin(a) * m.r1 * k, m.t / 2 * k, OAK, 0.3); });
    } else if (m.hasSub && !m.under) {
      m.angles.forEach(function (a) { out += bladePlan(m, cx, cy, a, k, '#fff', '', m.clr) + bladePlan(m, cx, cy, a, k, OAK, ' fill-opacity="0.55"'); });
      out += text(cx + Rs + 6, cy + Rs - 6, 'leg cut-outs right through', 1.8, { fill: '#555' }) + text(cx + Rs + 6, cy + Rs - 3.6, 'the sub-base: leg + ' + m.clr + ' mm all round', 1.8, { fill: '#555' });
    } else { m.angles.forEach(function (a) { out += bladePlan(m, cx, cy, a, k, OAK); }); if (m.under) out += text(cx + Rs + 6, cy + Rs - 6, 'legs fixed under the', 1.8, { fill: '#555' }) + text(cx + Rs + 6, cy + Rs - 3.6, 'sub-base, no cut-outs', 1.8, { fill: '#555' }); }
    out += circle(cx, cy, 0.5, '#111', 0.1);
    var a0 = m.angles[0];
    if (m.round) out += text(cx + Rs + 6, cy - 2, m.n + ' legs Ø' + m.t + (m.n > 1 ? ', centres on R' + m.r1 : ''), 1.9, { fill: '#333' }) + text(cx + Rs + 6, cy + 1, (m.hasSub ? 'under the sub-base' : 'fixed to the underside of the top'), 1.8, { fill: '#555' });
    else out += vChain([cy - Rs, cy - m.r2 * k, cy - m.r1 * k], [s.legs.fromEdge, m.L], cx + m.t / 2 * k + 6, cx);
    out += hChain([cx - Rs, cx + Rs], [m.base], cy + Rs + 5, cy + Rs);
    if (m.n > 2) {                                                                 // angle between blades
      var ra = (m.r1 + m.L * 0.25) * k, a1 = m.angles[1], p0 = [cx + Math.cos(a0) * ra, cy + Math.sin(a0) * ra], p1 = [cx + Math.cos(a1) * ra, cy + Math.sin(a1) * ra];
      out += '<path d="M' + n2(p0[0]) + ',' + n2(p0[1]) + ' A' + n2(ra) + ' ' + n2(ra) + ' 0 0 1 ' + n2(p1[0]) + ',' + n2(p1[1]) + '" fill="none" stroke="#111" stroke-width="0.18"/>';
      var am = (a0 + a1) / 2;
      out += text(cx + Math.cos(am) * (ra + 3), cy + Math.sin(am) * (ra + 3), n2(360 / m.n) + '°', 2, { anchor: 'middle' });
    }
    var a1b = m.angles[1 % m.n], mid = (m.r1 + m.r2) / 2 * k, off = m.t / 2 * k + 2.2;
    if (!m.round) out += text(cx + Math.cos(a1b) * mid - Math.sin(a1b) * off, cy + Math.sin(a1b) * mid + Math.cos(a1b) * off + 0.7, m.t + ' thick', 1.9, { anchor: 'middle', rotate: a1b * 180 / Math.PI });
    var aR = m.angles[m.n - 1] + Math.PI / m.n, ex = cx + Math.cos(aR) * Rs, ey = cy + Math.sin(aR) * Rs;
    out += line(cx, cy, ex, ey, 0.18) + text(cx + Math.cos(aR) * Rs * 0.6, cy + Math.sin(aR) * Rs * 0.6 - 1.2, 'R' + n2(m.base / 2), 2, { anchor: 'middle' });
    return out;
  }
  // one blade, elevation (height x length), plus its plan below; (ox, oy) = bottom-left
  function tableBlade(s, m, ox, oy) {
    var k = m.k, L = m.L * k, h = m.bladeH * k, t = m.t * k, out = '';
    if (m.round) {
      out += rect(ox, oy - h, t, h, 0.35, OAK) + line(ox + t * 0.3, oy - h, ox + t * 0.3, oy, 0.12) + line(ox + t * 0.75, oy - h, ox + t * 0.75, oy, 0.12);
      out += hChain([ox, ox + t], ['Ø' + m.t], oy - h - 5, oy - h) + vChain([oy - h, oy], [m.bladeH], ox + t + 5, ox + t);
      out += circle(ox + t / 2, oy + 4 + t / 2, t / 2, OAK, 0.3) + text(ox + t + 3, oy + 4 + t / 2 + 0.7, 'turned, round', 1.8, { fill: '#555' });
      return out;
    }
    out += rect(ox, oy - h, L, h, 0.35, OAK);
    out += line(ox + t / 2, oy - h, ox + t / 2, oy, 0.15, DASH) + line(ox + L - t / 2, oy - h, ox + L - t / 2, oy, 0.15, DASH);
    out += text(ox + L / 2, oy - h / 2, 'end grain rounded', 1.7, { anchor: 'middle', fill: '#555' });
    out += hChain([ox, ox + L], [m.L], oy - h - 5, oy - h);
    out += vChain([oy - h, oy], [m.bladeH], ox + L + 5, ox + L);
    var py = oy + 6;                                                                // plan of the blade
    out += '<path d="M' + n2(ox + t / 2) + ',' + n2(py) + ' L' + n2(ox + L - t / 2) + ',' + n2(py) + ' A' + n2(t / 2) + ' ' + n2(t / 2) + ' 0 0 1 ' + n2(ox + L - t / 2) + ',' + n2(py + t) +
      ' L' + n2(ox + t / 2) + ',' + n2(py + t) + ' A' + n2(t / 2) + ' ' + n2(t / 2) + ' 0 0 1 ' + n2(ox + t / 2) + ',' + n2(py) + ' Z" fill="' + OAK + '" stroke="#111" stroke-width="0.3"/>';
    out += vChain([py, py + t], [m.t], ox + L + 5, ox + L) + text(ox, py + t + 3.5, 'plan', 1.8, { fill: '#555' });
    return out;
  }
  // edge detail of the top on the sub-base, (ox, oy) = outer top corner, 1:2
  function tableEdge(s, m, ox, oy) {
    var k = 0.5, T = m.T * k, e = m.edge * k, b = m.bevel * k, w = Math.max(m.bevel + 40, 60) * k, St = m.St * k, gap = (m.D - m.Ds) / 2 * k, out = '', sv = m.sBevel * k, se = m.sEdge * k;
    if (!m.hasTop) {                                                               // base only: the mitre under the sub-base's own edge
      w = Math.max(m.sBevel + 40, 60) * k;
      return poly2([[ox, oy], [ox + w, oy], [ox + w, oy + St], [ox + sv, oy + St], [ox, oy + se]], '#d9d4c8', 0.35) + vChain([oy, oy + se], [m.sEdge], ox - 4, ox) + vChain([oy, oy + St], [m.St], ox + w + 4, ox + w) + hChain([ox, ox + sv], [m.sBevel], oy + St + 4, oy + St) + text(ox + sv + 2, oy + St - 1, m.sAng + '°', 2);
    }
    out += poly2([[ox, oy], [ox + w, oy], [ox + w, oy + T], [ox + b, oy + T], [ox, oy + e]], OAK, 0.35);
    if (!m.hasSub) out += '';
    else if (gap < w && m.sBevel) out += poly2([[ox + gap, oy + T], [ox + w, oy + T], [ox + w, oy + T + St], [Math.min(ox + w, ox + gap + sv), oy + T + St], [ox + gap, oy + T + se]], '#d9d4c8', 0.3) + text(ox + gap + sv + 2, oy + T + St - 1, m.sAng + '°, ' + m.sEdge + ' left', 2);
    else if (gap < w) out += rect(ox + gap, oy + T, w - gap, St, 0.3, '#d9d4c8');  // (legs: see the layout)
    else out += text(ox, oy + T + 10, 'sub-base starts ' + n2((m.D - m.Ds) / 2) + ' in from the edge', 1.8, { fill: '#555' });
    out += vChain([oy, oy + e], [m.edge], ox - 4, ox) + vChain([oy, oy + T], [m.T], ox + w + 4, ox + w);
    if (b) out += hChain([ox, ox + b], [m.bevel], oy + T + 4, oy + T) + text(ox + b + 2, oy + T - 1, m.ang + '°', 2);
    return out;
  }
  function tableIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, R = m.D / 2, H = m.H;
    var spanX = 2 * R * c * Math.SQRT2, spanY = H + R * Math.SQRT2, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + bw / 2, cy = by + (bh - spanY * sc) / 2 + R * Math.SQRT2 * sn * sc + H * sc;
    function P(x, y, z) { return [cx + (x - z) * c * sc, cy - y * sc + (x + z) * sn * sc]; }
    var out = '', rx = R * c * Math.SQRT2 * sc, ry = R * sn * Math.SQRT2 * sc;
    var blades = m.angles.map(function (a) {                                       // plan angle -> x (right), z (towards the viewer)
      var ca = Math.cos(a), sa = Math.sin(a), nx = -sa * m.t / 2, nz = ca * m.t / 2, pts = [];
      [m.r1, m.r2].forEach(function (r) { [1, -1].forEach(function (sg) { [0, m.bladeH].forEach(function (y) { pts.push(P(ca * r + sg * nx, y, sa * r + sg * nz)); }); }); });
      return { depth: ca + sa, pts: pts };
    }).sort(function (p, q) { return p.depth - q.depth; });
    if (m.round) {
      var lr = m.t / 2, erx = lr * Math.SQRT2 * c * sc, ery = lr * Math.SQRT2 * sn * sc, top = H - m.T - m.St;
      m.angles.map(function (a) { return { x: Math.cos(a) * m.r1, z: Math.sin(a) * m.r1 }; }).sort(function (p, q) { return (p.x + p.z) - (q.x + q.z); }).forEach(function (L) {
        var b0 = P(L.x, 0, L.z), t0 = P(L.x, top, L.z);
        out += '<path d="M' + n2(t0[0] - erx) + ',' + n2(t0[1]) + ' L' + n2(b0[0] - erx) + ',' + n2(b0[1]) + ' A' + n2(erx) + ' ' + n2(ery) + ' 0 0 0 ' + n2(b0[0] + erx) + ',' + n2(b0[1]) + ' L' + n2(t0[0] + erx) + ',' + n2(t0[1]) + ' Z" fill="#c4a378" stroke="#111" stroke-width="0.3"/>';
      });
      blades = [{ pts: [P(0, 0, m.r1 + lr)] }];
    } else blades.forEach(function (b) { out += poly2(hull(b.pts), '#c4a378', 0.3); });
    var top = P(0, H, 0), bot = P(0, H - (m.hasTop ? m.T : m.St), 0), side = m.hasTop ? '#b8956a' : '#bdb29c', cut = m.hasTop ? 0 : m.sBevel, face = m.hasTop ? '#d6b88f' : '#ddd5c4';
    if (cut) {                                                                     // the mitre under the edge: a smaller ellipse at the bottom, under the straight part
      var bx2 = rx * (1 - cut / R), by2 = ry * (1 - cut / R), under = '<ellipse cx="' + n2(bot[0]) + '" cy="' + n2(bot[1]) + '" rx="' + n2(bx2) + '" ry="' + n2(by2) + '" fill="#a89d87" stroke="#111" stroke-width="0.3"/>';
      out += under; bot = P(0, H - m.sEdge, 0);
    }
    out += '<path d="M' + n2(top[0] - rx) + ',' + n2(top[1]) + ' L' + n2(bot[0] - rx) + ',' + n2(bot[1]) + ' A' + n2(rx) + ' ' + n2(ry) + ' 0 0 0 ' + n2(bot[0] + rx) + ',' + n2(bot[1]) +
      ' L' + n2(top[0] + rx) + ',' + n2(top[1]) + ' Z" fill="' + side + '" stroke="#111" stroke-width="0.3"/>';
    out += '<ellipse cx="' + n2(top[0]) + '" cy="' + n2(top[1]) + '" rx="' + n2(rx) + '" ry="' + n2(ry) + '" fill="' + face + '" stroke="#111" stroke-width="0.3"/>';
    if (!m.hasTop && !m.under) m.angles.forEach(function (a) {                       // the leg ends, flush with the sub-base
      var ca = Math.cos(a), sa = Math.sin(a), pts = [];
      [[m.r2, -1], [m.r1, 1]].forEach(function (e) { for (var i = 0; i <= 8; i++) { var f = Math.PI * i / 8 - Math.PI / 2, u = e[0] - e[1] * Math.cos(f) * m.t / 2, v = -e[1] * Math.sin(f) * m.t / 2; pts.push(P(ca * u - sa * v, H, sa * u + ca * v)); } });
      out += poly2(pts, '#c4a378', 0.25);
    });
    var tT = P(-R * 0.2, H, -R * 0.2), near = blades[blades.length - 1].pts, foot = near.reduce(function (a, p) { return p[1] > a[1] ? p : a; });
    out += tag(tT[0], tT[1], m.hasTop ? s.top.code : s.subBase.code) + tag(foot[0] + 7, foot[1] - 4, s.legs.code);
    return out;
  }
  TEMPLATES.table = {
    build: buildTable,
    clientViews: function (s, m) {
      var k = m.k;
      return tableFront(s, m, 24, 104) + viewTitle(24, 118, 1, 'FRONT VIEW', m.scale) +
        tablePlan(s, m, 160 + m.D * k / 2, 104 - m.D * k / 2, 'top') + viewTitle(160, 118, 2, 'TOP VIEW', m.scale) +
        tableIso(s, m, 40, 128, 220, 78) + viewTitle(24, 212, 3, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      var k = m.k;
      return tablePlan(s, m, 24 + m.base * k / 2 + 4, 110 - m.base * k / 2, 'layout') + viewTitle(24, 124, 1, (m.hasSub ? 'SUB-BASE' : 'UNDERSIDE') + ' & LEG LAYOUT', m.scale) +
        tableBlade(s, m, 150, 96) + viewTitle(150, 124, 2, (m.round ? 'LEG' : 'BLADE LEG') + ' (make ' + m.n + ')', m.scale) +
        (m.hasTop ? tableEdge(s, m, 236, 40) + viewTitle(232, 124, 3, 'EDGE DETAIL', '1:2') : m.sBevel ? tableEdge(s, m, 34, 146) + viewTitle(24, 172, 4, 'EDGE DETAIL', '1:2') : '') +
        tableFront(s, m, m.hasTop ? 150 : 222, m.hasTop ? 200 : 96) + viewTitle(m.hasTop ? 150 + m.D * k + 22 : 222, m.hasTop ? 200 : 124, m.hasTop ? 4 : 3, 'FRONT VIEW', m.scale);
    }
  };

  // ================================================================ template: mirror ========
  // Shaped (wavy) mirror frame (from AO2277 Soho Mirror): a solid frame `frame.width` wide and
  // `frame.thickness` thick, CNC cut to a wave outline, with a stepped rebate routed in the back
  // (from the outer edge: full thickness to `backing.inset`, then the backing's thickness deep
  // to `mirror.inset`, then the backing + mirror deep to the inner edge). The mirror sits in the
  // second step under the front lip, the backing over it in the first step, held with glass
  // clips; wood inserts in the back take the hanging hardware. The outer edge is made of arcs that run
  // into each other (corner, valley, crest, valley ...); the inner edge, backing and mirror use the SAME
  // centres with other radii, so the frame is equally wide everywhere (Shane, 28 Dec 2026: before, the same
  // wave was drawn on a smaller rectangle, which made the 40 mm frame 18 to 46 mm wide).
  // circles of one side, u along it, v inwards: corner, valley, crest, ..., valley (the next corner belongs to the next side)
  function waveSide(L, n, a, rc) {
    var out = [{ u: rc, v: rc, r: rc, crest: 1, corner: 1 }], p = (L - 2 * rc) / n;
    if (!(a > 0.5)) return out;                                                     // straight side
    if (!(p > 0)) throw new Error('The corner radius is too big for this size');
    function half(r1, r2) { return Math.sqrt(Math.max(0, 2 * a * (r1 + r2) - a * a)); } // along the side between two touching circles, valley a deep
    var rw = (p * p / 4 + a * a) / (4 * a), lo = 0, hi = 1e5, re;                       // crests and valleys between crests
    if (n === 1) re = (p * p / 4 + a * a) / (2 * a) - rc;
    else { for (var q = 0; q < 80; q++) { re = (lo + hi) / 2; if (half(rc, re) + half(rw, re) > p) hi = re; else lo = re; } } // the valley next to a corner
    if (!(re > 1)) throw new Error('These waves do not fit between the corners: fewer waves, a smaller corner radius or less deep');
    for (var i = 0; i < n; i++) {
      var first = i === 0, last = i === n - 1, rv = first || last ? re : rw;
      out.push({ u: n === 1 ? L / 2 : first ? rc + half(rc, re) : last ? L - rc - half(rc, re) : rc + p * (i + 0.5), v: a - rv, r: rv, crest: 0 });
      if (!last) out.push({ u: rc + p * (i + 1), v: rw, r: rw, crest: 1 });
    }
    return out;
  }
  function waveCircles(W, H, nx, ny, ax, ay, rc) {      // all round, clockwise from the top left corner; origin = top-left of the overall size
    var top = waveSide(W, nx, ax, rc), side = waveSide(H, ny, ay, rc), at = function (f) { return function (c) { var o = f(c.u, c.v); return { x: o[0], y: o[1], r: c.r, crest: c.crest, corner: c.corner }; }; };
    return top.map(at(function (u, v) { return [u, v]; })).concat(side.map(at(function (u, v) { return [W - v, u]; })), top.map(at(function (u, v) { return [W - u, H - v]; })), side.map(at(function (u, v) { return [v, H - u]; })));
  }
  function waveArcs(cs, inset) {                         // the outline `inset` in from the outer edge, as arcs
    var N = cs.length;
    function touch(a, b) {                               // direction in which circle a meets circle b
      if (a.crest && b.crest) { var d = Math.atan2(b.y - a.y, b.x - a.x) - Math.PI / 2; return [d, d]; }   // straight run between two corners
      var t = Math.atan2(b.y - a.y, b.x - a.x); return [t, t + Math.PI];
    }
    return cs.map(function (c, i) {
      var from = touch(cs[(i + N - 1) % N], c)[1], to = touch(c, cs[(i + 1) % N])[0], T = 2 * Math.PI, sw = c.crest ? ((to - from) % T + T) % T : -(((from - to) % T + T) % T);
      return { x: c.x, y: c.y, r: c.crest ? c.r - inset : c.r + inset, from: from, sw: sw };
    });
  }
  function waveOutline(cs, inset) {                      // the same as points
    var pts = [];
    waveArcs(cs, inset).forEach(function (a) {
      var n = Math.max(6, Math.ceil(Math.abs(a.sw) / 0.06));
      for (var j = 0; j <= n; j++) { var th = a.from + a.sw * j / n; pts.push([a.x + a.r * Math.cos(th), a.y + a.r * Math.sin(th)]); }
    });
    return pts;
  }
  function buildMirror(s) {
    if (s.style === 'arch') return buildArchMirror(s);
    var W = s.width, H = s.height, wv = s.waves || {}, fr = s.frame, bk = s.backing, mr = s.mirror, ft = s.fittings || {};
    var a = wv.depth == null ? 20 : wv.depth, at = Number(wv.depthAcross) > 0 ? Number(wv.depthAcross) : a, nx = Math.max(1, Math.round(wv.across || 4)), ny = Math.max(1, Math.round(wv.along || 8)), rc = wv.cornerRadius == null ? 50 : wv.cornerRadius;
    var w = fr.width, Tf = fr.thickness, bi = bk.inset, mi = mr.inset, lip = Tf - bk.thickness - mr.thickness;
    if (!(bi > 0 && bi < mi && mi < w)) throw new Error('Back rebate steps must be: 0 < backing step (' + bi + ') < mirror step (' + mi + ') < frame width (' + w + ')');
    if (lip < 6) throw new Error('Backing + mirror (' + (bk.thickness + mr.thickness) + ' mm) leave only ' + lip + ' mm of frame at the front');
    if (W - 2 * w - 2 * a < 40 || H - 2 * w - 2 * at < 40) throw new Error('The frame and waves leave no opening: make it bigger, the frame narrower or the waves shallower');
    if (rc < w + 3) throw new Error('The corner radius must be at least ' + Math.ceil(w + 3) + ' for a ' + w + ' wide frame, or the inside corner comes to a point');
    var cs = waveCircles(W, H, nx, ny, at, a, rc), crest = Math.min.apply(null, cs.map(function (c) { return c.crest ? c.r : 1e9; }));
    if (crest < w + 3) throw new Error('The waves are too tight for a ' + w + ' wide frame: the inside edge would come to a point. Use fewer waves, shallower waves or a narrower frame');
    var outer = waveOutline(cs, 0), inner = waveOutline(cs, w), backO = waveOutline(cs, bi), mirO = waveOutline(cs, mi);
    var blank = w + a + CNC_MARGIN, blankT = w + at + CNC_MARGIN;                    // frame blanks: frame width + wave depth + CNC clamping
    var parts = [];
    function part(name, qty, l, wd, th, mat, note) { parts.push({ name: name, qty: qty, length: l, width: wd, thickness: th, code: mat.code, material: mat.material, edge: '', edgeLen: 0, note: note || '' }); }
    part('Frame side (CNC blank)', 2, H + CNC_MARGIN, blank, Tf, fr, 'join + glue up, then CNC wave profile + back rebate (+' + CNC_MARGIN + ' to clamp)');
    part('Frame top/bottom (CNC blank)', 2, W + CNC_MARGIN - 2 * blank + 2 * 20, blankT, Tf, fr, 'between the sides, 20 mm overlap each end');
    part('Backing (CNC blank)', 1, W - 2 * bi + CNC_MARGIN, H - 2 * bi + CNC_MARGIN, bk.thickness, bk, 'CNC to the backing outline, ' + (W - 2 * bi) + ' x ' + (H - 2 * bi) + ' (+' + CNC_MARGIN + ' to clamp)');
    part('Mirror', 1, W - 2 * mi, H - 2 * mi, mr.thickness, mr, 'shaped to the mirror outline, polished edge');
    var hw = [], hc = 1, cl = ft.clips || 0;
    if (cl) hw.push({ code: 'H' + hc++, qty: cl, name: ft.clipItem || 'Glass clip' });
    if (ft.inserts) hw.push({ code: 'H' + hc++, qty: ft.inserts, name: ft.insertItem || 'Wood insert (threaded)' });
    if (ft.hangingQty) hw.push({ code: 'H' + hc++, qty: ft.hangingQty, name: ft.hanging || 'Hanging bracket' });
    var den = pickScale(function (k) { return H * k <= 84 && W * k <= 62; });
    return { scale: '1:' + den, k: 1 / den, materials: materialsOf([fr, bk, mr]), W: W, H: H, a: a, w: w, Tf: Tf, bi: bi, mi: mi, lip: lip, blank: blank, blankT: blankT, at: at, circles: cs,
      outer: outer, inner: inner, backO: backO, mirO: mirO, parts: parts, hardware: hw, totals: totalsOf(parts), overall: { width: W, depth: Tf, height: H } };
  }
  function waveRadii(m) {                                 // for the CNC: the radii of the outer edge
    function list(f) { var o = {}; m.circles.filter(f).forEach(function (c) { o[Math.round(c.r * 10) / 10] = 1; }); return Object.keys(o).join(', ') || '-'; }
    return 'Outer edge radii: corners R' + list(function (c) { return c.corner; }) + '; bumps R' + list(function (c) { return c.crest && !c.corner; }) + '; hollows R' + list(function (c) { return !c.crest; }) + '. Inner edges: same centres.';
  }
  function place(pts, k, ox, oy) { return pts.map(function (p) { return [ox + p[0] * k, oy + p[1] * k]; }); }
  // front (client) or back (workshop) view; (ox, oy) = top-left of the overall size
  function mirrorView(s, m, ox, oy, mode) {
    var k = m.k, W = m.W * k, H = m.H * k, out = '';
    if (mode === 'front') {
      out += '<path d="' + pathOf(place(m.outer, k, ox, oy), true) + ' ' + pathOf(place(m.inner, k, ox, oy).reverse(), true) + '" fill="' + FACE + '" fill-rule="evenodd" stroke="#111" stroke-width="0.3"/>';
      out += poly2(place(m.inner, k, ox, oy), '#dfe7ea', 0.3);
      out += line(ox + W * 0.35, oy + H * 0.3, ox + W * 0.55, oy + H * 0.18, 0.2, ' stroke-opacity="0.5"') + line(ox + W * 0.4, oy + H * 0.4, ox + W * 0.65, oy + H * 0.25, 0.2, ' stroke-opacity="0.5"');
    } else {
      out += poly2(place(m.outer, k, ox, oy), FACE, 0.35);
      out += poly2(place(m.backO, k, ox, oy), '#e9dcc7', 0.2);
      out += poly2(place(m.mirO, k, ox, oy), 'none', 0.2, DASH);
      out += poly2(place(m.inner, k, ox, oy), 'none', 0.2, DASH);
    }
    out += hChain([ox, ox + W], [m.W], oy - 5, oy);
    out += vChain([oy, oy + H], [m.H], ox + W + 5, ox + W);
    return out;
  }
  function mirrorPanel(m, pts, w, h, ox, oy, label) {     // backing or mirror, with its overall size
    var k = m.k, inset = (m.W - w) / 2, out = '';
    out += rect(ox, oy, w * k, h * k, 0.15, 'none', DASH);
    out += poly2(place(pts.map(function (p) { return [p[0] - inset, p[1] - inset]; }), k, ox, oy), label === 'mirror' ? '#dfe7ea' : '#e9dcc7', 0.3);
    out += hChain([ox, ox + w * k], [w], oy - 5, oy) + vChain([oy, oy + h * k], [h], ox + w * k + 5, ox + w * k);
    return out;
  }
  // section through the frame (back up), (ox, oy) = outer edge, back face; scale 1:1 or 1:2
  function mirrorSection(s, m, ox, oy, k, withGlass) {
    var w = m.w * k, T = m.Tf * k, bi = m.bi * k, mi = m.mi * k, b1 = s.backing.thickness * k, b2 = s.mirror.thickness * k, out = '';
    out += poly2([[ox, oy], [ox + bi, oy], [ox + bi, oy + b1], [ox + mi, oy + b1], [ox + mi, oy + b1 + b2], [ox + w, oy + b1 + b2], [ox + w, oy + T], [ox, oy + T]], FACE, 0.35);
    if (withGlass) {
      out += rect(ox + bi + 0.3, oy, (m.w - m.bi + 8) * k, b1, 0.25, '#e9dcc7') + rect(ox + mi + 0.3, oy + b1, (m.w - m.mi + 8) * k, b2, 0.25, '#dfe7ea');
      out += text(ox + w + 9 * k, oy + b1 * 0.75, 'backing', 1.8, { fill: '#555' }) + text(ox + w + 9 * k, oy + b1 + b2 * 0.8, 'mirror', 1.8, { fill: '#555' });
    }
    out += hChain([ox, ox + bi, ox + mi, ox + w], [m.bi, n2(m.mi - m.bi), n2(m.w - m.mi)], oy - 4, oy);
    out += vChain([oy, oy + b1, oy + b1 + b2, oy + T], [s.backing.thickness, s.mirror.thickness, m.lip], ox - 4, ox);
    out += text(ox + w / 2, oy + T + 4, 'back of the frame up; outer edge on the left', 1.7, { anchor: 'middle', fill: '#555' });
    return out;
  }
  // ---- mirror style 'arch' (from AOC1828 Emily Mirror): arched steel frame -------------------
  // Outline: straight sides, a concave shoulder (radius Rs) at each top corner and a convex crown
  // (radius Rc) centred on the middle line, touching the top; the shoulder circles sit on the side
  // lines and just touch the crown circle. Every inner outline (tube frame, mirror, back) uses the
  // same centres, stepped in by d (crown Rc - d, shoulders Rs + d), e.g. R612/R140 -> R604/R148.
  // Build, front to back: a flat-bar rim all round (rolled to the outline, the full depth), the
  // mirror behind a front lip, a square-tube frame (outline + a middle upright + cross bars), and
  // an MDF back.
  // Laser-cut ring (Shane, 29 Dec 2026, from the AOC1828 section): `ring` {width 40, thickness 3, fromFront 10, material} = a flat
  // ring following the outline, laser cut from 3 mm mild steel by an outside shop. It fits inside the flat bar, which is welded
  // around its edge at 90 degrees; its front face is `fromFront` in from the front edge of the bar. Front to back: 5 lip, 5
  // mirror glued onto the ring, 3 ring, 19 tube frame welded on its back, 6 MDF back hiding the steel work, 2 lip = 40. The
  // lips are worked out, not typed; the glue layer of a frame without a ring is not used. width 0 = no ring.
  function ringOf_(s) {
    var g = s.ring || {}, w = Number(g.width) || 0; if (!(w > 0)) return null;
    var rim = s.rim, t = Number(g.thickness) || 3, ff = g.fromFront == null || g.fromFront === '' ? 10 : Number(g.fromFront);
    var front = n2(ff - s.mirror.thickness), back = n2(rim.width - ff - t - s.tube.size - s.backing.thickness);
    if (front < 0) throw new Error('The mirror is ' + s.mirror.thickness + ' thick, but the laser-cut ring is only ' + ff + ' in from the front of the flat bar');
    if (back < 0) throw new Error(ff + ' in front of the ring + ring ' + t + ' + tube ' + s.tube.size + ' + back ' + s.backing.thickness + ' do not fit in a ' + rim.width + ' deep flat bar: ' + n2(-back) + ' too much');
    return { w: w, t: t, fromFront: ff, inset: rim.thickness, frontLip: front, backLip: back, item: g.material || g.item || 'Laser-cut steel ring - ' + t + 'mm' };
  }
  function n4_(v) { return Math.round(v * 1e4) / 1e4; }
  function archGeom(W, H, Rc, Rs) {
    var dy = Math.sqrt(Math.pow(Rc + Rs, 2) - Math.pow(W / 2, 2));
    if (!(dy > 0) || Rc - dy < -1e-6) throw new Error('These radii do not make an arch: the crown R' + Rc + ' and shoulders R' + Rs + ' do not meet on a ' + W + ' wide mirror');
    return { cx: W / 2, cy: Rc, ny: Rc - dy };            // crown centre (cx, cy); shoulder centres (0, ny) and (W, ny)
  }
  function archOutline(W, H, Rc, Rs, d, steps) {
    var g = archGeom(W, H, Rc, Rs), rc = Rc - d, rs = Rs + d, pts = [];
    if (rc <= 0) throw new Error('The arch is too tight for the parts inside it');
    var sideTop = g.ny + Math.sqrt(Math.max(0, rs * rs - d * d));          // where the side line meets the shoulder circle
    var tl = [g.cx * rs / (Rc + Rs), g.ny + (g.cy - g.ny) * rs / (Rc + Rs)];                // shoulder/crown touch point (left)
    var a0 = Math.atan2(sideTop - g.ny, d - 0), a1 = Math.atan2(tl[1] - g.ny, tl[0]);
    var N = steps || 24;
    pts.push([d, H - d]); pts.push([d, sideTop]);
    for (var i = 1; i <= N; i++) { var a = a0 + (a1 - a0) * i / N; pts.push([rs * Math.cos(a), g.ny + rs * Math.sin(a)]); }   // left shoulder (concave)
    var cl = Math.atan2(tl[1] - g.cy, tl[0] - g.cx), cr = Math.PI - cl;
    if (cr > cl) cr -= 2 * Math.PI;
    var left = pts.slice(), crown = [];
    for (var j = 1; j < 2 * N; j++) { var b = cl + (cr - cl) * j / (2 * N); crown.push([g.cx + rc * Math.cos(b), g.cy + rc * Math.sin(b)]); }
    var right = left.slice().reverse().map(function (p) { return [W - p[0], p[1]]; });   // right shoulder, side and bottom corner
    return left.concat(crown).concat(right);
  }
  function buildArchMirror(s) {
    var W = s.width, H = s.height, a = s.arch, rim = s.rim, tb = s.tube, mr = s.mirror, bk = s.backing, sec = s.section || {};
    var Rc = a.crownRadius, Rs = a.shoulderRadius;
    var outer = archOutline(W, H, Rc, Rs, 0), mirO = archOutline(W, H, Rc, Rs, mr.inset), backO = archOutline(W, H, Rc, Rs, bk.inset), tubeO = archOutline(W, H, Rc, Rs, tb.inset);
    var t = tb.size, inner = archOutline(W, H, Rc, Rs, tb.inset + t), ring = ringOf_(s);
    if (ring) {
      sec = { frontLip: ring.frontLip, gap: ring.t, backLip: ring.backLip };       // the ring lies between the mirror and the tube
      ring.L = H - 2 * ring.inset; ring.W = W - 2 * ring.inset;
      ring.outer = archOutline(W, H, Rc, Rs, ring.inset); ring.inner = archOutline(W, H, Rc, Rs, ring.inset + ring.w);
    }
    var depth = rim.width, stack = (sec.frontLip || 0) + mr.thickness + (sec.gap || 0) + t + bk.thickness + (sec.backLip || 0);
    if (Math.abs(stack - depth) > 0.5) throw new Error('Front lip + mirror + glue + tube + back + back lip = ' + stack + ', but the rim is ' + depth + ' deep');
    var rows = tb.rows || 4, cols = tb.cols || 2;
    var fw = W - 2 * tb.inset, archTop = archGeom(W, H, Rc, Rs);
    var Hin = H - 2 * (tb.inset + t), colW = (fw - 2 * t - (cols - 1) * t) / cols;
    var rowHs = (tb.rowHeights && tb.rowHeights.length === rows) ? tb.rowHeights.map(Number) : [];
    var sumR = rowHs.reduce(function (x, y) { return x + y; }, 0) + (rows - 1) * t;
    if (!rowHs.length || Math.abs(sumR - Hin) > 2) rowHs = []; for (var ri = 0; ri < rows && rowHs.length < rows; ri++) rowHs.push(n2((Hin - (rows - 1) * t) / rows));
    // cross bars: evenly between the bottom tube and the top of the straight sides, as drawn
    var parts = [];
    function part(name, qty, l, w, th, mat, note, unit) { parts.push({ name: name, qty: qty, length: n2(l), width: w, thickness: th, code: mat.code, material: mat.material, edge: '', edgeLen: 0, note: note || '', unit: unit }); }
    var steel = [];
    function bar(name, qty, len, mat, size, note) { var sz = String(size).split(' x ').map(Number); steel.push({ name: name, qty: qty, length: Math.round(len), code: mat.code, material: mat.material, w: sz[1] || sz[0], t: sz[0], note: note || '' }); }
    bar(ring ? 'Rim (around the ring)' : 'Rim (rolled to the outline)', 1, perimOf(outer), rim, rim.thickness + ' x ' + rim.width, ring ? 'flat bar, bend around the laser-cut ring, weld at 90°' : 'flat bar, roll + weld to the arch');
    bar('Tube frame outline', 1, perimOf(tubeO) - 4 * t, tb, t + ' x ' + t, ring ? 'bend to the arch, weld on the back of the ring' : 'bend to the arch, weld');
    var crownY = archTop.cy - (Rc - tb.inset - t);                                         // underside of the tube at the crown
    bar('Upright (middle)', cols - 1, H - tb.inset - t - crownY, tb, t + ' x ' + t, 'bottom tube to the crown');
    bar('Cross bar', rows - 1, colW * cols + (cols - 1) * t, tb, t + ' x ' + t, 'between the frame sides');
    var M = CNC_MARGIN;
    part('Mirror', 1, H - 2 * mr.inset, W - 2 * mr.inset, mr.thickness, mr, 'cut to the arch (R' + (Rc - mr.inset) + ' / R' + (Rs + mr.inset) + '), polished edge; glued onto the ' + (ring ? 'ring' : 'tube frame'));
    part('Back (CNC blank)', 1, H - 2 * bk.inset + M, W - 2 * bk.inset + M, bk.thickness, bk, 'CNC to the arch, ' + (W - 2 * bk.inset) + ' x ' + (H - 2 * bk.inset) + ' (+' + M + ' to clamp)');
    // the ring is priced by the m2 of steel in it, so the price follows the mirror's size and the ring's width (Shane, 29 Dec 2026)
    if (ring) ring.area = n4_(perimOf(archOutline(W, H, Rc, Rs, ring.inset + ring.w / 2)) * ring.w / 1e6);
    var hw = (ring ? [{ name: ring.item, qty: 1, area: ring.area }] : []).concat(s.fittings && s.fittings.items || []).filter(function (x) { return x && x.name && x.qty; }).map(function (x, i) { var h = { code: 'H' + (i + 1), qty: x.qty, name: x.name }; if (x.area) h.area = x.area; return h; });
    // bought ready cut: on the cutting list for its size, costed as one hardware item; its two faces are sprayed with the frame
    var bought = ring ? [['H1', 'Ring (laser cut)', 1, n2(ring.L), n2(ring.W), ring.t, ring.t + 'mm mild steel', ring.w + ' wide, cut by the laser cutters, see their sheet']] : [];
    var finishOnly = ring ? [{ name: ring.item, as: rim.material, area: n4_(perimOf(archOutline(W, H, Rc, Rs, ring.inset + ring.w / 2)) * ring.w * 2 / 1e6) }] : [];
    var totals = totalsOf(parts);
    steel.forEach(function (b) { var tt = totals.filter(function (x) { return x.code === b.code; })[0]; if (!tt) totals.push(tt = { code: b.code, material: b.material, unit: 'm', amount: 0 }); tt.amount += b.qty * b.length / 1000; });
    totals.sort(function (x, y) { return x.code < y.code ? -1 : 1; });
    var den = pickScale(function (k) { return H * k <= 150 && W * k <= 80; });
    return { arch: true, scale: '1:' + den, k: 1 / den, materials: materialsOf([rim, tb, mr, bk]), W: W, H: H, Rc: Rc, Rs: Rs, depth: depth, t: t, rows: rows, cols: cols, colW: colW, rowHs: rowHs, Hin: Hin,
      outer: outer, mirO: mirO, backO: backO, tubeO: tubeO, inner: inner, crownY: crownY, geom: archTop, ring: ring, bought: bought, finishOnly: finishOnly, parts: parts, steel: steel, hardware: hw, totals: totals,
      overall: { width: W, depth: depth, height: H } };
  }
  var GOLD = '#c9a54a', GOLD_D = '#a8862f', GLASS = '#dfe7ea';
  // front (client) / tube frame (workshop) / mirror (workshop); (ox, oy) = top-left of the overall size
  function archView(s, m, ox, oy, mode) {
    var k = m.k, out = '', W = m.W * k, H = m.H * k;
    function pl(pts, d) { return place(pts, k, ox + d * k, oy + d * k); }
    if (mode === 'front') {
      out += '<path d="' + pathOf(place(m.outer, k, ox, oy), true) + ' ' + pathOf(place(m.mirO, k, ox, oy).reverse(), true) + '" fill="' + GOLD + '" fill-rule="evenodd" stroke="#111" stroke-width="0.3"/>';
      out += poly2(place(m.mirO, k, ox, oy), GLASS, 0.25);
      out += line(ox + W * 0.3, oy + H * 0.35, ox + W * 0.6, oy + H * 0.25, 0.2, ' stroke-opacity="0.5"') + line(ox + W * 0.35, oy + H * 0.45, ox + W * 0.7, oy + H * 0.33, 0.2, ' stroke-opacity="0.5"');
      out += hChain([ox, ox + W], [m.W], oy - 5, oy) + vChain([oy, oy + H], [m.H], ox + W + 6, ox + W);
      out += archRadii(m, ox, oy, 0);
      return out;
    }
    if (mode === 'tube') {
      var d = s.tube.inset, t = m.t * k, fw = (m.W - 2 * d) * k, fx = ox + d * k, by = oy + (m.H - d) * k;
      if (m.ring) out += '<path d="' + pathOf(place(m.ring.outer, k, ox, oy), true) + ' ' + pathOf(place(m.ring.inner, k, ox, oy).reverse(), true) + '" fill="#c4c9cc" fill-rule="evenodd" stroke="#111" stroke-width="0.2"/>';
      out += '<path d="' + pathOf(place(m.tubeO, k, ox, oy), true) + ' ' + pathOf(place(m.inner, k, ox, oy).reverse(), true) + '" fill="#555" fill-rule="evenodd" stroke="#111" stroke-width="0.25"/>';
      var yTop = d + m.t, yy0 = yTop;
      for (var r = 0; r < m.rows - 1; r++) { yy0 += m.rowHs[r]; out += rect(fx + t, oy + yy0 * k, fw - 2 * t, t, 0.2, '#555'); yy0 += m.t; }
      for (var c = 1; c < m.cols; c++) { var xx = fx + t + (c * m.colW + (c - 1) * m.t) * k; out += rect(xx, oy + m.crownY * k, t, by - t - (oy + m.crownY * k), 0.2, '#555'); }
      var hx = [fx, fx + t], hv = [m.t];
      for (var cc = 0; cc < m.cols; cc++) { hx.push(hx[hx.length - 1] + m.colW * k); hv.push(n2(m.colW)); hx.push(hx[hx.length - 1] + t); hv.push(m.t); }
      out += hChain(hx, hv, oy - 4, oy);
      var ys = [oy + d * k, oy + yTop * k], vs = [m.t];
      for (var q = 0; q < m.rows; q++) { ys.push(ys[ys.length - 1] + m.rowHs[q] * k); vs.push(m.rowHs[q]); ys.push(ys[ys.length - 1] + t); vs.push(m.t); }
      out += vChain(ys, vs, ox + W + 6, ox + W) + hChain([fx, fx + fw], [m.W - 2 * d], oy - 9, oy);
      out += text(fx + fw / 2, by + 4, m.t + ' mm square tube, ' + (m.rows - 1) + ' cross bars, ' + (m.cols - 1) + ' upright' + (m.ring ? '; light = laser-cut ring' : ''), 1.7, { anchor: 'middle', fill: '#444' });
      return out;
    }
    var din = s.mirror.inset;
    out += poly2(place(m.mirO, k, ox, oy), GLASS, 0.3);
    out += hChain([ox + din * k, ox + (m.W - din) * k], [m.W - 2 * din], oy - 4, oy) + vChain([oy + din * k, oy + (m.H - din) * k], [m.H - 2 * din], ox + W + 6, ox + W);
    out += archRadii(m, ox, oy, din);
    return out;
  }
  function archRadii(m, ox, oy, d) {
    var k = m.k, g = m.geom, cx = ox + g.cx * k, cy = oy + g.cy * k, rc = (m.Rc - d) * k, a = -Math.PI * 0.62, out = '';
    out += line(cx, cy, cx + rc * Math.cos(a), cy + rc * Math.sin(a), 0.18) + text(cx + rc * 0.55 * Math.cos(a) - 2, cy + rc * 0.55 * Math.sin(a), 'R' + (m.Rc - d), 1.9, { anchor: 'end' });
    var sx = ox + m.W * k, sy = oy + g.ny * k, rs = (m.Rs + d) * k, b = Math.PI * 0.8;
    out += line(sx, sy, sx + rs * Math.cos(b), sy + rs * Math.sin(b), 0.18) + text(sx + 2, sy - 1, 'R' + (m.Rs + d), 1.9);
    return out;
  }
  // section through the side, 1:1; (ox, oy) = front face, outer edge; depth runs right
  // The same with the laser-cut ring: everything at its true distance from the outside.
  function ringSection(s, m, ox, oy) {
    var g = m.ring, rt = s.rim.thickness, D = m.depth, end = oy + 54, out = '', x = ox + g.frontLip, xs = [ox], vs = [];
    function step(w) { if (!(w > 0)) return; xs.push(xs[xs.length - 1] + w); vs.push(n2(w)); }
    out += rect(ox, oy, D, rt, 0.3, GOLD);
    out += rect(x, oy + s.mirror.inset, s.mirror.thickness, end - oy - s.mirror.inset, 0.25, GLASS); var xm = x; x += s.mirror.thickness;
    out += rect(x, oy + g.inset, g.t, g.w, 0.3, '#9aa3a8'); var xr = x; x += g.t;
    out += rect(x, oy + s.tube.inset, m.t, m.t, 0.3, '#555'); var xt = x; x += m.t;
    out += rect(x, oy + s.backing.inset, s.backing.thickness, end - oy - s.backing.inset, 0.25, '#e9dcc7');
    [g.frontLip, s.mirror.thickness, g.t, m.t, s.backing.thickness, g.backLip].forEach(step);
    out += hChain(xs, vs, oy - 4, oy) + hChain([ox, ox + D], [D], oy - 9, oy) + vChain([oy, oy + rt, oy + g.inset + g.w], [rt, g.w], ox + D + 5, ox + D);
    out += hChain([ox, ox + g.fromFront], [g.fromFront], end + 4, end);
    out += text(ox + g.fromFront + 3, end + 5, 'front of the bar to the ring', 1.7, { fill: '#444' }) + text(xt + m.t / 2, oy + s.tube.inset + m.t / 2 + 0.6, 'tube', 1.7, { anchor: 'middle', fill: '#fff' });
    [[xr + g.t / 2, oy + g.inset + g.w - 1.5, oy + g.inset + g.w + 3.5, 'laser-cut ring'], [x + s.backing.thickness / 2, end - 6, end - 3.5, 'back'], [xm + s.mirror.thickness / 2, end - 1.5, end, 'mirror']].forEach(function (q) { out += line(q[0], q[1], ox + D + 8, q[2], 0.15) + text(ox + D + 8.6, q[2] + 0.6, q[3], 1.7, { fill: '#444' }); });
    out += text(ox, end + 9.5, 'front on the left; flat bar ' + rt + ' x ' + D + ' around the ring, welded at 90°', 1.7, { fill: '#555' });
    out += text(ox, end + 12.3, 'mirror glued onto the front of the ring, ' + (g.frontLip ? g.frontLip + ' back from the front of the bar' : 'flush with the front of the bar'), 1.7, { fill: '#555' });
    return out;
  }
  function archSection(s, m, ox, oy) {
    if (m.ring) return ringSection(s, m, ox, oy);
    var k = 1, sec = s.section || {}, rt = s.rim.thickness, D = m.depth, out = '', x = ox, h = 34;
    out += rect(ox, oy, D, rt, 0.3, GOLD);                                                      // rim (seen in section along the edge)
    var y0 = oy + rt;
    x += (sec.frontLip || 0);
    out += rect(x, y0, s.mirror.thickness, h, 0.25, GLASS); var xm = x; x += s.mirror.thickness;
    if (sec.gap) out += rect(x, y0 + 2, sec.gap, m.t, 0.15, '#f2e2a0');                         // mirror glue between the glass and the tube
    x += (sec.gap || 0);
    out += rect(x, y0 + 2, m.t, m.t, 0.3, '#555'); var xt = x; x += m.t;
    out += rect(x, y0, s.backing.thickness, h, 0.25, '#e9dcc7'); var xb = x;
    out += hChain([ox, ox + (sec.frontLip || 0), xm + s.mirror.thickness, xt, xt + m.t, xb + s.backing.thickness, ox + D], [sec.frontLip || 0, s.mirror.thickness, sec.gap || 0, m.t, s.backing.thickness, sec.backLip || 0].map(n2), oy - 4, oy);
    out += hChain([ox, ox + D], [m.depth], oy - 9, oy) + vChain([oy, oy + rt], [rt], ox - 4, ox);
    out += text(xm + 1, y0 + h + 3.5, 'mirror', 1.7, { fill: '#444' }) + text(xt, y0 + m.t + 6, 'tube', 1.7, { fill: '#444' }) + text(xb, y0 + h + 6.5, 'back', 1.7, { fill: '#444' });
    out += text(ox, y0 + h + 10, 'front on the left; rim ' + rt + ' x ' + D + ' flat bar', 1.7, { fill: '#555' });
    out += text(ox, y0 + h + 13, 'mirror glued onto the tube frame' + (sec.gap ? ' (' + sec.gap + ' glue)' : ''), 1.7, { fill: '#555' });
    return out;
  }
  function archIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, W = m.W, H = m.H, D = m.depth;
    var spanX = (W + D) * c, spanY = H + (W + D) * sn, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + (bw - spanX * sc) / 2 + D * c * sc, cy = by + (bh - spanY * sc) / 2 + H * sc;
    function P(x, y, z) { return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    var front = m.outer.map(function (p) { return P(p[0], H - p[1], D); }), back = m.outer.map(function (p) { return P(p[0], H - p[1], 0); });
    var out = poly2(hull(front.concat(back)), GOLD_D, 0.3) + poly2(front, GOLD, 0.3);
    var din = s.mirror.inset;
    out += poly2(m.mirO.map(function (p) { return P(p[0], H - p[1], D); }), GLASS, 0.25);
    var tR = P(W, H * 0.5, D), tM = P(W * 0.5, H * 0.45, D);
    out += tag(tR[0] + 3, tR[1], s.rim.code) + tag(tM[0], tM[1], s.mirror.code);
    return out;
  }
  TEMPLATES.mirror = {
    build: buildMirror,
    clientViews: function (s, m) {
      if (m.arch) {
        var ka = m.k, Wa = m.W * ka, Ha = m.H * ka, sx = 30 + Wa + 26;
        return archView(s, m, 30, 30, 'front') + viewTitle(24, 30 + Ha + 14, 1, 'FRONT VIEW', m.scale) +
          rect(sx, 30, Math.max(m.depth * ka, 1), Ha, 0.3, GOLD) + hChain([sx, sx + m.depth * ka], [m.depth], 25, 30) + vChain([30, 30 + Ha], [m.H], sx + m.depth * ka + 5, sx + m.depth * ka) + viewTitle(sx - 6, 30 + Ha + 14, 2, 'SIDE', m.scale) +
          archSection(s, m, sx + 30, 50) + viewTitle(sx + 24, m.ring ? 124 : 120, 3, 'SECTION', '1:1') +
          archIso(s, m, sx + 90, 26, 318 - sx - 90, 186) + viewTitle(sx + 90, 222, 4, '3D VIEW', 'not to scale');
      }
      var k = m.k, W = m.W * k, H = m.H * k, top = 104 - H;
      return mirrorView(s, m, 30, top, 'front') + viewTitle(24, 118, 1, 'FRONT VIEW', m.scale) +
        rect(30 + W + 26, top, m.Tf * k, H, 0.3, FACE) + vChain([top, top + H], [m.H], 30 + W + 26 + m.Tf * k + 5, 30 + W + 26 + m.Tf * k) +
        hChain([30 + W + 26, 30 + W + 26 + m.Tf * k], [m.Tf], top - 5, top) + viewTitle(30 + W + 20, 118, 2, 'SIDE', m.scale) +
        mirrorSection(s, m, 40, 150, 1, true) + viewTitle(24, 212, 3, 'FRAME SECTION', '1:1') +
        tag(30 + W * 0.5, top + 4, s.frame.code) + tag(30 + W * 0.5, top + H * 0.5, s.mirror.code);
    },
    workshopViews: function (s, m) {
      if (m.arch) {
        var kb = m.k, Wb = m.W * kb, Hb = m.H * kb, x2 = 30 + Wb + 30, x3 = x2 + Wb + 34;
        return archView(s, m, 30, 30, 'tube') + viewTitle(24, 30 + Hb + 14, 1, m.ring ? 'STEEL FRAME, FROM THE BACK' : 'STEEL TUBE FRAME', m.scale) +
          archView(s, m, x2, 30, 'mirror') + viewTitle(x2 - 6, 30 + Hb + 14, 2, 'MIRROR', m.scale) +
          archSection(s, m, x3, 50) + viewTitle(x3 - 6, m.ring ? 124 : 120, 3, 'SECTION', '1:1') +
          (m.ring ? ['Laser-cut ring: ' + m.ring.t + ' mild steel, ' + n2(m.ring.W) + ' x ' + n2(m.ring.L) + ', ' + m.ring.w + ' wide (laser cutters\' sheet).', 'Weld it in the flat bar, front face ' + m.ring.fromFront + ' in from the front edge of the bar.', 'Tube frame on the back of the ring, then the back; mirror on the front.'].map(function (t, i) { return text(x3 - 6, 154 + 4 * i, t, 1.9, { fill: '#444' }); }).join('') : '') +
          text(x3 - 6, 140, 'Back: ' + s.backing.material + ' cut to the arch, ' + s.backing.inset + ' in from the outside.', 1.9, { fill: '#444' }) +
          text(x3 - 6, 144, 'Rim: ' + s.rim.thickness + ' x ' + s.rim.width + (m.ring ? ' flat bar bent around the ring, ' : ' flat bar rolled to the outline, ') + Math.round(perimOf(m.outer)) + ' long.', 1.9, { fill: '#444' }) +
          text(x3 - 6, 148, 'All outlines share the same centres (crown R' + m.Rc + ', shoulders R' + m.Rs + ').', 1.9, { fill: '#444' });
      }
      var k = m.k, H = m.H * k, top = 112 - H, x2 = 30 + m.W * k + 22, x3 = x2 + (m.W - 2 * m.bi) * k + 22;
      return mirrorView(s, m, 30, top, 'back') + viewTitle(24, 124, 1, 'BACK VIEW', m.scale) +
        mirrorPanel(m, m.backO, m.W - 2 * m.bi, m.H - 2 * m.bi, x2, top + m.bi * k, 'backing') + viewTitle(x2, 124, 2, 'BACKING', m.scale) +
        mirrorPanel(m, m.mirO, m.W - 2 * m.mi, m.H - 2 * m.mi, x3, top + m.mi * k, 'mirror') + viewTitle(x3, 124, 3, 'MIRROR', m.scale) +
        mirrorSection(s, m, 40, 148, 1, false) + viewTitle(24, 200, 4, 'BACK ROUTER DETAIL', '1:1') +
        text(110, 150, 'Outlines: outer edge = frame outside; inner = frame opening (dashed);', 2, { fill: '#444' }) +
        text(110, 154, 'shaded = backing; dashed inside it = mirror. All follow the outer edge, so the frame is ' + m.w + ' wide everywhere.', 2, { fill: '#444' }) +
        text(110, 160, 'Waves: ' + (s.waves.across || 4) + ' across, ' + (s.waves.along || 8) + ' down each side, ' + (m.at !== m.a ? m.at + ' deep across, ' + m.a + ' down the sides.' : m.a + ' mm deep.'), 2, { fill: '#444' }) +
        text(110, 168, waveRadii(m), 2, { fill: '#444' }) +
        text(110, 164, 'Frame blanks ' + m.blank + (m.blankT !== m.blank ? ' (sides) and ' + m.blankT + ' (top, bottom)' : '') + ' mm wide (frame ' + m.w + ' + wave + ' + CNC_MARGIN + ' to clamp on the CNC).', 2, { fill: '#444' });
    }
  };
  // ================================================================ template: desk ==========
  // Desk / console on legs with drawers (from AOC1675 Quinn Wavey Desk): a solid top on an apron
  // box; the sides and back are aprons mitred 45° at the corners, the front is the drawer faces
  // (mitred at the outer ends, a gap between them, a gap under the top). Every apron and face can
  // have a smooth wavy bottom edge (rounded up and down), cut on the CNC, with a flat at each
  // corner. The carcass frame (from the AOC1675 carcass top view, Shane 27 Nov): a side rail along
  // each end, full inside depth, ta + d in from the outside; a divider between drawers, full depth;
  // and a block at the front and back of each end between the side apron and the side rail. Each
  // leg sits in the d x d opening closed by the two aprons, the side rail and the block, and runs
  // up to the top of the frame (under the desk top). Rails, divider and blocks are the full frame
  // height: apron - wave. One drawer box per bay on undermount runners, the bay less the runner
  // clearance each side, directly behind its drawer face, `raise` above the bottom of the rails.
  function arches(len, pitch) { return Math.max(1, Math.round(len / pitch)); }
  // Two shapes. Smooth: an even curve up and down. Rounds (`wave.shape` 'rounds', the original Quinn desk AOC2250): big rounds
  // hanging down with tighter round gaps between them, two arcs running into each other; `gap` = radius of the gap's arc.
  function roundsSum(w, d) { return (w * w / 4 + d * d) / (2 * d); }          // radius of the round + radius of the gap
  function waveRise(u, w, d, gap) {                       // height above the lowest line at u (0..1) of one wave, w wide, d deep
    if (!gap) return d * (1 - Math.cos(2 * Math.PI * u)) / 2;
    var S = roundsSum(w, d), x = Math.abs(u - 0.5) * w, xt = gap * (w / 2) / S, r = S - gap, t = w / 2 - x;
    return x <= xt ? d - gap + Math.sqrt(Math.max(0, gap * gap - x * x)) : r - Math.sqrt(Math.max(0, r * r - t * t));
  }
  // bottom edge from x0 to x1 (paper), base line y (paper, the lowest point), arch depth d and gap radius (paper; 0 = smooth)
  function wavePath(x0, x1, y, flat0, flat1, n, d, gap) {
    var a = x0 + flat0, b = x1 - flat1, w = (b - a) / n, pts = [[x0, y], [a, y]];
    for (var i = 0; i < n; i++) for (var j = 1; j <= 24; j++) { var u = j / 24; pts.push([a + (i + u) * w, y - waveRise(u, w, d, gap)]); }
    pts.push([x1, y]);
    return pts;
  }
  function buildDesk(s) {
    var W = s.width, D = s.depth, H = s.height, tp = s.top, ap = s.apron, fc = s.faces, lg = s.legs, rl = s.rails, wv = s.wave || {}, dr = s.drawers, rn = s.runners;
    var T = tp.thickness, A = ap.height, ta = ap.thickness, n = dr.count, g = fc.gap, tg = fc.topGap, d = lg.diameter, rt = rl.thickness;
    var faceH = A - tg, fw = (W - (n - 1) * g) / n, legH = H - T, inner = W - 2 * (ta + d + rt), bay = (inner - (n - 1) * rt) / n;
    var depth0 = (s.wave || {}).depth || 0, rh = A - depth0, frameIn = D - 2 * ta;
    var depthIn = D - 2 * ta, railLen = frameIn, bt = Number(dr.box.thickness), clr = boxGap_(bt, rn.sideGap), boxW = bay - 2 * clr, boxIn = boxW - 2 * bt, rnf = runnerFor_(rn.item, rn.length, rn.boxLength, depthIn - rt), boxLen = rnf.boxL;
    var depth = wv.depth || 0, pitch = wv.pitch || 90, flat = wv.cornerFlat == null ? ta : wv.cornerFlat, flatS = Number(wv.cornerFlatSide) > 0 ? Number(wv.cornerFlatSide) : flat, gapR = 0;
    if (n < 1) throw new Error('A desk needs at least 1 drawer');
    if (boxW < 100) throw new Error('The drawer bays are only ' + Math.round(bay) + ' wide: fewer drawers or a wider desk');
    if (dr.box.height + (dr.box.raise || 0) > rh) throw new Error('Drawer boxes ' + dr.box.height + ' high (+' + (dr.box.raise || 0) + ' above the rail bottom) do not fit the ' + rh + ' high frame');
    if (D - 2 * (ta + d + rt) < 50) throw new Error('The desk is too shallow for the legs and blocks');
    if (legH <= A) throw new Error('The height is less than the top and the aprons');
    if (depth && (2 * flatS >= D || 2 * flat >= W)) throw new Error('The flats at the corners leave no room for the waves');
    if (depth && wv.shape === 'rounds') {
      var wid = function (L) { return L / arches(L, pitch); }, ws = [wid(n === 1 ? W - 2 * flat : fw - flat), wid(D - 2 * flatS)];
      if (n > 2) ws.push(wid(fw)); if (wv.back !== false) ws.push(wid(W - 2 * flat));
      var narrow = Math.min.apply(null, ws), Smin = Math.min.apply(null, ws.map(function (x) { return roundsSum(x, depth); }));
      if (narrow / 2 <= depth) throw new Error('Round waves ' + n2(narrow) + ' wide can be at most ' + (Math.ceil(narrow / 2) - 1) + ' deep: wider waves or less deep');
      gapR = Number(wv.gapRadius) > 0 ? Number(wv.gapRadius) : Math.round(roundsSum(ws[0], depth) * 0.37);
      if (gapR > Smin - 3) throw new Error('The radius of the gaps can be at most ' + Math.floor(Smin - 3) + ' mm with these waves');
    }
    var parts = [], cnc = depth > 0;
    function part(name, qty, l, w, th, mat, note, unit) { parts.push({ name: name, qty: qty, length: l, width: w, thickness: th, code: mat.code, material: mat.material, edge: '', edgeLen: 0, note: note || '', unit: unit }); }
    var M = cnc ? CNC_MARGIN : 0, wnote = cnc ? 'CNC wave bottom edge (+' + CNC_MARGIN + ' to clamp); ' : '';
    part('Top', 1, W, D, T, tp, '');
    part('Drawer face' + (cnc ? ' (CNC blank)' : ''), n, n2(fw) + M, faceH + M, fc.thickness, fc, wnote + 'finished ' + n2(fw) + ' x ' + faceH + '; 45° mitre on the outer end' + (n > 2 ? ' (end faces only)' : ''));
    part('Side apron' + (cnc ? ' (CNC blank)' : ''), 2, D + M, A + M, ta, ap, wnote + 'finished ' + D + ' x ' + A + '; 45° mitre both ends');
    part('Back apron' + (cnc ? ' (CNC blank)' : ''), 1, W + M, A + M, ta, ap, (wv.back === false ? '' : wnote) + 'finished ' + W + ' x ' + A + '; 45° mitre both ends');
    part('Leg', 4, legH, d, d, lg, 'turned Ø' + d + ', round', 'm');
    part('Side rail', 2, frameIn, rh, rt, rl, 'full inside depth, ' + (ta + d) + ' in from the end; runners fix to it');
    if (n > 1) part('Divider', n - 1, frameIn, rh, rt, rl, 'full inside depth between drawers');
    part('Leg block', 4, d, rh, rt, rl, 'between side apron and side rail, closes the leg opening');
    var bb = dr.bottom || dr.box;
    part('Drawer box side', 2 * n, boxLen, dr.box.height, bt, dr.box);
    part('Drawer box front/back', 2 * n, n2(boxIn), boxFrontH_(dr.box.height, bb.thickness), bt, dr.box, 'stands on the bottom');
    part('Drawer bottom', n, n2(boxIn), boxLen, bb.thickness, bb, 'between the sides, ' + BLUM_UNDER + ' up from their underside');
    var hw = [{ code: 'H1', qty: n, name: runnerName_(rn.item, rnf.runner) + ' (pair)' }];
    if (s.handles && s.handles.item && s.handles.qty) hw.push({ code: 'H2', qty: s.handles.qty * n, name: s.handles.item });
    var den = pickScale(function (k) { return W * k <= 132 && H * k <= 78 && D * k <= 62; });
    return { scale: '1:' + den, k: 1 / den, materials: materialsOf([tp, fc, ap, lg, rl, dr.box, bb]), W: W, D: D, H: H, T: T, A: A, ta: ta, n: n, g: g, tg: tg, d: d, rt: rt,
      faceH: faceH, fw: fw, legH: legH, inner: inner, bay: bay, depthIn: depthIn, railLen: railLen, clr: clr, rh: rh, frameIn: frameIn, bt: bt, boxW: boxW, boxIn: boxIn, boxLen: boxLen,
      wave: depth, pitch: pitch, flat: flat, flatS: flatS, gapR: gapR, waveBack: wv.back !== false, parts: parts, hardware: hw, totals: totalsOf(parts), overall: { width: W, depth: D, height: H } };
  }
  // front elevation; (ox, oy) = left end at floor level. section = faces off (carcass)
  function deskFront(s, m, ox, oy, section) {
    var k = m.k, W = m.W * k, H = m.H * k, T = m.T * k, A = m.A * k, ta = m.ta * k, d = m.d * k, top = oy - H, ab = top + T + A, wd = m.wave * k, out = '';
    out += rect(ox + ta, top + T, d, oy - top - T, 0.3, OAK) + rect(ox + W - ta - d, top + T, d, oy - top - T, 0.3, OAK);   // legs up to the top; the aprons are drawn over them
    if (!section) {
      var x = ox;
      for (var i = 0; i < m.n; i++) {
        var w = m.fw * k, f0 = i === 0 ? m.flat * k : 0, f1 = i === m.n - 1 ? m.flat * k : 0, ft = top + T + m.tg * k;
        var edge = m.wave ? wavePath(x, x + w, ab, f0, f1, arches(m.fw - (f0 + f1) / k, m.pitch), wd, m.gapR * k) : [[x, ab], [x + w, ab]];
        out += poly2([[x, ft]].concat(edge.slice().reverse().reverse()).concat([[x + w, ft]]), FACE, 0.3);
        x += w + m.g * k;
      }
      out += rect(ox, top, W, T, 0.35, OAK);
      var xs = [ox], vals = [];
      for (var j = 0; j < m.n; j++) { xs.push(ox + (j + 1) * m.fw * k + j * m.g * k); vals.push(n2(m.fw)); if (j < m.n - 1) { xs.push(xs[xs.length - 1] + m.g * k); vals.push(m.g); } }
      out += hChain(xs, vals, top - 4, top) + hChain([ox, ox + W], [m.W], top - 9, top);
      out += vChain([top, top + T, top + T + m.tg * k, ab, oy], [m.T, m.tg, m.faceH, n2(m.legH - m.A)], ox + W + 5, ox + W) + vChain([top, oy], [m.H], ox + W + 13, ox + W);
      return out;
    }
    // carcass: back apron seen from the front, rails/dividers in section, drawer boxes
    var back = m.wave && m.waveBack ? wavePath(ox, ox + W, ab, m.flat * k, m.flat * k, arches(m.W - 2 * m.flat, m.pitch), wd, m.gapR * k) : [[ox, ab], [ox + W, ab]];
    out += poly2([[ox, top + T]].concat(back).concat([[ox + W, top + T]]), '#efe6d6', 0.25);
    var rx0 = ox + ta + d, rh = m.rh * k, fy = top + T + rh;
    out += rect(rx0, top + T, m.rt * k, rh, 0.3, VENEER) + rect(ox + W - ta - d - m.rt * k, top + T, m.rt * k, rh, 0.3, VENEER);
    out += rect(ox + ta, top + T, d, oy - top - T, 0.3, OAK) + rect(ox + W - ta - d, top + T, d, oy - top - T, 0.3, OAK);   // legs, up to the top of the frame
    var bx = rx0 + m.rt * k;
    for (var b = 0; b < m.n; b++) {
      var by = top + T + rh - (s.drawers.box.raise || 0) * k - s.drawers.box.height * k;
      out += rect(bx + m.clr * k, by, m.boxW * k, s.drawers.box.height * k, 0.3, VENEER);
      if (b < m.n - 1) out += rect(bx + m.bay * k, top + T, m.rt * k, rh, 0.3, VENEER);
      bx += (m.bay + m.rt) * k;
    }
    out += rect(ox, top, W, T, 0.2, 'none', DASH);
    var cx = [ox, ox + ta, rx0, rx0 + m.rt * k], cv = [m.ta, m.d, m.rt];
    var p = rx0 + m.rt * k;
    for (var q = 0; q < m.n; q++) { cx.push(p += m.bay * k); cv.push(n2(m.bay)); if (q < m.n - 1) { cx.push(p += m.rt * k); cv.push(m.rt); } }
    cx.push(p += m.rt * k); cv.push(m.rt); cx.push(p += m.d * k); cv.push(m.d); cx.push(ox + W); cv.push(m.ta);
    out += hChain(cx, cv, top - 4, top);
    var bt0 = top + T + rh - (s.drawers.box.raise || 0) * k - s.drawers.box.height * k;
    out += vChain([top + T, bt0, bt0 + s.drawers.box.height * k, top + T + rh], [n2(m.rh - s.drawers.box.height - (s.drawers.box.raise || 0)), s.drawers.box.height, s.drawers.box.raise || 0], ox - 5, ox);
    out += vChain([top, top + T, fy, ab, oy], [m.T, n2(m.rh), m.wave, n2(m.legH - m.A)], ox + W + 5, ox + W);
    out += text(ox + W / 2, ab + 4, 'back apron, seen from the front', 1.7, { anchor: 'middle', fill: '#555' });
    return out;
  }
  // side elevation; (ox, oy) = back end at floor level
  function deskSide(s, m, ox, oy) {
    var k = m.k, D = m.D * k, H = m.H * k, T = m.T * k, A = m.A * k, ta = m.ta * k, d = m.d * k, top = oy - H, ab = top + T + A, wd = m.wave * k, out = '';
    out += rect(ox + ta, top + T, d, oy - top - T, 0.3, OAK) + rect(ox + D - ta - d, top + T, d, oy - top - T, 0.3, OAK);
    var edge = m.wave ? wavePath(ox, ox + D, ab, m.flatS * k, m.flatS * k, arches(m.D - 2 * m.flatS, m.pitch), wd, m.gapR * k) : [[ox, ab], [ox + D, ab]];
    out += poly2([[ox, top + T]].concat(edge).concat([[ox + D, top + T]]), FACE, 0.3);
    out += rect(ox, top, D, T, 0.35, OAK);
    out += hChain([ox, ox + D], [m.D], top - 5, top);
    if (m.wave) out += hChain([ox, ox + m.flatS * k, ox + D - m.flatS * k, ox + D], [m.flatS, n2(m.D - 2 * m.flatS), m.flatS], ab + (m.flatS * k < 5 ? 7 : 4), ab);
    out += vChain([top, top + T, ab, oy], [m.T, m.A, n2(m.legH - m.A)], ox + D + 5, ox + D);
    return out;
  }
  // plan; mode 'top' (client) or 'carcass' (workshop: top off). (ox, oy) = back-left corner
  function deskPlan(s, m, ox, oy, mode) {
    var k = m.k, W = m.W * k, D = m.D * k, ta = m.ta * k, d = m.d * k, rt = m.rt * k, out = '';
    var legs = [[ta + d / 2, ta + d / 2], [W - ta - d / 2, ta + d / 2], [ta + d / 2, D - ta - d / 2], [W - ta - d / 2, D - ta - d / 2]];
    if (mode === 'top') {
      out += rect(ox, oy, W, D, 0.35, OAK);
      legs.forEach(function (p) { out += circle(ox + p[0], oy + p[1], d / 2, 'none', 0.18, DASH); });
      out += hChain([ox, ox + W], [m.W], oy - 5, oy) + vChain([oy, oy + D], [m.D], ox + W + 5, ox + W);
      return out;
    }
    // aprons with mitred corners
    out += poly2([[ox, oy], [ox + W, oy], [ox + W - ta, oy + ta], [ox + ta, oy + ta]], FACE, 0.3);                 // back
    out += poly2([[ox, oy], [ox + ta, oy + ta], [ox + ta, oy + D - ta], [ox, oy + D]], FACE, 0.3);                 // left
    out += poly2([[ox + W, oy], [ox + W, oy + D], [ox + W - ta, oy + D - ta], [ox + W - ta, oy + ta]], FACE, 0.3); // right
    var x = ox;
    for (var i = 0; i < m.n; i++) {                                                                             // faces
      var w = m.fw * k, l0 = i === 0 ? ta : 0, r0 = i === m.n - 1 ? ta : 0;
      out += poly2([[x, oy + D], [x + w, oy + D], [x + w - r0, oy + D - ta], [x + l0, oy + D - ta]], '#d2b48b', 0.3);
      x += w + m.g * k;
    }
    out += rect(ox + ta + d, oy + ta, rt, m.frameIn * k, 0.25, VENEER) + rect(ox + W - ta - d - rt, oy + ta, rt, m.frameIn * k, 0.25, VENEER);     // side rails
    [[ox + ta, oy + ta + d], [ox + ta, oy + D - ta - d - rt], [ox + W - ta - d, oy + ta + d], [ox + W - ta - d, oy + D - ta - d - rt]].forEach(function (b) { out += rect(b[0], b[1], d, rt, 0.25, '#c8aa80'); });   // leg blocks
    legs.forEach(function (p) { out += circle(ox + p[0], oy + p[1], d / 2, OAK, 0.3); });
    var bx = ox + ta + d + rt;
    for (var b = 0; b < m.n; b++) {
      var bz = oy + D - ta - m.boxLen * k;                                                                 // directly behind the drawer face
      out += rect(bx + m.clr * k, bz, m.boxW * k, m.boxLen * k, 0.25, 'none', DASH) + text(bx + m.bay * k / 2, bz + m.boxLen * k / 2, 'drawer ' + (b + 1), 1.8, { anchor: 'middle', fill: '#555' });
      if (b < m.n - 1) out += rect(bx + m.bay * k, oy + ta, rt, m.depthIn * k, 0.25, VENEER);
      bx += (m.bay + m.rt) * k;
    }
    out += text(ox + W - 1, oy - 1.5, '45° mitred corners; each leg in a ' + m.d + ' x ' + m.d + ' opening: aprons, side rail and block', 1.8, { anchor: 'end', fill: '#555' });
    out += hChain([ox, ox + W], [m.W], oy - 9, oy);
    out += hChain([ox, ox + ta, ox + ta + d, ox + ta + d + rt, ox + W - ta - d - rt, ox + W - ta - d, ox + W - ta, ox + W], [m.ta, m.d, m.rt, n2(m.W - 2 * (m.ta + m.d + m.rt)), m.rt, m.d, m.ta], oy - 4, oy);
    out += vChain([oy, oy + ta, oy + ta + d, oy + ta + d + rt, oy + D - ta - d - rt, oy + D - ta - d, oy + D - ta, oy + D], [m.ta, m.d, m.rt, n2(m.D - 2 * (m.ta + m.d + m.rt)), m.rt, m.d, m.ta], ox + W + 5, ox + W);
    out += vChain([oy + D - ta - m.boxLen * k, oy + D - ta], [m.boxLen], ox - 5, ox);
    out += hChain([ox + ta + d + rt + m.clr * k, ox + ta + d + rt + m.clr * k + m.boxW * k], [n2(m.boxW)], oy + D + 5, oy + D);
    return out;
  }
  // one arch of the wave, 1:2; (ox, oy) = start of the arch on the bottom edge
  function deskWave(s, m, ox, oy) {
    var k = 0.5, n = arches(m.fw - m.flat, m.pitch), w = (m.fw - m.flat) / n * k, dd = m.wave * k, out = '';
    var pts = [[ox - 6, oy]].concat(wavePath(ox, ox + w, oy, 0, 0, 1, dd, m.gapR * k)).concat([[ox + w + 6, oy], [ox + w + 6, oy - dd - 10], [ox - 6, oy - dd - 10]]);
    out += poly2(pts, FACE, 0.3);
    out += hChain([ox, ox + w], [n2(w / k)], oy + 5, oy) + vChain([oy - dd, oy], [m.wave], ox + w + 10, ox + w);
    out += text(ox - 6, oy + 11, 'waves: ' + n + ' per face, ' + arches(m.D - 2 * m.flatS, m.pitch) + ' per side; flat ' + m.flat + ' at each corner' + (m.flatS !== m.flat ? ', ' + m.flatS + ' on the sides' : ''), 1.8, { fill: '#555' });
    out += text(ox - 6, oy + 14, m.gapR ? 'rounds R' + Math.round((roundsSum(w / k, m.wave) - m.gapR) * 10) / 10 + ', gaps between them R' + m.gapR + ' (arcs running into each other)' : 'rounded up and down (no points)', 1.8, { fill: '#555' });
    return out;
  }
  function deskIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, W = m.W, D = m.D, H = m.H;
    var spanX = (W + D) * c, spanY = H + (W + D) * sn, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + (bw - spanX * sc) / 2 + D * c * sc, cy = by + (bh - spanY * sc) / 2 + H * sc;
    function P(x, y, z) { return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    function poly(pts, fill) { return poly2(pts, fill, 0.3); }
    var out = '', r = m.d / 2, rx = r * Math.SQRT2 * c * sc, ry = r * Math.SQRT2 * sn * sc, y0 = H - m.T - m.A;
    function leg(x, z) { var b = P(x, 0, z), t = P(x, H - m.T, z); return '<path d="M' + n2(t[0] - rx) + ',' + n2(t[1]) + ' L' + n2(b[0] - rx) + ',' + n2(b[1]) + ' A' + n2(rx) + ' ' + n2(ry) + ' 0 0 0 ' + n2(b[0] + rx) + ',' + n2(b[1]) + ' L' + n2(t[0] + rx) + ',' + n2(t[1]) + ' Z" fill="#c4a378" stroke="#111" stroke-width="0.25"/>'; }
    var i0 = m.ta + r;
    out += leg(i0, i0);
    // apron box: front (z = D) and right side (x = W) faces, with the wave
    function waveFace(len, n, map, fl) {
      var pts = [], a = fl, b = len - fl, w = (b - a) / n;
      pts.push(map(0, H - m.T)); pts.push(map(0, y0)); pts.push(map(a, y0));
      for (var i = 0; i < n; i++) for (var j = 1; j <= 16; j++) { var u = j / 16; pts.push(map(a + (i + u) * w, y0 + waveRise(u, w, m.wave, m.gapR))); }
      pts.push(map(len, y0)); pts.push(map(len, H - m.T));
      return pts;
    }
    out += leg(W - i0, i0) + leg(i0, D - i0) + leg(W - i0, D - i0);
    out += poly(waveFace(D, arches(D - 2 * m.flatS, m.pitch), function (z, y) { return P(W, y, D - z); }, m.flatS), '#b8956a');
    out += poly(waveFace(W, Math.max(1, m.n * arches(m.fw - m.flat, m.pitch)), function (x, y) { return P(x, y, D); }, m.flat), '#d2b48b');
    for (var f = 1; f < m.n; f++) { var gx = f * (m.fw + m.g) - m.g / 2; out += line(P(gx, H - m.T, D)[0], P(gx, H - m.T, D)[1], P(gx, y0, D)[0], P(gx, y0, D)[1], 0.3); }
    out += poly([P(0, H, 0), P(W, H, 0), P(W, H, D), P(0, H, D)], '#d6b88f') + poly([P(0, H - m.T, D), P(W, H - m.T, D), P(W, H, D), P(0, H, D)], '#c4a378') + poly([P(W, H - m.T, D), P(W, H - m.T, 0), P(W, H, 0), P(W, H, D)], '#b8956a');
    var tT = P(W * 0.4, H, D * 0.4), tF = P(W * 0.25, y0 + m.A * 0.6, D), tL = P(i0, (H - m.T - m.A) * 0.4, D - i0);
    out += tag(tT[0], tT[1], s.top.code) + tag(tF[0], tF[1], s.faces.code) + tag(tL[0] - 5, tL[1], s.legs.code);
    return out;
  }
  TEMPLATES.desk = {
    build: buildDesk,
    clientViews: function (s, m) {
      var k = m.k, W = m.W * k, D = m.D * k, sx = 24 + W + 26;
      return deskFront(s, m, 24, 104, false) + viewTitle(24, 118, 1, 'FRONT VIEW', m.scale) +
        deskSide(s, m, sx, 104) + viewTitle(sx, 118, 2, 'SIDE VIEW', m.scale) +
        deskPlan(s, m, 24, 136, 'top') + viewTitle(24, 212, 3, 'TOP VIEW', m.scale) +
        deskIso(s, m, Math.max(sx - 10, 24 + W + 14), 128, 316 - Math.max(sx - 10, 24 + W + 14), 76) + viewTitle(Math.max(sx - 10, 24 + W + 14), 212, 4, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      var k = m.k, W = m.W * k;
      return deskFront(s, m, 24, 104, true) + viewTitle(24, 118, 1, 'CARCASS FRONT (faces off)', m.scale) +
        deskPlan(s, m, 24, 134, 'carcass') + viewTitle(24 + W + 16, 196, 2, 'CARCASS PLAN (top off)', m.scale) +
        deskWave(s, m, 24 + W + 30, 60) + viewTitle(24 + W + 24, 118, 3, 'WAVE DETAIL', '1:2') + wrap(boxWords_(m.clr, m.bt), 24 + W + 16, 134, 84, 2.1);
    }
  };
  // ================================================================ template: chair =========
  // Upholstered dining chair on a T-frame (from AOC1574 Jess Dining Chair). Frame, all solid:
  // two front legs (rounded ends in plan) with a front rail between them at seat height; a spine
  // from the front rail back to two back posts (a gap between them), all the way up; spacer
  // blocks housed between the posts. Upholstery: a seat pad (trapezoid, rounded corners) on the
  // frame and an oval back pad on the front of the posts, each a CNC-cut base board + foam + fabric.
  function roundedPoly(pts, r, steps) {                // convex polygon (clockwise on paper) with every corner rounded r
    var n = pts.length, lines = [];
    for (var i = 0; i < n; i++) {
      var a = pts[i], b = pts[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), nx = dy / L, ny = -dx / L;
      lines.push({ p: [a[0] - nx * r, a[1] - ny * r], d: [dx / L, dy / L], n: [nx, ny] });             // edge moved in by r
    }
    function meet(l1, l2) { var den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0], t = ((l2.p[0] - l1.p[0]) * l2.d[1] - (l2.p[1] - l1.p[1]) * l2.d[0]) / den; return [l1.p[0] + l1.d[0] * t, l1.p[1] + l1.d[1] * t]; }
    var out = [];
    for (var j = 0; j < n; j++) {
      var prev = lines[(j + n - 1) % n], cur = lines[j], c = meet(prev, cur);
      var a0 = Math.atan2(prev.n[1], prev.n[0]), a1 = Math.atan2(cur.n[1], cur.n[0]);
      while (a1 < a0) a1 += 2 * Math.PI;
      for (var s = 0; s <= (steps || 8); s++) { var t = a0 + (a1 - a0) * s / (steps || 8); out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); }
    }
    return out;
  }
  function ellipsePts(cx, cy, rx, ry, n) { var p = []; for (var i = 0; i < (n || 48); i++) { var t = i / (n || 48) * 2 * Math.PI; p.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); } return p; }
  function areaOf(pts) { var a = 0; for (var i = 0; i < pts.length; i++) { var p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return Math.abs(a) / 2; }
  function perimOf(pts) { var p = 0; for (var i = 0; i < pts.length; i++) { var q = pts[(i + 1) % pts.length]; p += Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]); } return p; }
  function buildChair(s) {
    if (s.style === 'arm') return buildArmChair(s);
    var fr = s.frame, W = s.width, H = s.height, lg = s.frontLegs, bp = s.backPosts, rl = s.rails, bl = s.blocks, st = s.seat, bk = s.back, up = s.upholstery;
    // upholstery is optional: seat and back each 'pad' (upholstered) or 'wood' (solid, CNC cut to shape)
    var seatWood = up.seat === 'wood', backWood = up.back === 'wood', wd = s.wood || { code: 'M5', thickness: 30, material: '30mm Solid Oak' };
    if (seatWood) st.thickness = Number(wd.thickness) || 30;
    if (backWood) bk.thickness = Number(wd.thickness) || 30;
    var lw = lg.width, ld = lg.depth, lh = lg.height, rh = rl.height, rt = rl.thickness, pw = bp.width, pt = bp.thickness, gap = bp.gap;
    var D = s.depth, postsW = 2 * pw + gap, railLen = W - 2 * lw, railZ = D - ld + (ld - rt) / 2, spineLen = railZ - pt;
    var seatTop = lh + st.thickness, backBottom = seatTop + bk.gap, overall = Math.max(H, backBottom + bk.height);
    if (postsW > W) throw new Error('The back posts (' + postsW + ' across) are wider than the chair (' + W + ')');
    if (spineLen < 100) throw new Error('The chair is too shallow for the spine: ' + Math.round(spineLen) + ' between the posts and the front rail');
    if (rh > lh) throw new Error('The rails are taller than the front legs');
    if (backBottom + 50 > H + bk.height) throw new Error('The back pad sits above the top of the posts');
    // seat outline in plan (x across, z from the back of the posts), corners rounded
    var sx0 = (W - st.backWidth) / 2, sx1 = (W - st.frontWidth) / 2, z0 = pt, z1 = pt + st.depth;
    var seatPts = roundedPoly([[sx0, z0], [sx0 + st.backWidth, z0], [sx1 + st.frontWidth, z1], [sx1, z1]], st.cornerRadius || 0, 8);
    var backPts = ellipsePts(0, 0, bk.width / 2, bk.height / 2, 64);
    var seatA = areaOf(seatPts), seatP = perimOf(seatPts), backA = areaOf(backPts), backP = perimOf(backPts), wrap = up.wrap == null ? 50 : up.wrap, waste = 1 + (up.waste == null ? 15 : up.waste) / 100;
    var parts = [];
    function part(name, qty, l, w, th, mat, note, unit) { parts.push({ name: name, qty: qty, length: l, width: w, thickness: th, code: mat.code, material: mat.material, edge: '', edgeLen: 0, note: note || '', unit: unit }); }
    part('Front leg', 2, lh, ld, lw, lg, 'ends rounded R' + n2(lw / 2) + ' in plan');
    part('Back post', 2, H, pw, pt, bp, 'ends rounded R' + n2(pt / 2) + ' in plan; ' + gap + ' apart');
    part('Front rail', 1, railLen, rh, rt, rl, 'between the front legs, top flush with the legs; + tenons');
    part('Spine', 1, n2(spineLen), rh, rt, rl, 'front rail to the back posts, at seat height; + tenons');
    part('Post block', (bl.at || []).length, bl.width, bl.height, pt, bl, 'housed between the posts at ' + (bl.at || []).join(', ') + ' from the floor');
    var M = CNC_MARGIN;
    foamSync_(up); var foamT = Number(up.foam.thickness);
    if (seatWood) part('Seat, solid (CNC blank)', 1, Math.max(st.frontWidth, st.backWidth) + M, st.depth + M, wd.thickness, wd, 'CNC to the seat outline, R' + (st.cornerRadius || 0) + ' corners, edges eased (+' + M + ' to clamp)');
    else {
      part('Seat base (CNC blank)', 1, Math.max(st.frontWidth, st.backWidth) + M, st.depth + M, up.base.thickness, up.base, 'CNC to the seat outline (+' + M + ' to clamp)');
      parts.push({ name: 'Seat foam', qty: 1, length: Math.max(st.frontWidth, st.backWidth), width: st.depth, thickness: foamT, code: up.foam.code, material: up.foam.material, edge: '', edgeLen: 0, note: 'cut to the seat outline' });
    }
    if (backWood) part('Back, solid (CNC blank)', 1, bk.width + M, bk.height + M, wd.thickness, wd, 'CNC oval ' + bk.width + ' x ' + bk.height + ', edges eased (+' + M + ' to clamp)');
    else {
      part('Back base (CNC blank)', 1, bk.width + M, bk.height + M, up.base.thickness, up.base, 'CNC oval ' + bk.width + ' x ' + bk.height + ' (+' + M + ' to clamp)');
      parts.push({ name: 'Back foam', qty: 1, length: bk.width, width: bk.height, thickness: foamT, code: up.foam.code, material: up.foam.material, edge: '', edgeLen: 0, note: 'cut to the oval' });
    }
    var fabSeat = seatWood ? 0 : (seatA + seatP * (st.thickness + 2 * wrap)) * waste, fabBack = backWood ? 0 : (2 * backA + backP * (bk.thickness + 2 * wrap)) * waste;
    var totals = totalsOf(parts.filter(function (p) { return p.code !== up.fabric.code; }));
    if (fabSeat + fabBack > 0) totals.push({ code: up.fabric.code, material: up.fabric.material, unit: 'm²', amount: (fabSeat + fabBack) / 1e6 });
    totals.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    var den = pickScale(function (k) { return overall * k <= 130 && Math.max(W, st.frontWidth, bk.width) * k <= 76 && Math.max(D, pt + st.depth) * k <= 80; });
    return { scale: '1:' + den, k: 1 / den, materials: materialsOf([fr, lg, bp, rl, bl].concat(seatWood || backWood ? [wd] : []).concat(seatWood && backWood ? [] : [up.base, up.foam, up.fabric])), W: W, D: D, H: H, oh: overall, lw: lw, ld: ld, lh: lh, rh: rh, rt: rt,
      seatWood: seatWood, backWood: backWood,
      pw: pw, pt: pt, gap: gap, postsW: postsW, railLen: railLen, railZ: railZ, spineLen: spineLen, seatTop: seatTop, backBottom: backBottom, seatPts: seatPts, z1: z1,
      fabSeat: fabSeat, fabBack: fabBack, parts: parts, hardware: [], totals: totals, overall: { width: Math.max(W, st.frontWidth, bk.width), depth: Math.max(D, z1), height: overall } };
  }
  var FABRIC = '#b9c29a', FABRIC_D = '#a3ad84';
  // back cushion seen from the side: flat against the posts (x), rounded on the front face (x + w)
  function backShape(x, y, w, h, r, fill) {
    r = Math.min(r, w, h / 2);
    return '<path d="M' + n2(x) + ',' + n2(y) + ' L' + n2(x + w - r) + ',' + n2(y) + ' A' + n2(r) + ' ' + n2(r) + ' 0 0 1 ' + n2(x + w) + ',' + n2(y + r) +
      ' L' + n2(x + w) + ',' + n2(y + h - r) + ' A' + n2(r) + ' ' + n2(r) + ' 0 0 1 ' + n2(x + w - r) + ',' + n2(y + h) + ' L' + n2(x) + ',' + n2(y + h) + ' Z" fill="' + (fill || FABRIC) + '" stroke="#111" stroke-width="0.35"/>';
  }
  // seat cushion in elevation: rounded along the top edge, straight sides down to a flat bottom
  function seatShape(x, y, w, h, r, fill) {
    r = Math.min(r, h, w / 2);
    return '<path d="M' + n2(x) + ',' + n2(y + h) + ' L' + n2(x) + ',' + n2(y + r) + ' A' + n2(r) + ' ' + n2(r) + ' 0 0 1 ' + n2(x + r) + ',' + n2(y) +
      ' L' + n2(x + w - r) + ',' + n2(y) + ' A' + n2(r) + ' ' + n2(r) + ' 0 0 1 ' + n2(x + w) + ',' + n2(y + r) + ' L' + n2(x + w) + ',' + n2(y + h) + ' Z" fill="' + (fill || FABRIC) + '" stroke="#111" stroke-width="0.35"/>';
  }
  // front (client: with upholstery; workshop: frame only); (ox, oy) = left edge of the frame at floor level
  function chairFront(s, m, ox, oy, upholstery) {
    var k = m.k, W = m.W * k, cx = ox + W / 2, out = '', st = s.seat, bk = s.back;
    var pl = cx - m.postsW * k / 2;
    out += rect(pl, oy - m.H * k, m.pw * k, m.H * k, 0.3, OAK) + rect(pl + (m.pw + m.gap) * k, oy - m.H * k, m.pw * k, m.H * k, 0.3, OAK);
    (s.blocks.at || []).forEach(function (y) { out += rect(cx - s.blocks.width * k / 2, oy - (y + s.blocks.height) * k, s.blocks.width * k, s.blocks.height * k, 0.25, '#b08a5c'); });
    out += rect(ox, oy - m.lh * k, m.lw * k, m.lh * k, 0.3, OAK) + rect(ox + W - m.lw * k, oy - m.lh * k, m.lw * k, m.lh * k, 0.3, OAK);
    out += rect(ox + m.lw * k, oy - m.lh * k, m.railLen * k, m.rh * k, 0.3, FACE);
    if (upholstery) {
      var sw = st.frontWidth * k, sy = oy - m.seatTop * k;
      out += seatShape(cx - sw / 2, sy, sw, st.thickness * k, m.seatWood ? 0.4 : st.thickness * k / 2, m.seatWood ? OAK : FABRIC);
      out += '<ellipse cx="' + n2(cx) + '" cy="' + n2(oy - (m.backBottom + bk.height / 2) * k) + '" rx="' + n2(bk.width * k / 2) + '" ry="' + n2(bk.height * k / 2) + '" fill="' + (m.backWood ? OAK : FABRIC) + '" stroke="#111" stroke-width="0.35"/>';
      out += hChain([cx - bk.width * k / 2, cx + bk.width * k / 2], [bk.width], oy - m.oh * k - 5, oy - m.oh * k);
      out += hChain([cx - sw / 2, cx + sw / 2], [st.frontWidth], sy + st.thickness * k + 4, sy + st.thickness * k);
      var half = Math.max(m.W, st.frontWidth, bk.width) * k / 2;
      out += vChain([oy - m.oh * k, oy - m.backBottom * k, oy - m.seatTop * k, oy - m.lh * k, oy], [bk.height, bk.gap, st.thickness, m.lh], cx - half - 6, cx - half);
      out += vChain([oy - m.oh * k, oy], [m.oh], cx + half + 6, cx + half);
      return out;
    }
    out += hChain([ox, ox + m.lw * k, ox + W - m.lw * k, ox + W], [m.lw, m.railLen, m.lw], oy - m.lh * k - 4, oy - m.lh * k);
    out += hChain([pl, pl + m.pw * k, pl + (m.pw + m.gap) * k, pl + m.postsW * k], [m.pw, m.gap, m.pw], oy - m.H * k - 4, oy - m.H * k);
    var ys = [oy - m.H * k], vs = [], last = m.H;
    (s.blocks.at || []).slice().sort(function (a, b) { return b - a; }).forEach(function (y) { var t = y + s.blocks.height; ys.push(oy - t * k); vs.push(n2(last - t)); ys.push(oy - y * k); vs.push(s.blocks.height); last = y; });
    ys.push(oy); vs.push(last);
    out += vChain(ys, vs, ox + W + 6, ox + W) + vChain([oy - m.H * k, oy], [m.H], ox + W + 14, ox + W);
    out += vChain([oy - m.lh * k, oy - (m.lh - m.rh) * k, oy], [m.rh, m.lh - m.rh], ox - 6, ox);
    return out;
  }
  // side; (ox, oy) = back of the posts at floor level, front to the right
  function chairSide(s, m, ox, oy, upholstery) {
    var k = m.k, D = m.D * k, out = '', st = s.seat, bk = s.back;
    out += rect(ox, oy - m.H * k, m.pt * k, m.H * k, 0.3, OAK);
    out += rect(ox + m.pt * k, oy - m.lh * k, m.spineLen * k, m.rh * k, 0.3, FACE);
    out += rect(ox + D - m.ld * k, oy - m.lh * k, m.ld * k, m.lh * k, 0.3, OAK);
    out += rect(ox + m.railZ * k, oy - m.lh * k, m.rt * k, m.rh * k, 0.15, 'none', DASH);
    if (upholstery) {
      out += seatShape(ox + m.pt * k, oy - m.seatTop * k, st.depth * k, st.thickness * k, m.seatWood ? 0.4 : st.thickness * k / 2, m.seatWood ? OAK : FABRIC);
      out += backShape(ox + m.pt * k, oy - (m.backBottom + bk.height) * k, bk.thickness * k, bk.height * k, m.backWood ? 0.4 : bk.thickness * k / 2, m.backWood ? OAK : FABRIC);
      out += hChain([ox + m.pt * k, ox + (m.pt + st.depth) * k], [st.depth], oy - m.seatTop * k - 4, oy - m.seatTop * k);
      out += hChain([ox + m.pt * k, ox + (m.pt + bk.thickness) * k], [bk.thickness], oy - m.oh * k - 4, oy - m.oh * k);
      out += vChain([oy - m.seatTop * k, oy], [m.seatTop], ox + Math.max(D, (m.pt + st.depth) * k) + 6, ox + D);
      return out;
    }
    out += hChain([ox, ox + D], [m.D], oy - m.H * k - 9, oy - m.H * k);
    out += hChain([ox, ox + m.pt * k, ox + m.railZ * k, ox + (m.railZ + m.rt) * k, ox + D], [m.pt, n2(m.spineLen), m.rt, n2(m.D - m.railZ - m.rt)], oy - m.H * k - 4, oy - m.H * k);
    out += vChain([oy - m.lh * k, oy], [m.lh], ox + D + 6, ox + D);
    return out;
  }
  // plan; mode 'seat' (client: seat outline over the frame) or 'frame'. (ox, oy) = back-left of the frame
  function chairPlan(s, m, ox, oy, mode) {
    var k = m.k, W = m.W * k, cx = ox + W / 2, out = '';
    function pill(x, y, w, h) { var r = Math.min(w, h) / 2; return '<rect x="' + n2(x) + '" y="' + n2(y) + '" width="' + n2(w) + '" height="' + n2(h) + '" rx="' + n2(r) + '" fill="' + OAK + '" stroke="#111" stroke-width="0.3"/>'; }
    var pl = cx - m.postsW * k / 2;
    var frame = pill(pl, oy, m.pw * k, m.pt * k) + pill(pl + (m.pw + m.gap) * k, oy, m.pw * k, m.pt * k) +
      rect(cx - m.rt * k / 2, oy + m.pt * k, m.rt * k, m.spineLen * k, 0.3, FACE) +
      rect(ox + m.lw * k, oy + m.railZ * k, m.railLen * k, m.rt * k, 0.3, FACE) +
      pill(ox, oy + (m.D - m.ld) * k, m.lw * k, m.ld * k) + pill(ox + W - m.lw * k, oy + (m.D - m.ld) * k, m.lw * k, m.ld * k);
    if (mode === 'seat') {
      out += frame + poly2(m.seatPts.map(function (p) { return [ox + p[0] * k, oy + p[1] * k]; }), m.seatWood ? OAK : FABRIC, 0.35, ' fill-opacity="0.85"');
      out += hChain([ox + (m.W - s.seat.backWidth) / 2 * k, ox + (m.W + s.seat.backWidth) / 2 * k], [s.seat.backWidth], oy - 4, oy);
      out += hChain([ox + (m.W - s.seat.frontWidth) / 2 * k, ox + (m.W + s.seat.frontWidth) / 2 * k], [s.seat.frontWidth], oy + m.z1 * k + 5, oy + m.z1 * k);
      out += vChain([oy + m.pt * k, oy + m.z1 * k], [s.seat.depth], ox + Math.max(W, s.seat.frontWidth * k) + 4, ox + W);
      out += text(cx, oy + (m.pt + s.seat.depth / 2) * k, 'seat R' + (s.seat.cornerRadius || 0) + ' corners', 1.7, { anchor: 'middle', fill: '#333' });
      return out;
    }
    out += frame;
    out += hChain([ox, ox + m.lw * k, ox + W / 2 - m.rt * k / 2, ox + W / 2 + m.rt * k / 2, ox + W - m.lw * k, ox + W], [m.lw, n2((m.W - m.rt) / 2 - m.lw), m.rt, n2((m.W - m.rt) / 2 - m.lw), m.lw], oy + m.D * k + 5, oy + m.D * k);
    out += hChain([pl, pl + m.pw * k, pl + (m.pw + m.gap) * k, pl + m.postsW * k], [m.pw, m.gap, m.pw], oy - 4, oy);
    out += vChain([oy, oy + m.pt * k, oy + m.railZ * k, oy + (m.railZ + m.rt) * k, oy + m.D * k], [m.pt, n2(m.spineLen), m.rt, n2(m.D - m.railZ - m.rt)], ox - 5, ox);
    out += vChain([oy, oy + m.D * k], [m.D], ox + W + 5, ox + W);
    return out;
  }
  // upholstery templates: seat and back outlines with sizes (workshop)
  function chairPads(s, m, ox, oy, k) {
    var out = '', st = s.seat, bk = s.back, ww = Math.max(st.frontWidth, st.backWidth);
    var off = (ww - m.W) / 2;
    out += poly2(m.seatPts.map(function (p) { return [ox + (p[0] + off) * k, oy + (p[1] - m.pt) * k]; }), m.seatWood ? OAK : FABRIC, 0.3);
    out += hChain([ox + (ww - st.backWidth) / 2 * k, ox + (ww + st.backWidth) / 2 * k], [st.backWidth], oy - 4, oy);
    out += hChain([ox, ox + ww * k], [st.frontWidth], oy + st.depth * k + 5, oy + st.depth * k) + vChain([oy, oy + st.depth * k], [st.depth], ox + ww * k + 5, ox + ww * k);
    out += text(ox + ww * k / 2, oy + st.depth * k / 2, 'seat, R' + (st.cornerRadius || 0), 1.7, { anchor: 'middle' });
    var bx = ox + ww * k + 14, by = oy;
    out += '<ellipse cx="' + n2(bx + bk.width * k / 2) + '" cy="' + n2(by + bk.height * k / 2) + '" rx="' + n2(bk.width * k / 2) + '" ry="' + n2(bk.height * k / 2) + '" fill="' + (m.backWood ? OAK : FABRIC) + '" stroke="#111" stroke-width="0.3"/>';
    out += hChain([bx, bx + bk.width * k], [bk.width], by - 4, by) + vChain([by, by + bk.height * k], [bk.height], bx + bk.width * k + 5, bx + bk.width * k);
    out += text(bx + bk.width * k / 2, by + bk.height * k / 2, 'back', 1.7, { anchor: 'middle' });
    return out;
  }
  function chairPadNotes(s, m, ox, oy) {
    var st = s.seat, bk = s.back, out = '';
    var wdm = (s.wood || {}).material || 'solid wood';
    if (m.seatWood && m.backWood) return text(ox, oy, 'No upholstery: seat and back are ' + wdm + ', CNC cut to shape, edges eased.', 1.8, { fill: '#444' });
    out += text(ox, oy, (m.seatWood ? 'Seat: ' + wdm + ' (CNC). Back pad: ' : m.backWood ? 'Back: ' + wdm + ' (CNC). Seat pad: ' : 'Each pad: ') + s.upholstery.base.thickness + ' base board (CNC) + ' + s.upholstery.foam.thickness + ' foam + fabric. Seat ' + st.thickness + ', back ' + bk.thickness + ' thick finished.', 1.8, { fill: '#444' });
    out += text(ox, oy + 3.5, 'Fabric about ' + n2(m.fabSeat / 1e6) + ' m² seat + ' + n2(m.fabBack / 1e6) + ' m² back (incl. ' + (s.upholstery.wrap == null ? 50 : s.upholstery.wrap) + ' wrap, ' + (s.upholstery.waste == null ? 15 : s.upholstery.waste) + '% waste).', 1.8, { fill: '#444' });
    return out;
  }
  function chairIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, W = Math.max(m.W, s.seat.frontWidth), D = Math.max(m.D, m.z1), H = m.oh, x0 = (W - m.W) / 2;
    var spanX = (W + D) * c, spanY = H + (W + D) * sn, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + (bw - spanX * sc) / 2 + D * c * sc, cy = by + (bh - spanY * sc) / 2 + H * sc;
    function P(x, y, z) { x += x0; return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    function prism(pts2, y0, y1, fill, top) {          // pts2 = [[x, z]...] plan outline, extruded y0..y1
      var all = []; pts2.forEach(function (p) { all.push(P(p[0], y0, p[1])); all.push(P(p[0], y1, p[1])); });
      return poly2(hull(all), fill, 0.3) + poly2(pts2.map(function (p) { return P(p[0], y1, p[1]); }), top || fill, 0.3);
    }
    function inset(pts, dd) {
      var c0 = pts.reduce(function (a, p) { return [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length]; }, [0, 0]);
      return pts.map(function (p) { var dx = p[0] - c0[0], dy = p[1] - c0[1], L = Math.hypot(dx, dy) || 1; return [c0[0] + dx * (1 - dd / L), c0[1] + dy * (1 - dd / L)]; });
    }
    function cushion(pts2, y0, y1, r) {               // flat cushion in plan, edges rounded r
      var ym = (y0 + y1) / 2, all = [];
      [[0, 0], [0.5, 0], [0.8, r * 0.4], [1, r]].forEach(function (q) {
        inset(pts2, q[1]).forEach(function (p) { all.push(P(p[0], y0 + (y1 - y0) * q[0], p[1])); });
      });
      var top = inset(pts2, r).map(function (p) { return P(p[0], y1, p[1]); });
      return poly2(hull(all), FABRIC_D, 0.3) + '<path d="M' + top.map(function (q) { return n2(q[0]) + ',' + n2(q[1]); }).join(' L') + ' Z" fill="' + FABRIC + '" stroke="none"/>';
    }
    function box(x0b, x1b, y0, y1, z0, z1, fill) { return prism([[x0b, z0], [x1b, z0], [x1b, z1], [x0b, z1]], y0, y1, fill, '#d6b88f'); }
    var out = '', pl = m.W / 2 - m.postsW / 2, st = s.seat, bk = s.back;
    out += box(pl, pl + m.pw, 0, m.H, 0, m.pt, '#c4a378') + box(pl + m.pw + m.gap, pl + m.postsW, 0, m.H, 0, m.pt, '#c4a378');
    // back pad: oval in the x-y plane, in front of the posts
    var bcx = m.W / 2, bcy = m.backBottom + bk.height / 2, rr = bk.thickness / 2, all = [], face = [];
    for (var i = 0; i < 48; i++) {
      var t = i / 48 * 2 * Math.PI, ct = Math.cos(t), stt = Math.sin(t);
      [[0, 0], [0.5, 0], [0.8, rr * 0.4], [1, rr]].forEach(function (q) { all.push(P(bcx + (bk.width / 2 - q[1]) * ct, bcy + (bk.height / 2 - q[1]) * stt, m.pt + bk.thickness * q[0])); });
      face.push(P(bcx + (bk.width / 2 - rr) * ct, bcy + (bk.height / 2 - rr) * stt, m.pt + bk.thickness));
    }
    out += poly2(hull(all), m.backWood ? '#b8956a' : FABRIC_D, 0.3) + '<path d="M' + face.map(function (q) { return n2(q[0]) + ',' + n2(q[1]); }).join(' L') + ' Z" fill="' + (m.backWood ? '#d6b88f' : FABRIC) + '" stroke="none"/>';
    out += box(m.W / 2 - m.rt / 2, m.W / 2 + m.rt / 2, m.lh - m.rh, m.lh, m.pt, m.railZ, '#c4a378');
    out += box(m.lw, m.W - m.lw, m.lh - m.rh, m.lh, m.railZ, m.railZ + m.rt, '#c4a378');
    out += box(0, m.lw, 0, m.lh, m.D - m.ld, m.D, '#c4a378') + box(m.W - m.lw, m.W, 0, m.lh, m.D - m.ld, m.D, '#c4a378');
    out += m.seatWood ? prism(m.seatPts, m.lh, m.seatTop, '#b8956a', '#d6b88f') : cushion(m.seatPts, m.lh, m.seatTop, st.thickness / 2);
    var tS = P(m.W / 2, m.seatTop, m.pt + st.depth * 0.5), tB = P(m.W / 2, bcy, m.pt + bk.thickness), tL = P(m.W - m.lw / 2, m.lh * 0.4, m.D), wc = (s.wood || {}).code;
    out += tag(tS[0], tS[1], m.seatWood ? wc : s.upholstery.fabric.code) + tag(tB[0], tB[1], m.backWood ? wc : s.upholstery.fabric.code) + tag(tL[0] + 5, tL[1], s.frontLegs.code);
    return out;
  }
  // ---- chair style 'arm' (from Michal Raviv dining chairs): upholstered armchair --------------
  // Frame (solid): 4 square legs (back legs raked back and tapering towards the floor) joined by
  // seat rails all round at the top of the legs; an upholstered seat on the rails and an
  // upholstered back over the back of the seat. The arms are one continuous solid band (`arms`),
  // at arm height: from the front of one arm, back along the side, round the back of the chair
  // with radius corners and forward to the other arm, outside the legs and behind the back;
  // a front post under each arm end runs down to the seat rail.
  // Plan coordinates: x across (0..W = outside of the legs), z from the back of the legs (0) to
  // the front (D); the band sits at x -t..0 / W..W+t and z -t..0.
  // upholstery foam comes in 50-180 mm; a plain "<n>mm Foam" name follows the chosen thickness
  function foamSync_(up) { var f = up.foam; f.thickness = Number(f.thickness) || 60; if (!f.material || /^\d+\s*mm Foam$/i.test(f.material)) f.material = f.thickness + 'mm Foam'; }
  function buildArmChair(s) {
    var W = s.width, D = s.depth, H = s.height, lg = s.legs, rl = s.rails, ar = s.arms, st = s.seat, bk = s.back, up = s.upholstery;
    var L = lg.size, lh = lg.height, rh = rl.height, rt = rl.thickness, at = ar.thickness, ah = ar.railHeight, aTop = ar.top, R = ar.cornerRadius == null ? 60 : ar.cornerRadius;
    var seatTop = lh + st.thickness, bt = bk.depth;
    if (seatTop >= H) throw new Error('The seat is higher than the chair');
    if (aTop <= seatTop || aTop > H) throw new Error('The arms must be above the seat and below the top of the back');
    if (bt + 100 > D) throw new Error('The back is too deep for the chair');
    if (R < at) throw new Error('The arm band corner radius must be at least its thickness (' + at + ')');
    var parts = [];
    function part(name, qty, l, w, th, mat, note) { parts.push({ name: name, qty: qty, length: Math.round(l), width: w, thickness: th, code: mat.code, material: mat.material, edge: '', edgeLen: 0, note: note || '' }); }
    part('Front leg', 2, lh, L, L, lg, 'square ' + L);
    var bTop = lg.backTop || L, blankW = Math.ceil((Math.max(bTop, (lg.foot || L) + (lg.rake || 0)) + 10) / 5) * 5;
    part('Back leg (blank)', 2, lh + 20, blankW, L, lg, 'sabre: ' + bTop + ' at the seat curving back ' + (lg.rake || 0) + ' to ' + (lg.foot || L) + ' at the floor; band-saw from the blank');
    part('Seat rail, front/back', 2, W - 2 * L, rh, rt, rl, 'between the legs, top flush with the legs' + (rt === L ? ', faces flush' : '') + '; + tenons');
    part('Seat rail, side', 2, D - 2 * L, rh, rt, rl, 'between the front and back legs; + tenons');
    var setBack = Number(ar.setBack) || 0, aF = D - setBack;
    if (setBack < 0 || aF - ah < R) throw new Error('The arm set back must be between 0 and ' + Math.max(0, D - R - ah) + ' (the post must stay in front of the back corner)');
    var sideLen = aF - ah + at - R, backLen = W + 2 * at - 2 * R, bow = ar.backBow == null ? 10 : ar.backBow;
    part('Arm band, side', 2, sideLen, ah, at, ar, 'corner to the front post (butt joint into the post); top at ' + aTop + ' from the floor');
    part('Arm band, back (blank)', 1, backLen, ah, Math.ceil((at + bow + 5) / 5) * 5, ar, 'curved in plan, bowing out ' + bow + ' between the corners; ' + at + ' finished, behind the upholstered back');
    part('Arm band corner (block)', 2, R + 20, R + 20, ah, ar, 'cut from solid blocks, glued up, then shaped: R' + R + ' outside, ' + at + ' wall');
    part('Arm front post', 2, aTop - (lh - rh), ah, at, ar, 'runs to the top of the arm; ' + (setBack ? 'front ' + setBack + ' back from the front of the front leg; ' : 'flush with the front of the front leg; ') + 'joined to the bottom frame (seat rail), the side band butts into it');
    var M = CNC_MARGIN, bb = up.base; foamSync_(up); var foamT = Number(up.foam.thickness);
    part('Seat base (blank)', 1, W + M, D - bt + M, bb.thickness, bb, 'cut to ' + W + ' x ' + (D - bt));
    part('Back frame (CNC blank)', 1, W + M, H - lh + M, bb.thickness, bb, 'CNC to ' + W + ' x ' + (H - lh) + ', sits on the bottom frame, fixed to the back band');
    parts.push({ name: 'Seat foam', qty: 1, length: W, width: D - bt, thickness: foamT, code: up.foam.code, material: up.foam.material, edge: '', edgeLen: 0, note: '' });
    parts.push({ name: 'Back foam', qty: 1, length: W, width: H - seatTop, thickness: foamT, code: up.foam.code, material: up.foam.material, edge: '', edgeLen: 0, note: 'front, wrapped over the top' });
    var wrap = up.wrap == null ? 50 : up.wrap, waste = 1 + (up.waste == null ? 15 : up.waste) / 100;
    var fabSeat = (W * (D - bt) + 2 * (W + D - bt) * (st.thickness + 2 * wrap)) * waste;
    var fabBack = (2 * W * (H - seatTop) + 2 * (H - seatTop) * bt + W * bt) * waste;
    var totals = totalsOf(parts);
    totals.push({ code: up.fabric.code, material: up.fabric.material, unit: 'm²', amount: (fabSeat + fabBack) / 1e6 });
    totals.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    var den = pickScale(function (k) { return H * k <= 130 && (2 * (W + 2 * at) + D + at) * k + 100 <= 294; });
    return { arm: true, scale: '1:' + den, k: 1 / den, materials: materialsOf([lg, rl, ar, bb, up.foam, up.fabric]), W: W, D: D, H: H, L: L, lh: lh, rh: rh, rt: rt, at: at, ah: ah, aTop: aTop, R: R,
      bTop: bTop, bow: bow, aF: aF, setBack: setBack, seatTop: seatTop, bt: bt, fabSeat: fabSeat, fabBack: fabBack, parts: parts, hardware: [], totals: totals,
      overall: { width: W + 2 * at, depth: D + at, height: H } };
  }
  // the arm band in plan: outer and inner outline (x across, z from the back of the legs)
  function armBand(m, steps) {
    var W = m.W, D = m.D, t = m.at, R = m.R, ri = R - t, N = steps || 10, outer = [], inner = [], bow = m.bow || 0, BN = 12;
    function bowAt(x) { var u = (x - (-t + R)) / ((W + t - R) - (-t + R)); return bow * 4 * u * (1 - u); }   // the back bows out between the corners
    var F = m.aF == null ? D : m.aF;
    outer.push([-t, F]);
    for (var i = 0; i <= N; i++) { var a = Math.PI - Math.PI / 2 * i / N; outer.push([-t + R + R * Math.cos(a), -t + R - R * Math.sin(a)]); }
    for (var bi = 1; bi < BN; bi++) { var xb = -t + R + (W + 2 * t - 2 * R) * bi / BN; outer.push([xb, -t - bowAt(xb)]); }
    for (var j = 0; j <= N; j++) { var b = Math.PI / 2 - Math.PI / 2 * j / N; outer.push([W + t - R + R * Math.cos(b), -t + R - R * Math.sin(b)]); }
    outer.push([W + t, F]);
    inner.push([W, F]);
    for (var q = 0; q <= N; q++) { var c = 0 + Math.PI / 2 * q / N; inner.push([W - ri + ri * Math.cos(c), R - t - ri * Math.sin(c)]); }
    for (var bj = BN - 1; bj >= 1; bj--) { var xi = -t + R + (W + 2 * t - 2 * R) * bj / BN; inner.push([xi, -bowAt(xi)]); }
    for (var r = 0; r <= N; r++) { var e = Math.PI / 2 + Math.PI / 2 * r / N; inner.push([ri + ri * Math.cos(e), R - t - ri * Math.sin(e)]); }
    inner.push([0, F]);
    return outer.concat(inner);
  }
  // front view (frame only when !uph); (ox, oy) = left edge of the frame at floor level
  function armFront(s, m, ox, oy, uph) {
    var k = m.k, W = m.W * k, out = '', at = m.at * k;
    out += rect(ox - at, oy - m.aTop * k, W + 2 * at, m.ah * k, 0.3, '#b8956a');                                   // the band across the back, seen behind
    if (uph) out += '<rect x="' + n2(ox) + '" y="' + n2(oy - m.H * k) + '" width="' + n2(W) + '" height="' + n2((m.H - m.seatTop) * k + 2) + '" rx="' + n2(Math.min(4, 30 * k)) + '" fill="' + FABRIC + '" stroke="#111" stroke-width="0.35"/>';
    out += rect(ox, oy - m.lh * k, m.L * k, m.lh * k, 0.3, OAK) + rect(ox + W - m.L * k, oy - m.lh * k, m.L * k, m.lh * k, 0.3, OAK);
    out += rect(ox + m.L * k, oy - m.lh * k, W - 2 * m.L * k, m.rh * k, 0.3, FACE);
    if (uph) out += seatShape(ox, oy - m.seatTop * k, W, s.seat.thickness * k, Math.min(s.seat.thickness * k / 2, 3));
    [ox - at, ox + W].forEach(function (x) { out += rect(x, oy - m.aTop * k, at, (m.aTop - (m.lh - m.rh)) * k, 0.3, OAK); });
    out += hChain([ox - at, ox, ox + W, ox + W + at], [m.at, m.W, m.at], oy - m.H * k - 5, oy - m.H * k);
    out += hChain([ox, ox + m.L * k, ox + W - m.L * k, ox + W], [m.L, m.W - 2 * m.L, m.L], oy + 5, oy);
    out += vChain([oy - m.H * k, oy - m.aTop * k, oy - m.seatTop * k, oy - m.lh * k, oy - (m.lh - m.rh) * k, oy], [m.H - m.aTop, m.aTop - m.seatTop, s.seat.thickness, m.rh, m.lh - m.rh], ox + W + at + 6, ox + W + at);
    out += vChain([oy - m.H * k, oy], [m.H], ox + W + at + 14, ox + W + at);
    return out;
  }
  // side view; (ox, oy) = back of the legs at floor level, front to the right
  function armSide(s, m, ox, oy, uph) {
    var k = m.k, D = m.D * k, out = '', bt = m.bt * k, L = m.L * k, at = m.at * k, rake = (s.legs.rake || 0) * k, foot = (s.legs.foot || m.L) * k;
    // back leg: sabre - full depth at the seat, both edges curving back and narrowing to the foot
    var bt0 = m.bTop * k, yT = oy - m.lh * k, yC = yT + 0.6 * m.lh * k;
    out += '<path d="M' + n2(ox) + ',' + n2(yT) + ' L' + n2(ox + bt0) + ',' + n2(yT) + ' Q' + n2(ox + bt0) + ',' + n2(yC) + ' ' + n2(ox - rake + foot) + ',' + n2(oy) +
      ' L' + n2(ox - rake) + ',' + n2(oy) + ' Q' + n2(ox) + ',' + n2(yC) + ' ' + n2(ox) + ',' + n2(yT) + ' Z" fill="' + OAK + '" stroke="#111" stroke-width="0.3"/>';
    out += rect(ox + D - L, oy - m.lh * k, L, m.lh * k, 0.3, OAK);                                                                    // front leg
    out += rect(ox + L, oy - m.lh * k, D - 2 * L, m.rh * k, 0.3, FACE);                                                              // side rail
    if (uph) {
      var sb = oy - m.lh * k;
      var rT = Math.min(bt * 0.5, 4), yH = oy - m.H * k;                                                                              // flat front, rounded at the top
      out += '<path d="M' + n2(ox) + ',' + n2(sb) + ' L' + n2(ox) + ',' + n2(yH + rT) + ' Q' + n2(ox) + ',' + n2(yH) + ' ' + n2(ox + rT) + ',' + n2(yH) +
        ' L' + n2(ox + bt - rT) + ',' + n2(yH) + ' Q' + n2(ox + bt) + ',' + n2(yH) + ' ' + n2(ox + bt) + ',' + n2(yH + rT) + ' L' + n2(ox + bt) + ',' + n2(sb) + ' Z" fill="' + FABRIC + '" stroke="#111" stroke-width="0.35"/>';
      out += seatShape(ox + bt, oy - m.seatTop * k, D - bt, s.seat.thickness * k, Math.min(s.seat.thickness * k / 2, 3));
    }
    var aF = m.aF * k;
    out += rect(ox - at, oy - m.aTop * k, aF - m.ah * k + at, m.ah * k, 0.3, OAK) + rect(ox + aF - m.ah * k, oy - m.aTop * k, m.ah * k, (m.aTop - (m.lh - m.rh)) * k, 0.3, OAK);   // arm band (side), front post
    if (m.setBack) out += hChain([ox + aF, ox + D], [m.setBack], oy - m.aTop * k - 4, oy - m.aTop * k);
    out += hChain([ox - at, ox, ox + D], [m.at, m.D], oy - m.H * k - 5, oy - m.H * k);
    out += vChain([oy - m.aTop * k, oy - (m.aTop - m.ah) * k], [m.ah], ox + D + 6, ox + D);
    out += hChain([ox - rake, ox - rake + foot, ox + D - L, ox + D], [s.legs.foot || m.L, Math.round(m.D - m.L + (s.legs.rake || 0) - (s.legs.foot || m.L)), m.L], oy + 5, oy);
    out += hChain([ox, ox + bt0], [m.bTop], yT + 4, yT);
    return out;
  }
  // top view; (ox, oy) = back-left corner of the legs
  function armPlan(s, m, ox, oy) {
    var k = m.k, W = m.W * k, D = m.D * k, out = '', r = (s.seat.cornerRadius || 40) * k;
    out += '<rect x="' + n2(ox) + '" y="' + n2(oy) + '" width="' + n2(W) + '" height="' + n2(D) + '" rx="' + n2(r) + '" fill="' + FABRIC + '" stroke="#111" stroke-width="0.35"/>';
    out += line(ox, oy + m.bt * k, ox + W, oy + m.bt * k, 0.25) + text(ox + W / 2, oy + m.bt * k / 2 + 0.7, 'back', 1.7, { anchor: 'middle', fill: '#333' });
    out += poly2(armBand(m).map(function (p) { return [ox + p[0] * k, oy + p[1] * k]; }), OAK, 0.3);
    out += hChain([ox - m.at * k, ox, ox + W, ox + W + m.at * k], [m.at, m.W, m.at], oy - m.at * k - 5, oy - m.at * k);
    out += vChain([oy - m.at * k, oy, oy + m.bt * k, oy + D], [m.at, m.bt, m.D - m.bt], ox + W + m.at * k + 6, ox + W + m.at * k);
    if (m.bow) out += text(ox + W / 2, oy - (m.at + m.bow) * k - 1.2, 'back bows out ' + m.bow, 1.6, { anchor: 'middle', fill: '#555' });
    out += text(ox - m.at * k + 1, oy - m.at * k + 4.5, 'R' + m.R, 1.7, { fill: '#333' });
    return out;
  }
  // frame plan for the workshop: legs, seat rails and the arm band, dimensioned
  function armFramePlan(s, m, ox, oy) {
    var k = m.k, W = m.W * k, D = m.D * k, L = m.L * k, rt = m.rt * k, at = m.at * k, out = '';
    out += poly2(armBand(m).map(function (p) { return [ox + p[0] * k, oy + p[1] * k]; }), '#e8d9c0', 0.25);
    [[0, 0], [W - L, 0], [0, D - L], [W - L, D - L]].forEach(function (p) { out += rect(ox + p[0], oy + p[1], L, L, 0.3, OAK); });
    out += rect(ox + L, oy + (L - rt) / 2, W - 2 * L, rt, 0.25, FACE) + rect(ox + L, oy + D - L + (L - rt) / 2, W - 2 * L, rt, 0.25, FACE);
    out += rect(ox + (L - rt) / 2, oy + L, rt, D - 2 * L, 0.25, FACE) + rect(ox + W - L + (L - rt) / 2, oy + L, rt, D - 2 * L, 0.25, FACE);
    out += hChain([ox, ox + L, ox + W - L, ox + W], [m.L, m.W - 2 * m.L, m.L], oy - at - 4, oy - at);
    out += vChain([oy - at, oy, oy + L, oy + D - L, oy + D], [m.at, m.L, Math.round(m.D - 2 * m.L), m.L], ox + W + at + 5, ox + W + at);
    out += text(ox + W / 2, oy + D + 4, 'arm band (light) at ' + (m.aTop - m.ah) + '-' + m.aTop + ', R' + m.R + ' corners', 1.7, { anchor: 'middle', fill: '#555' });
    return out;
  }
  function armIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, t = m.at, W = m.W + 2 * t, D = m.D + t, H = m.H;
    var spanX = (W + D) * c, spanY = H + (W + D) * sn, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + (bw - spanX * sc) / 2 + D * c * sc, cy = by + (bh - spanY * sc) / 2 + H * sc;
    function P(x, y, z) { x += t; z += t; return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    function face(q, fill) { return '<polygon points="' + q.map(function (p) { return n2(p[0]) + ',' + n2(p[1]); }).join(' ') + '" fill="' + fill + '" stroke="#111" stroke-width="0.25" stroke-linejoin="round"/>'; }
    // any outline in plan, extruded: the faces turned to the viewer, back to front, then the top
    function prism(pts, y0, y1, side, top) {
      var o = '', fs = [];
      for (var i = 0; i < pts.length; i++) {
        var a = pts[i], b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dz = b[1] - a[1];
        var nx = dz, nz = -dx;                                                           // outward for a clockwise outline (x right, z towards the viewer)
        if (nx + nz <= 0) continue;
        fs.push({ d: a[0] + a[1] + b[0] + b[1], q: [P(a[0], y0, a[1]), P(b[0], y0, b[1]), P(b[0], y1, b[1]), P(a[0], y1, a[1])], f: nx > nz ? side : top === side ? side : side });
      }
      fs.sort(function (p, q) { return p.d - q.d; }).forEach(function (f) { o += face(f.q, f.f); });
      return o + face(pts.map(function (p) { return P(p[0], y1, p[1]); }), top);
    }
    function box(x0, x1, y0, y1, z0, z1, side, top) { return prism([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], y0, y1, side, top || side); }
    var out = '', L = m.L, lh = m.lh, rh = m.rh, rail = lh - rh, a0 = m.aTop - m.ah, band = armBand(m, 8), n = band.length / 2;
    var outer = band.slice(0, n), inner = band.slice(n);
    // upholstery: a box with the chosen edges rounded r (flat where it sits on / against something)
    function soft(x0, x1, y0, y1, z0, z1, r, rnd) {
      var pts = [], lo = [x0, y0, z0], hi = [x1, y1, z1], rl = [rnd.x0, rnd.y0, rnd.z0], rh2 = [rnd.x1, rnd.y1, rnd.z1];
      for (var a = 0; a <= 8; a++) for (var b = 0; b < 16; b++) {
        var th = Math.PI * a / 8, ph = 2 * Math.PI * b / 16, d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)], q = [];
        var flat = [0, 1, 2].map(function (i) { return d[i] < 0 ? !rl[i] : !rh2[i]; }), e = d.map(function (v, i) { return flat[i] ? 0 : v; }), len = Math.hypot(e[0], e[1], e[2]) || 1;
        for (var i = 0; i < 3; i++) q.push(flat[i] ? (d[i] < 0 ? lo[i] : hi[i]) : d[i] < 0 ? lo[i] + r + r * e[i] / len : hi[i] - r + r * e[i] / len);
        pts.push(P(q[0], q[1], q[2]));
      }
      var ti = rnd.x0 ? r : 0, tj = rnd.x1 ? r : 0, tk = rnd.z0 ? r : 0, tl = rnd.z1 ? r : 0;
      var top = [[x0 + ti, z0 + tk], [x1 - tj, z0 + tk], [x1 - tj, z1 - tl], [x0 + ti, z1 - tl]].map(function (p) { return P(p[0], y1, p[1]); });
      var yf = rnd.y1 ? y1 - r : y1, fy0 = rnd.y0 ? y0 + r : y0;
      var front = [[x0 + ti, fy0], [x1 - tj, fy0], [x1 - tj, yf], [x0 + ti, yf]].map(function (p) { return P(p[0], p[1], z1); });
      function patch(q, fill) { return '<path d="M' + q.map(function (v) { return n2(v[0]) + ',' + n2(v[1]); }).join(' L') + ' Z" fill="' + fill + '" stroke="none"/>'; }
      return poly2(hull(pts), FABRIC_D, 0.3) + patch(front, FABRIC) + patch(top, '#ced6b0');
    }
    // the band's right-hand corner (it wraps round in front of the back cushion's right side)
    var ri = m.R - t, rc = [];
    var g0 = Math.acos(Math.min(1, ri / m.R));                       // where the outer curve passes x = W
    for (var ia = 0; ia <= 10; ia++) { var ga = g0 - g0 * ia / 10; rc.push([m.W + t - m.R + m.R * Math.cos(ga), -t + m.R - m.R * Math.sin(ga)]); }
    rc.push([m.W, m.R - t]);                                         // the part beside the back cushion only
    // band split into: the back (with its corners), the left arm, the right arm
    function bandPart(x0, x1, z0, z1) { return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]; }
    var backBand = outer.slice(1, outer.length - 1).concat(inner.slice(1, inner.length - 1));
    out += prism(backBand, a0, m.aTop, '#a5835a', '#c4a378');                                                       // band round the back
    var rake = s.legs.rake || 0, foot = s.legs.foot || L, bTop = m.bTop || L;
    function qb(p0, p1, p2, u) { return (1 - u) * (1 - u) * p0 + 2 * u * (1 - u) * p1 + u * u * p2; }
    function sabre(x0, x1) {                                          // same curves as the side view
      var fr = [], bk = [], o = '';
      for (var i = 0; i <= 12; i++) { var u = i / 12, y = qb(lh, 0.4 * lh, 0, u); fr.push([qb(bTop, bTop, -rake + foot, u), y]); bk.push([qb(0, 0, -rake, u), y]); }
      o += face(fr.map(function (p) { return P(x0, p[1], p[0]); }).concat(fr.slice().reverse().map(function (p) { return P(x1, p[1], p[0]); })), '#c4a378');
      o += face(fr.concat(bk.slice().reverse()).map(function (p) { return P(x1, p[1], p[0]); }), '#a5835a');
      return o;
    }
    out += sabre(0, L) + sabre(m.W - L, m.W);                                                                           // back legs (sabre)
    out += prism(bandPart(-t, 0, m.R - t, m.aF - m.ah), a0, m.aTop, '#a5835a', '#c4a378') + box(-t, 0, rail, m.aTop, m.aF - m.ah, m.aF, '#a5835a', '#c4a378');   // left arm + post (to the top)
    out += box(L, m.W - L, rail, lh, 0, m.rt, '#c4a378') + box(0, L, rail, lh, L, m.D - L, '#c4a378');                // back + left seat rails
    var rb = Math.min(m.bt / 2, ri);
    out += soft(0, m.W, lh, m.H, 0, m.bt, rb, { x0: 1, x1: 1, z0: 1, z1: 1, y1: 1 });                                // upholstered back
    for (var ic = 0; ic < 10; ic++) { var c0 = rc[ic], c1 = rc[ic + 1]; if (c1[1] - c0[1] - (c1[0] - c0[0]) > 0) out += face([P(c0[0], a0, c0[1]), P(c1[0], a0, c1[1]), P(c1[0], m.aTop, c1[1]), P(c0[0], m.aTop, c0[1])], '#b8956a').replace('stroke="#111"', 'stroke="#b8956a"'); }
    out += face(rc.map(function (p) { return P(p[0], m.aTop, p[1]); }), '#d6b88f').replace('stroke="#111"', 'stroke="#d6b88f"');                                                                 // right band corner, in front of it
    out += box(m.W - L, m.W, rail, lh, L, m.D - L, '#c4a378');                                                        // right seat rail
    out += box(0, L, 0, lh, m.D - L, m.D, '#c4a378') + box(L, m.W - L, rail, lh, m.D - m.rt, m.D, '#c4a378') + box(m.W - L, m.W, 0, lh, m.D - L, m.D, '#c4a378');   // front legs + rail
    out += soft(0, m.W, lh, m.seatTop, m.bt, m.D, Math.min((m.seatTop - lh) / 2, 40), { x0: 1, x1: 1, z1: 1, y1: 1 });   // seat: rounded top, flat bottom
    out += prism(bandPart(m.W, m.W + t, m.R - t, m.aF - m.ah), a0, m.aTop, '#b8956a', '#d6b88f') + box(m.W, m.W + t, rail, m.aTop, m.aF - m.ah, m.aF, '#b8956a', '#d6b88f');   // right arm + post
    var tS = P(m.W / 2, m.seatTop, (m.bt + m.D) / 2), tA = P(m.W + t / 2, m.aTop, m.D * 0.6), tL = P(m.W - L / 2, lh * 0.4, m.D);
    out += tag(tS[0], tS[1], s.upholstery.fabric.code) + tag(tA[0] + 5, tA[1] - 2, s.arms.code) + tag(tL[0] + 5, tL[1], s.legs.code);
    return out;
  }
  TEMPLATES.chair = {
    build: buildChair,
    // laid out to fill the sheet: front + side large on the left, top view and 3D stacked on the right
    clientViews: function (s, m) {
      if (m.arm) {
        var ka = m.k, wa = (m.W + 2 * m.at) * ka, oya = 32 + m.H * ka + 8, sxa = 34 + wa + 30, rxa = sxa + (m.D + m.at) * ka + 30;
        return armFront(s, m, 34 + m.at * ka, oya, true) + viewTitle(24, oya + 14, 1, 'FRONT VIEW', m.scale) +
          armSide(s, m, sxa + m.at * ka, oya, true) + viewTitle(sxa - 6, oya + 14, 2, 'SIDE VIEW', m.scale) +
          armPlan(s, m, rxa + m.at * ka, 30 + m.at * ka) + viewTitle(rxa, 30 + (m.D + m.at) * ka + 14, 3, 'TOP VIEW', m.scale) +
          armIso(s, m, rxa - 6, 30 + (m.D + m.at) * ka + 22, 318 - rxa + 6, 210 - (30 + (m.D + m.at) * ka + 22)) + viewTitle(rxa, 222, 4, '3D VIEW', 'not to scale');
      }
      var k = m.k, w = Math.max(m.W, s.seat.frontWidth, s.back.width) * k, ox = 34 + (w - m.W * k) / 2, oy = 32 + m.oh * k + 8;
      var sx = 34 + w + 30, sd = Math.max(m.D, m.pt + s.seat.depth) * k, rx = sx + sd + 24, rw = 318 - rx;
      return chairFront(s, m, ox, oy, true) + viewTitle(24, oy + 14, 1, 'FRONT VIEW', m.scale) +
        chairSide(s, m, sx, oy, true) + viewTitle(sx - 6, oy + 14, 2, 'SIDE VIEW', m.scale) +
        chairPlan(s, m, rx + (rw - w) / 2 + (w - m.W * k) / 2, 30, 'seat') + viewTitle(rx, 30 + sd + 16, 3, 'TOP VIEW', m.scale) +
        chairIso(s, m, rx - 6, 30 + sd + 26, rw + 10, 210 - (30 + sd + 26)) + viewTitle(rx, 222, 4, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      if (m.arm) {
        var kb = m.k, wb = (m.W + 2 * m.at) * kb, oyb = 32 + m.H * kb + 6, sxb = 34 + wb + 30, rxb = sxb + (m.D + m.at) * kb + 30;
        return armFront(s, m, 34 + m.at * kb, oyb, false) + viewTitle(24, oyb + 12, 1, 'FRAME FRONT', m.scale) +
          armSide(s, m, sxb + m.at * kb, oyb, false) + viewTitle(sxb - 6, oyb + 12, 2, 'FRAME SIDE', m.scale) +
          armFramePlan(s, m, rxb + m.at * kb, 92 + m.at * kb) + viewTitle(rxb, 92 + (m.D + m.at) * kb + 14, 3, 'FRAME PLAN', m.scale) +
          text(rxb, 40, 'Seat ' + s.seat.thickness + ' thick: ' + s.upholstery.base.thickness + ' base board + ' + s.upholstery.foam.thickness + ' foam + fabric.', 1.9, { fill: '#333' }) +
          text(rxb, 44.5, 'Back: ' + s.upholstery.base.thickness + ' CNC back frame on the bottom frame, fixed to the back band; foam, fabric.', 1.9, { fill: '#333' }) +
          text(rxb, 49, 'Fabric about ' + n2(m.fabSeat / 1e6) + ' m² seat + ' + n2(m.fabBack / 1e6) + ' m² back per chair.', 1.9, { fill: '#333' }) +
          text(rxb, 53.5, 'Arms: one ' + m.at + ' solid band round the back (R' + m.R + ' corners), front post under each end.', 1.9, { fill: '#333' }) +
          text(rxb, 60, 'Build order:', 1.9, { fill: '#111', weight: 'bold' }) +
          text(rxb, 64, '1. Bottom frame: legs and seat rails (the back legs stop at the frame).', 1.9, { fill: '#333' }) +
          text(rxb, 68, '2. Seat sits on top of the bottom frame.', 1.9, { fill: '#333' }) +
          text(rxb, 72, '3. Arm rests (front posts + side bands) joined to the bottom frame.', 1.9, { fill: '#333' }) +
          text(rxb, 76, '4. Arm rests joined to the back band; upholstered back fixed to it.', 1.9, { fill: '#333' });
      }
      var k = m.k, oy = 30 + m.H * k + 6, sx = 34 + m.W * k + 30, px = sx + m.D * k + 30, pk = 0.1;
      return chairFront(s, m, 34, oy, false) + viewTitle(24, oy + 12, 1, 'FRAME FRONT', m.scale) +
        chairSide(s, m, sx, oy, false) + viewTitle(sx - 6, oy + 12, 2, 'FRAME SIDE', m.scale) +
        chairPlan(s, m, px, 30, 'frame') + viewTitle(px - 6, 30 + m.D * k + 14, 3, 'FRAME PLAN', m.scale) +
        chairPads(s, m, Math.min(px - 8, 206), 30 + m.D * k + 30, pk) + viewTitle(px - 14, 203, 4, 'UPHOLSTERY PADS', '1:10') +
        chairPadNotes(s, m, 24, oy + 22);
    }
  };
  // ================================================================ template: freeform ======
  // Free-form table base (from Begin Interiors coffee table base): an organic sub-base (CNC MDF)
  // on curved blade legs that follow its edge and taper towards the floor. Shapes:
  //  - 'pebble': an egg-like oval, width x length, `egg` = how much fuller one end is;
  //  - 'kidney': the same oval bent sideways by `bow` (concave on the left), so the overall
  //    width is width + bow (e.g. 427 + 88).
  // Each leg: `at` = where its middle sits around the edge (0 = top, 0.25 = right, 0.5 = bottom,
  // 0.75 = left, clockwise), `inset` = from the edge to the leg's outer face, `length` = along
  // the leg (plan). Legs run from the floor to the underside of the sub-base; an optional top
  // sits on the sub-base (thickness 0 = base only).
  function freeOutline(sh, steps) {
    var W = sh.width, L = sh.length, e = sh.egg == null ? 0.12 : sh.egg, bow = sh.type === 'kidney' ? (sh.bow || 0) : 0, N = steps || 180, pts = [];
    if (sh.type === 'kidney') {                    // a bean: a band `width` wide along an arc bowed `bow`, round ends
      var c = L - W, r = W / 2, R = bow ? (c * c / 4 + bow * bow) / (2 * bow) : 1e9, half = Math.asin(Math.min(1, c / 2 / R)), cx0 = -R + bow, M = 60;
      function cen(a) { return [cx0 + R * Math.cos(a), R * Math.sin(a)]; }   // centre line, bulging right (x up to `bow`)
      var outer = [], inner = [];
      for (var q = 0; q <= M; q++) { var a = -half + 2 * half * q / M, cc = cen(a), nx = Math.cos(a), ny = Math.sin(a); outer.push([cc[0] + nx * r, cc[1] + ny * r]); inner.push([cc[0] - nx * r, cc[1] - ny * r]); }
      var capB = [], capT = [], cb = cen(half), ct = cen(-half);
      for (var q2 = 1; q2 < 20; q2++) { var b = half + Math.PI * q2 / 20; capB.push([cb[0] + r * Math.cos(b), cb[1] + r * Math.sin(b)]); var b2 = -half + Math.PI + Math.PI * q2 / 20; capT.push([ct[0] + r * Math.cos(b2), ct[1] + r * Math.sin(b2)]); }
      pts = outer.concat(capB).concat(inner.reverse()).concat(capT);
      var mnX = Math.min.apply(null, pts.map(function (p) { return p[0]; })), mnY = Math.min.apply(null, pts.map(function (p) { return p[1]; }));
      return pts.map(function (p) { return [p[0] - mnX, p[1] - mnY]; });
    }
    for (var i = 0; i < N; i++) {
      var t = -Math.PI / 2 + i / N * 2 * Math.PI, ct = Math.cos(t), st = Math.sin(t);
      var nr = sh.roundness || 2.6, sp = function (v) { return (v < 0 ? -1 : 1) * Math.pow(Math.abs(v), 2 / nr); };   // fuller than an ellipse (superellipse)
      var x = W / 2 * sp(ct) * (1 + e * st), y = L / 2 * sp(st);
      x += bow * (1 - Math.pow(2 * y / L, 2));                     // bend: the middle moves right by `bow`
      pts.push([x, y]);
    }
    var minX = Math.min.apply(null, pts.map(function (p) { return p[0]; })), maxX = Math.max.apply(null, pts.map(function (p) { return p[0]; }));
    var minY = Math.min.apply(null, pts.map(function (p) { return p[1]; })), maxY = Math.max.apply(null, pts.map(function (p) { return p[1]; }));
    var sx = (W + bow) / (maxX - minX), sy = L / (maxY - minY);
    return pts.map(function (p) { return [(p[0] - minX) * sx, (p[1] - minY) * sy]; });
  }
  function freeNormals(pts) {                // inward unit normals (outline runs clockwise on paper)
    return pts.map(function (p, i) {
      var a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
      return [-dy / L, dx / L];
    });
  }
  // a leg's centre line: a shallow arc between the centres of its rounded ends, so the leg is `length` from end to end, parallel to the edge at position `at`, its
  // middle (inset + t/2) in from the edge, bowed `curve` mm towards the edge (it follows the shape)
  function freeLegLine(pts, nrm, leg, t) {
    // where the leg sits: the edge point in direction `at` from the middle of the shape (0 top, 0.25 right, 0.5 bottom, 0.75 left)
    var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
    var mx = (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2, my = (Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2;
    var th = -Math.PI / 2 + (((leg.at % 1) + 1) % 1) * 2 * Math.PI, best = -1, bi = 0;
    pts.forEach(function (p, i) { var dx = p[0] - mx, dy = p[1] - my, d = Math.hypot(dx, dy) || 1, sc = (dx * Math.cos(th) + dy * Math.sin(th)) / d; if (sc > best + 1e-9 || (Math.abs(sc - best) < 1e-9 && d > Math.hypot(pts[bi][0] - mx, pts[bi][1] - my))) { best = sc; bi = i; } });
    var j = bi + 1, E = pts[bi];
    var n = nrm[bi], tx = [-n[1], n[0]], off = leg.inset + t / 2, sag = leg.curve == null ? 25 : leg.curve, out = [];
    for (var q = 0; q <= 24; q++) { var u = q / 12 - 1, x = u * (leg.length - t) / 2, d = sag * u * u; out.push([E[0] + n[0] * (off + d) + tx[0] * x, E[1] + n[1] * (off + d) + tx[1] * x]); }
    return out;
  }
  function bandOf(line, t, shrink) {        // plan of a blade: the centre line +- t/2, ends rounded; shrink 0..1 shortens it about its middle
    var n = line.length, mid = (n - 1) / 2, ln = line;
    if (shrink) { var keep = Math.max(2, Math.round((n - 1) * (1 - shrink) / 2)); ln = line.slice(Math.floor(mid - keep), Math.ceil(mid + keep) + 1); }
    var L = [], R = [];
    ln.forEach(function (p, i) {
      var a = ln[Math.max(0, i - 1)], b = ln[Math.min(ln.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1, nx = -dy / d, ny = dx / d;
      L.push([p[0] + nx * t / 2, p[1] + ny * t / 2]); R.push([p[0] - nx * t / 2, p[1] - ny * t / 2]);
    });
    // round end: from side p, out past the end of the leg (direction `out`), round to the other side
    function cap(p, c, out) { var o = [], u = [(p[0] - c[0]) / (t / 2), (p[1] - c[1]) / (t / 2)]; for (var k = 1; k < 8; k++) { var f = Math.PI * k / 8; o.push([c[0] + t / 2 * (Math.cos(f) * u[0] + Math.sin(f) * out[0]), c[1] + t / 2 * (Math.cos(f) * u[1] + Math.sin(f) * out[1])]); } return o; }
    function dir(a, b) { var dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1; return [dx / d, dy / d]; }
    var e1 = ln[ln.length - 1], e0 = ln[0];
    var end = cap(L[L.length - 1], e1, dir(ln[ln.length - 2], e1)), start = cap(R[0], e0, dir(ln[1], e0));
    return L.concat(end).concat(R.reverse()).concat(start);
  }
  function chordSag(line) {                 // straight length and curve depth of a leg in plan
    var a = line[0], b = line[line.length - 1], c = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = -(b[1] - a[1]) / (c || 1), ny = (b[0] - a[0]) / (c || 1), sag = 0;
    line.forEach(function (p) { sag = Math.max(sag, Math.abs((p[0] - a[0]) * nx + (p[1] - a[1]) * ny)); });
    return { chord: c, sag: sag };
  }
  function buildFreeform(s) {
    var sh = s.shape, sb = s.subBase, lg = s.legs, tp = s.top || {}, H = s.height;
    // a kidney needs its inside dip: none given = a fifth of the band width (the Begin kidney is 88 on 427)
    // the inside edge must not fold over itself: the bend radius stays above 0.6 x the band width
    if (sh.type === 'kidney') {
      var kc = Number(sh.length) - Number(sh.width), kq = 0.6 * Number(sh.width), maxBow = kc / 2 >= kq ? 1e9 : Math.floor(kq - Math.sqrt(kq * kq - kc * kc / 4));
      if (maxBow < 20) throw new Error('Too short for a kidney: make the length at least ' + Math.ceil(Number(sh.width) * 1.9) + ' (about 2.4 x the width looks best)');
      if (!(Number(sh.bow) > 0)) sh.bow = Math.min(Math.round(Number(sh.width) * 0.2), maxBow);
      if (Number(sh.bow) > maxBow) throw new Error('The kidney dip of ' + sh.bow + ' folds the inside edge over: at most ' + maxBow + ' for this length, or make it longer');
    }
    var T = Number(tp.thickness) || 0, St = sb.thickness, legH = H - T - St, t = lg.thickness, taper = lg.taper == null ? 0.2 : lg.taper;
    if (legH <= 50) throw new Error('The height leaves only ' + legH + ' for the legs');
    if (!(sh.width > 100 && sh.length > 100)) throw new Error('The shape needs a width and a length');
    var pts = freeOutline(sh), nrm = freeNormals(pts), W = sh.width + (sh.type === 'kidney' ? (sh.bow || 0) : 0), Lg = sh.length;
    var list = (lg.list || []).slice();
    if (!list.length && lg.clock) {                // the Batten form: clock positions (12 top, 3 right, 6 bottom, 9 left) + lists
      var pick = function (arr, i, d) { arr = typeof arr === 'string' ? arr.split(/[,\s]+/).filter(Boolean).map(Number) : (arr || []); return arr.length ? (arr[i] != null ? arr[i] : arr[arr.length - 1]) : d; };
      var clock = typeof lg.clock === 'string' ? lg.clock.split(/[,\s]+/).filter(Boolean).map(Number) : lg.clock;
      list = clock.map(function (h, i) { return { at: ((h % 12) + 12) % 12 / 12, inset: pick(lg.insets, i, 80), length: pick(lg.lengths, i, 286), curve: pick(lg.curves, i, 25) }; });
    }
    list = list.filter(function (x) { return x && x.length > 0; });
    list.forEach(function (x, i) { if (!(x.length > t)) throw new Error('Leg ' + (i + 1) + ' is shorter than it is thick'); });
    if (!list.length) throw new Error('Add at least one leg');
    var legs = list.map(function (x, i) {
      var line = freeLegLine(pts, nrm, x, t);
      function inside(p) { var c = false; for (var a = 0, b = pts.length - 1; a < pts.length; b = a++) { var pa = pts[a], pb = pts[b]; if ((pa[1] > p[1]) !== (pb[1] > p[1]) && p[0] < (pb[0] - pa[0]) * (p[1] - pa[1]) / (pb[1] - pa[1]) + pa[0]) c = !c; } return c; }
      bandOf(line, t).forEach(function (p) { if (!inside(p)) throw new Error('Leg ' + (i + 1) + ' runs outside the sub-base: shorter, more inset or moved'); });
      return { line: line, band: bandOf(line, t), bottom: bandOf(line, t, Math.min(0.9, taper * x.length / (x.length - t))), cs: chordSag(line), spec: x };
    });
    var parts = [], M = CNC_MARGIN;
    function part(name, qty, l, w, th, mat, note) { parts.push({ name: name, qty: qty, length: Math.round(l), width: Math.round(w), thickness: th, code: mat.code, material: mat.material, edge: '', edgeLen: 0, note: note || '' }); }
    if (T) part('Top (CNC blank)', 1, Lg + M, W + M, T, tp, 'CNC to the ' + sh.type + ' outline, ' + Math.round(W) + ' x ' + Lg + ' (+' + M + ' to clamp)');
    part('Sub-base (CNC blank)', 1, Lg + M, W + M, St, sb, 'CNC to the ' + sh.type + ' outline, ' + Math.round(W) + ' x ' + Lg + ' (+' + M + ' to clamp)');
    legs.forEach(function (x, i) {
      var blankT = Math.ceil((t + x.cs.sag) / 5) * 5;
      part('Leg ' + (i + 1) + ' (CNC blank)', 1, x.cs.chord + t + M, legH + M, blankT, lg, 'curved blade ' + x.spec.length + ' long (plan), ' + t + ' thick, ' + Math.round(x.cs.sag) + ' curve following the edge; tapers to ' + Math.round(x.spec.length * (1 - taper)) + ' at the floor; blank ' + blankT + ' thick (glue up)');
    });
    var den = pickScale(function (k) { return Math.max(W, Lg) * k <= 110 && H * k <= 60; });
    return { scale: '1:' + den, k: 1 / den, materials: materialsOf([T ? tp : null, sb, lg]), W: W, L: Lg, H: H, T: T, St: St, legH: legH, t: t, taper: taper, pts: pts, legs: legs,
      parts: parts, hardware: [], totals: totalsOf(parts), overall: { width: Math.round(W), depth: Lg, height: H } };
  }
  var MDF = '#d8cfbf';
  // plan; mode 'top' (sub-base outline + legs dashed) or 'layout' (legs with sizes)
  function freePlan(s, m, ox, oy, mode) {
    var k = m.k, out = '', pl = function (pp) { return pp.map(function (p) { return [ox + p[0] * k, oy + p[1] * k]; }); };
    out += poly2(pl(m.pts), mode === 'top' ? MDF : '#efebe3', 0.35);
    m.legs.forEach(function (x, i) {
      out += poly2(pl(x.band), mode === 'top' ? 'none' : OAK, mode === 'top' ? 0.2 : 0.3, mode === 'top' ? DASH : '');
      if (mode !== 'top') { var c = x.line[Math.floor(x.line.length / 2)]; out += text(ox + c[0] * k, oy + c[1] * k + 0.7, String(i + 1), 1.8, { anchor: 'middle', weight: 'bold' }); }
    });
    out += hChain([ox, ox + m.W * k], [Math.round(m.W)], oy - 5, oy) + vChain([oy, oy + m.L * k], [m.L], ox + m.W * k + 6, ox + m.W * k);
    if (s.shape.type === 'kidney' && s.shape.bow) out += hChain([ox, ox + s.shape.bow * k, ox + m.W * k], [s.shape.bow, s.shape.width], oy + m.L * k / 2 + 3, oy + m.L * k / 2);
    return out;
  }
  // elevation: dir 'front' looks along y (x across), 'side' looks along x (y across)
  function freeElev(s, m, ox, oy, dir) {
    var k = m.k, out = '', ix = dir === 'front' ? 0 : 1, span = dir === 'front' ? m.W : m.L, top = oy - m.H * k;
    var lo = top + (m.T + m.St) * k;
    var order = m.legs.slice().sort(function (a, b) { var ca = a.line[12][1 - ix], cb = b.line[12][1 - ix]; return ca - cb; });
    order.forEach(function (x) {
      var a = Math.min.apply(null, x.band.map(function (p) { return p[ix]; })), b = Math.max.apply(null, x.band.map(function (p) { return p[ix]; }));
      var c = Math.min.apply(null, x.bottom.map(function (p) { return p[ix]; })), d = Math.max.apply(null, x.bottom.map(function (p) { return p[ix]; }));
      out += poly2([[ox + a * k, lo], [ox + b * k, lo], [ox + d * k, oy], [ox + c * k, oy]], OAK, 0.3);
    });
    out += rect(ox, top + m.T * k, span * k, m.St * k, 0.3, MDF);
    if (m.T) out += rect(ox, top, span * k, m.T * k, 0.3, STONE);
    out += hChain([ox, ox + span * k], [Math.round(span)], top - 5, top);
    var ys = [top], vs = []; if (m.T) { ys.push(top + m.T * k); vs.push(m.T); } ys.push(lo); vs.push(m.St); ys.push(oy); vs.push(m.legH);
    out += vChain(ys, vs, ox + span * k + 5, ox + span * k) + vChain([top, oy], [m.H], ox + span * k + 12, ox + span * k);
    return out;
  }
  function freeIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, W = m.W, D = m.L, H = m.H;
    var spanX = (W + D) * c, spanY = H + (W + D) * sn, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + (bw - spanX * sc) / 2 + D * c * sc, cy = by + (bh - spanY * sc) / 2 + H * sc;
    function P(x, y, z) { return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    var out = '', y0 = m.legH;
    m.legs.slice().sort(function (a, b) { var pa = a.line[12], pb = b.line[12]; return (pa[0] + pa[1]) - (pb[0] + pb[1]); }).forEach(function (x) {
      var pts = x.band.map(function (p) { return P(p[0], y0, p[1]); }).concat(x.bottom.map(function (p) { return P(p[0], 0, p[1]); }));
      out += poly2(hull(pts), '#c4a378', 0.3);
    });
    // a flat slab of any outline (concave too): the edge faces that face the viewer, back to front, then the top
    function slab(pts, y0, y1, side, topFill) {
      var faces = [], o = '';
      for (var i = 0; i < pts.length; i++) {
        var a = pts[i], b = pts[(i + 1) % pts.length], dx = b[0] - a[0], dz = b[1] - a[1];
        if (dz - dx <= 0) continue;                                  // outward normal (dz, -dx) must face +x / +z (the viewer)
        faces.push({ d: a[0] + a[1] + b[0] + b[1], q: [P(a[0], y0, a[1]), P(b[0], y0, b[1]), P(b[0], y1, b[1]), P(a[0], y1, a[1])] });
      }
      faces.sort(function (f, g) { return f.d - g.d; }).forEach(function (f) { o += '<polygon points="' + f.q.map(function (q) { return n2(q[0]) + ',' + n2(q[1]); }).join(' ') + '" fill="' + side + '" stroke="' + side + '" stroke-width="0.2"/>'; });
      var outline = pts.map(function (p) { return P(p[0], y0, p[1]); });
      return o + poly2(pts.map(function (p) { return P(p[0], y1, p[1]); }), topFill, 0.3);
    }
    var topY = m.legH + m.St;
    out += slab(m.pts, m.legH, topY, '#b9ab95', MDF);
    if (m.T) out += slab(m.pts, topY, topY + m.T, '#c6c3bb', STONE);
    var tS = P(W * 0.5, topY + m.T, D * 0.5), tL = P(m.legs[0].line[12][0], m.legH * 0.4, m.legs[0].line[12][1]);
    out += tag(tS[0], tS[1], (m.T ? s.top : s.subBase).code) + tag(tL[0] + 5, tL[1], s.legs.code);
    return out;
  }
  TEMPLATES.freeform = {
    build: buildFreeform,
    clientViews: function (s, m) {
      var k = m.k, w = m.W * k, l = m.L * k, x2 = 30 + w + 30, y1 = 36 + m.H * k, y2 = y1 + 30 + m.H * k, x3 = x2 + Math.max(w, l) + 34;
      return freePlan(s, m, 30, 30, 'top') + viewTitle(24, 30 + l + 14, 1, 'TOP VIEW', m.scale) +
        freeElev(s, m, x2, y1, 'front') + viewTitle(x2, y1 + 12, 2, 'FRONT VIEW', m.scale) +
        freeElev(s, m, x2, y2, 'side') + viewTitle(x2, y2 + 12, 3, 'SIDE VIEW', m.scale) +
        freeIso(s, m, x3, 30, 318 - x3, 130) + viewTitle(x3, 172, 4, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      var k = m.k, w = m.W * k, l = m.L * k, x2 = 30 + w + 34;
      return freePlan(s, m, 30, 30, 'layout') + viewTitle(24, 30 + l + 14, 1, 'LEG LAYOUT (sub-base from below)', m.scale) +
        freeElev(s, m, x2, 30 + m.H * k + 10, 'front') + viewTitle(x2, 30 + m.H * k + 24, 2, 'FRONT VIEW', m.scale) +
        m.legs.map(function (x, i) { return text(x2, 30 + m.H * k + 40 + i * 4, 'Leg ' + (i + 1) + ': ' + x.spec.length + ' long, ' + x.spec.inset + ' in from the edge, ' + m.t + ' thick, ' + Math.round(x.cs.sag) + ' curve, tapers to ' + Math.round(x.spec.length * (1 - m.taper)) + ' at the floor', 1.9, { fill: '#333' }); }).join('') +
        text(x2, 30 + m.H * k + 40 + m.legs.length * 4 + 2, 'Sub-base and legs CNC cut; legs curve to follow the edge.', 1.9, { fill: '#555' });
    }
  };
  // ================================================================ template: parts =========
  // Build from parts (Shane, 28 Nov 2026: "anyone must be able to design any piece of furniture"):
  // the piece is a list of parts, each a solid placed in the piece. Axes: x across (from the left),
  // y up (from the floor), z from the back (0) towards the front.
  // A part: name, shape, mat (material ref), w (x size), h (y size), d (z size), x / y / z of its
  // left / bottom / back corner, plus by shape:
  //   box     board, solid section, rail; corner = plan corner radius (x-z), e.g. a top
  //   taper   square / rectangular leg narrowing to `end` (mm) at its low end along `axis`
  //   round   round or oval section along `axis` (y = upright leg or disc top, x / z = round rail);
  //           `end` > 0 tapers it to that diameter at the low end
  //   cushion upholstery block: top and vertical edges rounded `radius`, sides straight down to a
  //           flat bottom; `cover` = material ref of the fabric (area worked out, +15% waste)
  // cnc: yes adds the CNC clamping margin (+50 on length and width) to the cutting list blank.
  // Views, cutting list, material totals and the costing hand-off are all worked out from the parts.
  var PART_SHAPES = { box: 1, taper: 1, round: 1, cushion: 1, profile: 1 };   // profile: made by the families (not offered in the parts editor)
  // Shane, 28 Nov 2026: a thickness can only be the thickness of a real material ("17mm Oak
  // Veneer" is 17, "Solid Oak - 25mm" is 25). The material's name sets it; anything else is refused.
  function matThick(name) {
    var t = String(name || ''), m = /^\s*(\d+(?:\.\d+)?)\s*mm\b/i.exec(t) || /-\s*(\d+(?:\.\d+)?)\s*mm\s*$/i.exec(t);
    return m ? Number(m[1]) : null;
  }
  // Solid wood is bought at the material's thickness and may be planed thinner (Shane, 28 Dec 2026: "we buy the solid as 25mm
  // and pay for it as 25mm but we plane it down to 23mm"). Boards and veneers stay exactly their own thickness.
  function planeable(name) { return /\bsolid\b/i.test(String(name || '')) && matThick(name) != null; }
  // Stone is chosen by each client and charged separately (Shane, 28 Dec 2026): never in Batten's price. Same rule as isStone_ in index.html.
  function isStone(name) {
    var t = String(name || '').split(' — ')[0];
    return /\b(stone|sandstone|limestone|marble|granite|quartz|quartzite|travertine|terrazzo|onyx|caesarstone|dekton|neolith)\b/i.test(t) && !/melamine|veneer|mdf|laminate|board|paint|glue|adhesive|sealer|polish|fabric|foam/i.test(t);
  }
  function planedTo(m, x) {                              // ", planed to 23 mm" for a material on the drawing, from its parts
    if (!planeable(x.material)) return '';
    var t = matThick(x.material), o = {}; (m.parts || []).forEach(function (p) { if (p.code === x.code && p.thickness > 0 && p.thickness < t - 0.01) o[p.thickness] = 1; });
    var l = Object.keys(o).sort(function (a, b) { return a - b; }), g = {}; (m.parts || []).forEach(function (p) { if (p.code === x.code && p.layers > 1) g[p.thickness] = 1; });
    var lam = Object.keys(g).sort(function (a, b) { return a - b; });
    return (l.length ? ', planed to ' + l.join(' / ') + ' mm' : '') + (lam.length ? ', laminated to ' + lam.join(' / ') + ' mm' : '');
  }
  // Solid wood thicker than the size it is bought in is laminated (Shane, 30 Dec 2026: 46 mm legs in 25 mm oak): as many layers as it
  // takes, glued up and planed down to the thickness typed. Turned parts keep their own rule (a glued blank, see roundBlank_ in index.html).
  var MAX_LAYERS = 8;
  // Foam too (31 Dec 2026, Aya Bench: a 150 seat from the rate card's 50 mm foam), trimmed to the size where it does not come out even.
  function glued(name) { return planeable(name) || (/\bfoam\b/i.test(String(name || '')) && matThick(name) != null); }
  function layersFor(name, th) { var t = matThick(name); return glued(name) && th > t + 0.01 ? Math.ceil(th / t - 1e-9) : 1; }
  function laminate(m) {                                 // marks the parts, says it on the cutting list, counts every layer in the material totals
    (m.parts || []).forEach(function (p) {
      if (p.unit === 'm') return;
      var n = layersFor(p.material, Number(p.thickness)), t = matThick(p.material), of = /\bfoam\b/i.test(p.material || '') && glued(p.material) ? Math.floor(t / Number(p.thickness) + 1e-9) : 1;
      if (of > 1) {                                                       // thin foam: so many out of one slab
        p.share = 1 / of; p.note = of + ' out of one ' + t + ' slab' + (p.note ? '; ' + p.note : '');
        var t1 = (m.totals || []).filter(function (x) { return x.code === p.code && x.unit === 'm²'; })[0]; if (t1) t1.amount -= (1 - p.share) * p.qty * p.length * p.width / 1e6;
      }
      if (n < 2) return; p.layers = n;
      p.note = (planeable(p.material) ? 'laminate ' + n + ' x ' + t + (n * t > p.thickness + 0.01 ? ', plane to ' + p.thickness : '') : n + ' layers of ' + t + ' glued' + (n * t > p.thickness + 0.01 ? ', trimmed to ' + p.thickness : '')) + (p.note ? '; ' + p.note : '');
      var tt = (m.totals || []).filter(function (x) { return x.code === p.code && x.unit === 'm²'; })[0]; if (tt) tt.amount += (n - 1) * p.qty * p.length * p.width / 1e6;
    });
    return m;
  }
  function checkThickness(spec) {
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach(walk); return; }
      var th = Number(o.thickness);
      if (o.material != null && o.thickness != null && o.thickness !== '' && th > 0) {
        var t = matThick(o.material);
        if (t != null && planeable(o.material) && layersFor(o.material, th) > MAX_LAYERS) throw new Error(th + ' mm in ' + o.material + ' would take ' + layersFor(o.material, th) + ' layers glued together. Check the thickness, or pick a thicker size.');
        if (t != null && !planeable(o.material) && Math.abs(t - th) > 0.01) throw new Error(o.material + ' is ' + t + ' mm thick, but its thickness is set to ' + th + '. Pick a ' + th + ' mm material, or use ' + t + '.');
      }
      Object.keys(o).forEach(function (k) { if (k !== 'revisions' && k !== 'parts' && k !== 'extraParts') walk(o[k]); });
    })(spec);
  }
  function partColour(mat) {
    var t = String(mat || '').toLowerCase();
    if (/foam|fabric|leather|cushion|uphol|velvet|boucl/.test(t)) return FABRIC;
    if (/stone|marble|granite|quartz|concrete|terrazzo|ceramic/.test(t)) return STONE;
    if (/brass|gold|bronze/.test(t)) return GOLD;
    if (/steel|metal|iron|alu|chrome|\b(round|square|flat) (bar|tube)\b/.test(t)) return '#a9b0b5';
    if (/glass|mirror/.test(t)) return GLASS;
    if (/mdf|chipboard|melamine/.test(t)) return MDF;
    if (/veneer|ply|board/.test(t)) return VENEER;
    if (/rattan|cane|wicker/.test(t)) return '#e3cf98';
    return OAK;
  }
  function shadeHex(hex, f) {
    var n = parseInt(hex.slice(1), 16);
    function c(v) { return Math.max(0, Math.min(255, Math.round(v * f))); }
    return '#' + ((1 << 24) + (c(n >> 16) << 16) + (c((n >> 8) & 255) << 8) + c(n & 255)).toString(16).slice(1);
  }
  function profileRect(pf) {
    var best = null;
    for (var e = 0; e < pf.length; e++) {
      var a0 = pf[e], a1 = pf[(e + 1) % pf.length], dx = a1[0] - a0[0], dy = a1[1] - a0[1], ln = Math.hypot(dx, dy); if (!ln) continue;
      dx /= ln; dy /= ln; var u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
      pf.forEach(function (v) { var u = v[0] * dx + v[1] * dy, w2 = -v[0] * dy + v[1] * dx; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, w2); v1 = Math.max(v1, w2); });
      var A = (u1 - u0) * (v1 - v0); if (!best || A < best.A) best = { A: A, a: u1 - u0, b: v1 - v0 };
    }
    return best;
  }
  function partsNorm(s) {
    var mats = {};
    (s.materials || []).forEach(function (x) { if (x && String(x.code || '').trim()) mats[String(x.code).trim()] = x; });
    var raw = s.parts || [];
    if (!raw.length) throw new Error('Add at least one part');
    if (raw.length > 150) throw new Error('Too many parts (150 is the most)');
    return raw.map(function (p, i) {
      var q = { n: i + 1, name: String(p.name || ('Part ' + (i + 1))), shape: PART_SHAPES[p.shape] ? p.shape : 'box', code: String(p.mat || '').trim(),
        x: Number(p.x) || 0, y: Number(p.y) || 0, z: Number(p.z) || 0, w: Number(p.w), h: Number(p.h), d: Number(p.d),
        axis: p.axis === 'x' || p.axis === 'z' ? p.axis : 'y', end: Math.max(0, Number(p.end) || 0), corner: Math.max(0, Number(p.corner) || 0),
        radius: Math.max(0, Number(p.radius) || 0), cnc: p.cnc === true || p.cnc === 'yes', cover: String(p.cover || '').trim(), note: String(p.note || ''),
        profile: Array.isArray(p.profile) ? p.profile.map(function (v) { return [Number(v[0]), Number(v[1])]; }) : null,
        cutL: Number(p.cutL) || 0, cutPlus: Number(p.cutPlus) || 0 };
      if (Number(p.coverArea) > 0) q.coverArea = Number(p.coverArea);   // fabric for this part, worked out by its family (m²)
      if (p.hidden) q.hidden = 1;                          // under upholstery: no finish
      if (p.light) q.light = 1;                            // a small batten: a quarter of a part's labour
      if (q.shape === 'profile' && !(q.profile && q.profile.length >= 3)) q.shape = 'box';
      var who = 'Part ' + q.n + ' (' + q.name + ')';
      if (!(q.w > 0 && q.h > 0 && q.d > 0)) throw new Error(who + ': width, height and depth must all be more than 0');
      if (!mats[q.code]) throw new Error(who + ': material ref "' + q.code + '" is not in the materials list');
      if (q.cover && !mats[q.cover]) throw new Error(who + ': cover ref "' + q.cover + '" is not in the materials list');
      q.mat = mats[q.code];
      var mt = matThick(q.mat.material), md = Math.min(q.w, q.h, q.d);
      if (q.shape === 'profile') { var pr0 = profileRect(q.profile), ln0 = [q.w, q.h, q.d][{ x: 0, y: 1, z: 2 }[q.axis]]; md = Math.round(Math.min(ln0, pr0.a, pr0.b) * 10) / 10; }
      if (mt != null && Math.abs(mt - md) > 0.01 && !(glued(q.mat.material) && layersFor(q.mat.material, md) <= MAX_LAYERS)) throw new Error(who + ': it is ' + md + ' thick, but ' + q.mat.material + ' is ' + mt + ' mm. Change the part to ' + mt + ', or give it a ' + md + ' mm material.');
      q.lo = [q.x, q.y, q.z]; q.hi = [q.x + q.w, q.y + q.h, q.z + q.d];
      return q;
    });
  }
  // the solid as two end outlines (3D points) along its axis; a cushion as a cloud of points
  function partSolid(q) {
    if (q.shape === 'cushion') {
      var r = Math.min(q.radius || Math.min(q.h / 2, 40), q.h, q.w / 2, q.d / 2), pts = [], lo = q.lo, hi = q.hi;
      // the seat of an upholstered bench: exact outlines from every side, points on the axes go to both sides
      if (q.coverArea) [-1, 1].forEach(function (sx) { [-1, 1].forEach(function (sz) { for (var a2 = 0; a2 <= 8; a2++) for (var b2 = 0; b2 <= 8; b2++) {
        var t2 = Math.PI / 2 * a2 / 8, p2 = Math.PI / 2 * b2 / 8, X2 = (sx < 0 ? lo[0] + r : hi[0] - r) + sx * r * Math.sin(t2) * Math.cos(p2), Z2 = (sz < 0 ? lo[2] + r : hi[2] - r) + sz * r * Math.sin(t2) * Math.sin(p2);
        pts.push([X2, hi[1] - r + r * Math.cos(t2), Z2]); if (a2 === 8) pts.push([X2, lo[1], Z2]);
      } }); });
      else for (var a = 0; a <= 6; a++) for (var b = 0; b < 16; b++) {
        var th = Math.PI / 2 * a / 6, ph = 2 * Math.PI * b / 16, e = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
        var qq = [e[0] < 0 ? lo[0] + r + r * e[0] : hi[0] - r + r * e[0], hi[1] - r + r * e[1], e[2] < 0 ? lo[2] + r + r * e[2] : hi[2] - r + r * e[2]];
        pts.push(qq); pts.push([qq[0], lo[1], qq[2]]);                 // straight down to the flat bottom
      }
      return { cloud: pts, r: r };
    }
    var ai = { x: 0, y: 1, z: 2 }[q.shape === 'box' ? 'y' : q.axis], ui = ai === 0 ? 2 : 0, vi = ai === 1 ? 2 : 1;
    var cu = (q.lo[ui] + q.hi[ui]) / 2, cv = (q.lo[vi] + q.hi[vi]) / 2, hu = (q.hi[ui] - q.lo[ui]) / 2, hv = (q.hi[vi] - q.lo[vi]) / 2, o2 = [];
    if (q.shape === 'profile') o2 = q.profile.map(function (v) { return [v[0] - cu, v[1] - cv]; });     // the outline, absolute (u, v) in the part's plane
    else if (q.shape === 'round') for (var i = 0; i < 32; i++) { var t = 2 * Math.PI * i / 32; o2.push([hu * Math.cos(t), hv * Math.sin(t)]); }
    else if (q.shape === 'box' && q.corner > 0) {
      var rc = Math.min(q.corner, hu, hv);
      [[hu - rc, hv - rc, 0], [-hu + rc, hv - rc, 1], [-hu + rc, -hv + rc, 2], [hu - rc, -hv + rc, 3]].forEach(function (c) {
        for (var j = 0; j <= 6; j++) { var g = Math.PI / 2 * (c[2] + j / 6); o2.push([c[0] + rc * Math.cos(g), c[1] + rc * Math.sin(g)]); }
      });
    } else o2 = [[hu, hv], [-hu, hv], [-hu, -hv], [hu, -hv]];
    var f0 = (q.shape === 'round' || q.shape === 'taper') && q.end > 0 ? Math.min(1, q.end / (2 * Math.max(hu, hv))) : 1;
    function at(a, f) { return o2.map(function (p) { var v3 = [0, 0, 0]; v3[ai] = a; v3[ui] = cu + p[0] * f; v3[vi] = cv + p[1] * f; return v3; }); }
    return { ai: ai, ui: ui, vi: vi, o2: o2, s0: at(q.lo[ai], f0), s1: at(q.hi[ai], 1) };
  }
  function partPoints(q) { var S = q.solid; return S.cloud || S.s0.concat(S.s1); }
  // cutting list size of one part: L along the grain (longest), W, T; round parts give the blank
  function partCut(q) {
    var ai = { x: 0, y: 1, z: 2 }[q.axis], sz = [q.w, q.h, q.d];
    if (q.shape === 'round') {
      var len = sz[ai], dia = Math.max(sz[(ai + 1) % 3], sz[(ai + 2) % 3]);
      if (len < dia) return { L: dia, W: Math.min(sz[(ai + 1) % 3], sz[(ai + 2) % 3]), T: len, note: 'round Ø' + dia + (sz[(ai + 1) % 3] !== sz[(ai + 2) % 3] ? ' (oval)' : '') };
      return { L: len, W: dia, T: dia, unit: 'm', note: /\b(bar|tube|steel)\b/i.test((q.mat && q.mat.material) || '') && !q.end ? 'Ø' + dia + ', cut to length' : 'turned Ø' + dia + (q.end ? ' tapering to Ø' + q.end : '') };
    }
    if (q.shape === 'profile') {                       // the smallest board it can be cut from (rectangle along one of its edges)
      var best = profileRect(q.profile), d3 = [best.a, best.b, sz[ai]].map(function (v) { return Math.round(v * 10) / 10; }).sort(function (a, b) { return b - a; });
      d3[0] = q.cutL || d3[0] + q.cutPlus;
      return { L: d3[0], W: d3[1], T: d3[2], note: sz[ai] >= Math.max(best.a, best.b) ? '' : 'cut to the outline (side view)' };
    }
    var s3 = sz.slice().sort(function (a, b) { return b - a; });
    if (q.cutL) s3[0] = q.cutL;
    return { L: s3[0], W: s3[1], T: s3[2], note: q.shape === 'taper' && q.end ? 'tapers to ' + q.end + ' at the ' + (q.axis === 'y' ? 'foot' : 'end') : q.corner ? 'R' + q.corner + ' corners' : '' };
  }
  function buildParts(s) {
    var list = partsNorm(s), bb = { lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9] };
    list.forEach(function (q) { q.solid = partSolid(q); for (var i = 0; i < 3; i++) { bb.lo[i] = Math.min(bb.lo[i], q.lo[i]); bb.hi[i] = Math.max(bb.hi[i], q.hi[i]); } });
    var W = bb.hi[0] - bb.lo[0], H = bb.hi[1] - bb.lo[1], D = bb.hi[2] - bb.lo[2];
    // cutting list: identical parts on one line
    var rows = {}, order = [], extras = {}, waste = 1 + (s.fabricWaste == null ? 15 : Number(s.fabricWaste)) / 100;
    list.forEach(function (q) {
      var c = partCut(q), L = c.L, Wd = c.W, note = c.note;
      if (q.cnc) { note = ('CNC to ' + L + ' x ' + Wd + (note ? ', ' + note : '')); L += CNC_MARGIN; Wd += CNC_MARGIN; }
      var key = [q.name, q.code, L, Wd, c.T, note, q.note].join('|');
      if (!rows[key]) { rows[key] = { name: q.name, qty: 0, length: Math.round(L), width: Math.round(Wd), thickness: Math.round(c.T), code: q.code, material: q.mat.material, unit: c.unit, edge: '', edgeLen: 0, nums: [], base: note, extra: q.note }; if (q.light) rows[key].light = 1; if (q.hidden) rows[key].noFinish = true; order.push(key); }
      rows[key].qty++; rows[key].nums.push(q.n);
      if (q.cover && (q.shape === 'cushion' || q.coverArea)) {
        var area = q.coverArea ? q.coverArea * waste : 2 * (q.w * q.d + q.w * q.h + q.d * q.h) * waste / 1e6;
        extras[q.cover] = extras[q.cover] || { code: q.cover, material: null, unit: 'm²', amount: 0 };
        extras[q.cover].amount += area;
      }
    });
    function nums(a) { return a.length === 1 ? '#' + a[0] : '#' + a.join(', #'); }
    var parts = order.map(function (k) {
      var r = rows[k]; r.note = [nums(r.nums), r.base, r.extra].filter(Boolean).join('; ');
      delete r.nums; delete r.base; delete r.extra; return r;
    });
    var matByCode = {}; (s.materials || []).forEach(function (x) { if (x && x.code) matByCode[String(x.code).trim()] = x; });
    var totals = totalsOf(parts);
    Object.keys(extras).forEach(function (c) { var e = extras[c]; e.material = matByCode[c].material; var have = totals.filter(function (t) { return t.code === c; })[0]; if (have) have.amount += e.amount; else totals.push(e); });
    totals.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    var used = {}; list.forEach(function (q) { used[q.code] = 1; if (q.cover) used[q.cover] = 1; });
    var hardware = (s.hardware || []).filter(function (h) { return h && (h.item || h.name); }).map(function (h) { return { code: String(h.code || ''), qty: Number(h.qty) || 1, name: String(h.item || h.name) }; });
    // the largest scale that still leaves (client) a 3D view at least 90 across beside the side or top view and
    // (workshop) room for the part-numbered 3D and the positions table (Shane, 29 Nov: "spacing can be improved")
    var den = pickScale(function (k) {
      var w = W * k, h = H * k, d = D * k, oy = 26 + h, sx = 30 + w + 34, ty = oy + 30;
      if (sx + d > 228 || ty + d + 16 > 214 || w > 124) return false;
      var r1 = Math.min(318 - (sx + d + 22), 205), r2 = Math.min(318 - sx, 214 - ty);
      return Math.max(r1, r2) >= 90;
    });
    return { scale: '1:' + den, k: 1 / den, list: list, bb: bb, W: W, H: H, D: D, parts: parts, totals: totals, hardware: hardware, fam: s._fam || null,
      materials: materialsOf(Object.keys(used).map(function (c) { return matByCode[c]; })),
      overall: { width: Math.round(W), depth: Math.round(D), height: Math.round(H) } };
  }
  // orthographic view: dir 'front' (from the front, x across), 'side' (from the right, front to the
  // right) or 'top' (from above, back at the top); (ox, oy) = left / floor (top view: left / back)
  function partsView(s, m, ox, oy, dir) {
    var k = m.k, lo = m.bb.lo, out = '';
    function pr(p) {
      if (dir === 'front') return [ox + (p[0] - lo[0]) * k, oy - (p[1] - lo[1]) * k];
      if (dir === 'side') return [ox + (p[2] - lo[2]) * k, oy - (p[1] - lo[1]) * k];
      return [ox + (p[0] - lo[0]) * k, oy + (p[2] - lo[2]) * k];
    }
    var ax = dir === 'front' ? 2 : dir === 'side' ? 0 : 1, f = dir === 'front' ? 1 : dir === 'side' ? 0.88 : 1.08;
    m.list.slice().sort(function (a, b) { return (a.lo[ax] + a.hi[ax]) - (b.lo[ax] + b.hi[ax]) || (b.hi[ax] - b.lo[ax]) - (a.hi[ax] - a.lo[ax]); }).forEach(function (q) {
      out += poly2(hull(partPoints(q).map(pr)), shadeHex(partColour(q.mat.material), f), 0.25);
    });
    return out;
  }
  function partsIso(s, m, bx, by, bw, bh, numbers) {
    var c = Math.cos(Math.PI / 6), sn = 0.5, lo = m.bb.lo, W = m.W, D = m.D, H = m.H;
    var spanX = (W + D) * c, spanY = H + (W + D) * sn, sc = Math.min(bw / spanX, bh / spanY);
    var cx = bx + (bw - spanX * sc) / 2 + D * c * sc, cy = by + (bh - spanY * sc) / 2 + H * sc;
    function P(p) { var x = p[0] - lo[0], y = p[1] - lo[1], z = p[2] - lo[2]; return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    function fill(pts, col, stroke) { return '<polygon points="' + pts.map(function (p) { return n2(p[0]) + ',' + n2(p[1]); }).join(' ') + '" fill="' + col + '" stroke="' + (stroke || col) + '" stroke-width="' + (stroke ? 0.25 : 0.1) + '" stroke-linejoin="round"/>'; }
    // draw order: a part behind (or under) another along any axis goes first
    // only parts that overlap on the page need an order (Shane, 29 Nov, Grace Bench: two far-apart parts could
    // each count as "behind" the other along different axes, a loop that put a back rail over a cane panel)
    var L = m.list, n = L.length, after = L.map(function () { return []; }), indeg = L.map(function () { return 0; });
    var box2 = L.map(function (q) { var b0 = [1e9, 1e9, -1e9, -1e9]; partPoints(q).forEach(function (p3) { var p2 = P(p3); b0[0] = Math.min(b0[0], p2[0]); b0[1] = Math.min(b0[1], p2[1]); b0[2] = Math.max(b0[2], p2[0]); b0[3] = Math.max(b0[3], p2[1]); }); return b0; });
    for (var i = 0; i < n; i++) for (var j = i + 1; j < n; j++) {
      var bi = box2[i], bj = box2[j];
      if (bi[2] <= bj[0] + 0.01 || bj[2] <= bi[0] + 0.01 || bi[3] <= bj[1] + 0.01 || bj[3] <= bi[1] + 0.01) continue;
      var A = L[i], B = L[j], first = null;
      for (var a = 0; a < 3 && first === null; a++) { if (A.hi[a] <= B.lo[a] + 0.01) first = i; else if (B.hi[a] <= A.lo[a] + 0.01) first = j; }
      if (first === null) first = (A.lo[0] + A.hi[0] + A.lo[1] + A.hi[1] + A.lo[2] + A.hi[2]) <= (B.lo[0] + B.hi[0] + B.lo[1] + B.hi[1] + B.lo[2] + B.hi[2]) ? i : j;
      var second = first === i ? j : i; after[first].push(second); indeg[second]++;
    }
    var ready = [], seq = [];
    function sum(q) { return q.lo[0] + q.hi[0] + q.lo[1] + q.hi[1] + q.lo[2] + q.hi[2]; }
    for (var r0 = 0; r0 < n; r0++) if (!indeg[r0]) ready.push(r0);
    while (seq.length < n) {
      if (!ready.length) { var left = []; for (var r1 = 0; r1 < n; r1++) if (seq.indexOf(r1) < 0) left.push(r1); left.sort(function (a2, b2) { return sum(L[a2]) - sum(L[b2]); }); ready.push(left[0]); indeg[left[0]] = 0; }
      ready.sort(function (a2, b2) { return sum(L[a2]) - sum(L[b2]); });
      var nx = ready.shift(); if (seq.indexOf(nx) >= 0) continue; seq.push(nx);
      after[nx].forEach(function (t) { if (--indeg[t] === 0) ready.push(t); });
    }
    if (m.isoOrder) seq = L.map(function (q, i) { return i; }).sort(function (a, b) { return m.isoOrder(L[a]) - m.isoOrder(L[b]); });
    var out = '', tags = {};
    seq.forEach(function (idx) {
      var q = L[idx], S = q.solid, base = partColour(q.mat.material), outline = hull(partPoints(q).map(P));
      if (S.cloud) {
        var r = S.r, top = [[q.lo[0] + r, q.lo[2] + r], [q.hi[0] - r, q.lo[2] + r], [q.hi[0] - r, q.hi[2] - r], [q.lo[0] + r, q.hi[2] - r]].map(function (p) { return P([p[0], q.hi[1], p[1]]); });
        var front = [[q.lo[0] + r, q.lo[1]], [q.hi[0] - r, q.lo[1]], [q.hi[0] - r, q.hi[1] - r], [q.lo[0] + r, q.hi[1] - r]].map(function (p) { return P([p[0], p[1], q.hi[2]]); });
        out += poly2(outline, shadeHex(base, 0.88), 0.25) + fill(front, base) + fill(top, shadeHex(base, 1.1));
      } else {
        var o2 = S.o2, N = o2.length, faces = '';
        for (var e = 0; e < N; e++) {
          var p0 = o2[e], p1 = o2[(e + 1) % N], nu = p1[1] - p0[1], nv = -(p1[0] - p0[0]);
          if (nu * (p0[0] + p1[0]) + nv * (p0[1] + p1[1]) < 0) { nu = -nu; nv = -nv; }     // outward
          var nn = [0, 0, 0], len = Math.hypot(nu, nv) || 1; nn[S.ui] = nu / len; nn[S.vi] = nv / len;
          if (nn[0] + nn[1] + nn[2] <= 1e-6) continue;
          var fct = 0.82 * nn[0] * nn[0] + 1.1 * nn[1] * nn[1] + 0.98 * nn[2] * nn[2];
          faces += fill([P(S.s0[e]), P(S.s0[(e + 1) % N]), P(S.s1[(e + 1) % N]), P(S.s1[e])], shadeHex(base, fct));
        }
        var capF = S.ai === 1 ? 1.1 : S.ai === 0 ? 0.82 : 0.98;
        out += poly2(outline, shadeHex(base, 0.9), 0.25) + faces + fill(S.s1.map(P), shadeHex(base, capF)) + poly2(outline, 'none', 0.25);
      }
      if (numbers) { var flat = q.h <= q.w && q.h <= q.d; tags[q.n] = P([(q.lo[0] + q.hi[0]) / 2, flat ? q.hi[1] : (q.lo[1] + q.hi[1]) / 2, flat ? (q.lo[2] + q.hi[2]) / 2 : q.hi[2]]); }
      else { var fr = q.hi[0] + q.hi[2], tc = q.coverArea ? q.cover : q.code; if (!tags[tc] || fr > tags[tc].fr) tags[tc] = { fr: fr, p: P([(q.lo[0] + q.hi[0]) / 2, (q.lo[1] + q.hi[1]) / 2, q.hi[2]]) }; }   // tag the front-most part of each material
    });
    if (!numbers) Object.keys(tags).forEach(function (code) { out += tag(tags[code].p[0] + 4, tags[code].p[1], code); });
    else Object.keys(tags).forEach(function (nn) { var cc = tags[nn]; out += circle(cc[0], cc[1], 1.5, '#fff', 0.15) + text(cc[0], cc[1] + 0.6, nn, 1.6, { anchor: 'middle' }); });
    return out;
  }
  // Shane, 28 Nov: "not enough dimensions". Besides the overall sizes, each view gets chains of
  // the positions that matter, worked out from the parts themselves:
  //   front: along the bottom, where the legs / sides / dividers stand (parts reaching the floor or
  //          most of the height); up the left, the levels of the tops, shelves, aprons, stretchers
  //          (parts spanning a good part of the width);
  //   side:  the same front to back, and up its left the levels of parts spanning most of the depth;
  //   top:   where the legs stand front to back and across, dashed, under the top.
  function edgeChain(lo, hi, edges) {               // sorted edges from lo to hi, near-duplicates dropped
    var e = [lo].concat(edges.filter(function (v) { return v > lo + 0.5 && v < hi - 0.5; })).concat([hi]).sort(function (a, b) { return a - b; }), out = [];
    e.forEach(function (v) { if (!out.length || v - out[out.length - 1] >= 2) out.push(v); else if (v === hi) out[out.length - 1] = hi; });
    return out;
  }
  var CHAIN_K = 0.1;                               // scale of the chain being labelled (too small on paper = no label)
  function chainVals(e) { var v = []; for (var i = 1; i < e.length; i++) { var g = e[i] - e[i - 1]; v.push(g * CHAIN_K < 2.6 ? '' : Math.round(g)); } return v; }
  function partsDims(m, ox, oy, sx, ty, soy) {
    if (soy == null) soy = oy;                     // the side view's floor line (its own when the views are stacked)
    var k = m.k, w = m.W * k, h = m.H * k, d = m.D * k, lo = m.bb.lo, hi = m.bb.hi, L = m.list, out = '';
    CHAIN_K = k;
    function standing(q) { return q.lo[1] <= lo[1] + 5 || (q.hi[1] - q.lo[1]) >= 0.6 * m.H; }
    // front: across
    var ex = []; L.forEach(function (q) { if (standing(q)) ex.push(q.lo[0], q.hi[0]); });
    var cx = edgeChain(lo[0], hi[0], ex);
    if (cx.length > 2) out += hChain(cx.map(function (v) { return ox + (v - lo[0]) * k; }), chainVals(cx), oy + 5, oy);
    // front: levels up the left
    var ey = []; L.forEach(function (q) { if (q.hi[1] - q.lo[1] < 5) return; if ((q.hi[0] - q.lo[0]) >= 0.3 * m.W && !standing(q)) ey.push(q.lo[1], q.hi[1]); else if ((q.hi[0] - q.lo[0]) >= 0.3 * m.W) ey.push(q.hi[1]); });
    var cy = edgeChain(lo[1], hi[1], ey);
    if (cy.length > 2) out += vChain(cy.slice().reverse().map(function (v) { return oy - (v - lo[1]) * k; }), chainVals(cy).reverse(), ox - 6, ox);
    // side: front to back
    var ez = []; L.forEach(function (q) { if (standing(q)) ez.push(q.lo[2], q.hi[2]); });
    var cz = edgeChain(lo[2], hi[2], ez);
    if (cz.length > 2) out += hChain(cz.map(function (v) { return sx + (v - lo[2]) * k; }), chainVals(cz), soy + 5, soy);
    // side: levels of parts spanning most of the depth
    var ey2 = []; L.forEach(function (q) { if (q.hi[1] - q.lo[1] < 5) return; if ((q.hi[2] - q.lo[2]) >= 0.5 * m.D && !standing(q)) ey2.push(q.lo[1], q.hi[1]); });
    var cy2 = edgeChain(lo[1], hi[1], ey2);
    if (cy2.length > 2) out += vChain(cy2.slice().reverse().map(function (v) { return soy - (v - lo[1]) * k; }), chainVals(cy2).reverse(), sx - 6, sx);
    // top: the legs under the top, dashed, with their positions
    var legs = L.filter(function (q) { return q.lo[1] <= lo[1] + 5 && (q.hi[0] - q.lo[0]) < 0.3 * m.W && (q.hi[2] - q.lo[2]) < 0.3 * m.D; });
    legs.forEach(function (q) { out += rect(ox + (q.lo[0] - lo[0]) * k, ty + (q.lo[2] - lo[2]) * k, (q.hi[0] - q.lo[0]) * k, (q.hi[2] - q.lo[2]) * k, 0.2, 'none', DASH); });
    if (legs.length) {
      var lz = []; legs.forEach(function (q) { lz.push(q.lo[2], q.hi[2]); });
      var cz2 = edgeChain(lo[2], hi[2], lz);
      if (cz2.length > 2) out += vChain(cz2.map(function (v) { return ty + (v - lo[2]) * k; }), chainVals(cz2), ox - 6, ox);
      out += text(ox + 1, ty + d + 4, 'dashed: legs under the top', 1.6, { fill: '#555' });
    }
    // overall sizes
    out += hChain([ox, ox + w], [Math.round(m.W)], oy - h - 5, oy - h) + vChain([soy - h, soy], [Math.round(m.H)], sx + d + 6, sx + d) +
      hChain([sx, sx + d], [Math.round(m.D)], soy + 11, soy) + vChain([ty, ty + d], [Math.round(m.D)], ox + w + 6, ox + w);
    return out;
  }
  TEMPLATES.parts = {
    build: buildParts,
    clientViews: function (s, m) {
      var k = m.k, w = m.W * k, h = m.H * k, d = m.D * k, oy = 26 + h, sx = 30 + w + 34, ty = oy + 30, ix = sx + d + 22;
      // a long, low piece (bench, sideboard): front, top and side stacked down the left, evenly spaced, and the
      // 3D in the whole right-hand column (Shane, 29 Nov: "spacing on the drawing can be improved")
      var slack = 196 - (96 + 2 * h + d), cx = 30 + Math.max(w, d) + 34;
      if (m.W >= 2.5 * Math.max(m.H, m.D) && slack >= 0 && 318 - cx >= 100) {
        var gp = slack / 4, fy = 18 + gp + 8 + h, tY = fy + 30 + gp, sy = tY + d + 28 + gp + h;
        return partsView(s, m, 30, fy, 'front') + viewTitle(24, fy + 18, 1, 'FRONT VIEW', m.scale) +
          partsView(s, m, 30, tY, 'top') + viewTitle(24, tY + d + 12, 2, 'TOP VIEW', m.scale) +
          partsView(s, m, 30, sy, 'side') + viewTitle(24, sy + 18, 3, 'SIDE VIEW', m.scale) + partsDims(m, 30, fy, 30, tY, sy) +
          partsIso(s, m, cx, 18, 318 - cx, 196 - 14, false) + viewTitle(cx, 210, 4, '3D VIEW', 'not to scale');
      }
      var out = partsView(s, m, 30, oy, 'front') + viewTitle(24, oy + 18, 1, 'FRONT VIEW', m.scale) +
        partsView(s, m, sx, oy, 'side') + viewTitle(sx, oy + 18, 2, 'SIDE VIEW', m.scale) +
        partsView(s, m, 30, ty, 'top') + viewTitle(24, ty + d + 12, 3, 'TOP VIEW', m.scale) + partsDims(m, 30, oy, sx, ty);
      // 3D: in the larger of the space right of the side view or right of the top view
      var r1 = { x: ix, y: 18, w: 318 - ix, h: 205 }, r2 = { x: 30 + w + 34, y: ty, w: 318 - (30 + w + 34), h: 214 - ty };
      var R = Math.min(r1.w, r1.h) >= Math.min(r2.w, r2.h) ? r1 : r2;
      return out + partsIso(s, m, R.x, R.y, R.w, R.h - 14, false) + viewTitle(R.x, R.y + R.h - 4, 4, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      var k = m.k, w = m.W * k, h = m.H * k, d = m.D * k, oy = 26 + h, sx = 30 + w + 34, ty = oy + 30;
      var out = partsView(s, m, 30, oy, 'front') + viewTitle(24, oy + 18, 1, 'FRONT', m.scale) +
        partsView(s, m, sx, oy, 'side') + viewTitle(sx, oy + 18, 2, 'SIDE (from the right)', m.scale) +
        partsView(s, m, 30, ty, 'top') + viewTitle(24, ty + d + 12, 3, 'TOP', m.scale) + partsDims(m, 30, oy, sx, ty);
      var ix = 30 + w + 34, iw = 228 - ix;                              // beside the top view
      if (iw > 40) out += partsIso(s, m, ix, ty - 4, iw, 200 - ty, true) + viewTitle(ix, 204, 4, '3D, PART NUMBERS', 'not to scale');
      // positions of every part (its left / bottom / back corner)
      var rows = m.list.map(function (q) { return [q.n, q.name.length > 18 ? q.name.slice(0, 17) + '…' : q.name, Math.round(q.w) + '×' + Math.round(q.h) + '×' + Math.round(q.d), Math.round(q.x), Math.round(q.y), Math.round(q.z)]; });
      var maxRows = Math.floor((204 - 26) / 3.2);
      if (rows.length > maxRows) rows = rows.slice(0, maxRows - 1).concat([['…', (m.list.length - maxRows + 1) + ' more', '', '', '', '']]);
      out += text(232, 18, 'PART POSITIONS', 2.4, { weight: 'bold' }) + text(232, 21.5, 'left / bottom / back corner: from the left, the floor, the back', 1.6, { fill: '#555' });
      out += table(232, 26, [{ title: '#', w: 6 }, { title: 'PART', w: 30 }, { title: 'W×H×D', w: 24 }, { title: 'X', w: 10, align: 'end' }, { title: 'Y', w: 10, align: 'end' }, { title: 'Z', w: 10, align: 'end' }], rows, { size: 1.8, rowH: 3.2, zebra: true });
      return out;
    }
  };
  // ================================================================ template: chest =========
  // Chest of drawers with a curved shell (from AZRAA KAZI's Curved Unit, Shane 29 Nov 2026):
  //  - the shell is ONE 23 board kerf-bent at the two top corners (R outside): top and both sides,
  //    the sides running down to the floor as the legs;
  //  - inside: dividers between the columns (centred on the face gaps), a rail between the rows behind
  //    the finger-pull channel, a bottom panel; an open base below, with an optional centre support
  //    panel from the floor to the bottom panel; a back panel;
  //  - drawer faces in line with the shell front (Shane), gaps all round, the outer corners of the
  //    corner faces rounded to follow the shell; no handles: a channel between the rows is the pull;
  //  - drawer boxes on Blum undermount runners (Shane: always, unless specified otherwise): runner length
  //    = the longest standard one that fits (250-600 in 50s), or the one given.
  function buildChest(s) {
    var W = Number(s.width), D = Number(s.depth), H = Number(s.height), sh = s.shell || {}, T = Number(sh.thickness) || 23, R = Number(sh.radius) || 70;
    var cols = Math.max(1, Math.round(Number(s.columns) || 1)), rows = Math.max(1, Math.round(Number(s.rows) || 1));
    var bd = s.board && s.board.material ? s.board : sh, fc = s.faces || sh, fT = Number(fc.thickness) || 23, g = s.faceGap == null ? 2 : Number(s.faceGap), tg = s.topGap == null ? 2 : Number(s.topGap);
    var base = Number(s.baseOpen) || 0, ch = rows > 1 ? (Number(s.channel) || 35) : 0, bk = s.back || {}, B = Number(bk.thickness) || 6, bx = s.drawerBox || {}, bt = Number(bx.thickness) || 17;
    if (!(W > 0 && D > 0 && H > 0)) throw new Error('Width, depth and height must all be more than 0');
    if (R < T + 10) throw new Error('The corner radius must be at least ' + (T + 10) + ' (the shell is ' + T + ' thick)');
    var iw = W - 2 * T, fh = (H - T - tg - base - (rows - 1) * ch) / rows;
    if (fh < 80) throw new Error('The drawer faces are only ' + Math.round(fh) + ' high: fewer rows, less open base or a taller unit');
    var fws = split(iw - (cols + 1) * g, cols);
    if (fws[0] < 150) throw new Error('The drawer faces are only ' + fws[0] + ' wide: fewer columns or a wider unit');
    var faces = [], fx = T + g;
    for (var c = 0; c < cols; c++) { for (var r = 0; r < rows; r++) { var top = H - T - tg - r * (fh + ch); faces.push({ c: c, r: r, x: fx, w: fws[c], top: top, bot: top - fh }); } fx += fws[c] + g; }
    // dividers centred on the gaps between the columns; the column openings between them
    var divX = [], openX = [], left = T;
    for (var c2 = 0; c2 < cols; c2++) {
      var right = c2 < cols - 1 ? faces[(c2 + 1) * rows].x - g / 2 - T / 2 : W - T;
      openX.push([left, right]);
      if (c2 < cols - 1) { divX.push(right); left = right + T; }
    }
    var lowBot = H - T - tg - rows * fh - (rows - 1) * ch, yB = lowBot + (s.bottomAbove == null ? 47.5 : Number(s.bottomAbove));   // bottom panel underside
    var inD = D - fT - B, rl = s.runners || {}, sc = boxGap_(bt, rl.sideGap), boxH = Number(bx.height) || 150;
    var rnf = runnerFor_(rl.item, rl.length, rl.boxLength, inD), runner = rnf.runner, boxL = rnf.boxL;
    if (boxH > fh - 20) throw new Error('The drawer boxes (' + boxH + ' high) are too tall for ' + Math.round(fh) + ' high faces');
    // each box sits on its runner 10 above what is under it (the rail below the row, or the bottom panel for the
    // last row), like the pedestal's (Shane, 15 Dec 2026: the top box was drawn floating, centred on its face)
    var boxRaise = 10, railC = function (r) { return H - T - tg - r * fh - (r - 0.5) * ch; }, boxBot = [];
    for (var rb = 0; rb < rows; rb++) {
      var under = rb < rows - 1 ? railC(rb + 1) + T / 2 : yB + T, over = rb === 0 ? H - T : railC(rb) - T / 2;
      boxBot.push(under + boxRaise);
      if (under + boxRaise + boxH > over - 5) throw new Error('The drawer boxes (' + boxH + ' high) do not fit row ' + (rb + 1) + ': ' + Math.round(over - under) + ' between ' + (rb < rows - 1 ? 'the rails' : 'the bottom panel and the rail above') + ' (they sit ' + boxRaise + ' above it)');
    }
    var parts = [];
    function part(name, qty, l, w, t, mat, edge, edgeLen, note) { parts.push({ name: name, qty: qty, length: Math.round(l * 10) / 10, width: Math.round(w * 10) / 10, thickness: t, code: mat.code, material: mat.material, edge: mat.edging ? edge : '', edgeLen: mat.edging ? edgeLen : 0, note: note || '' }); }
    var shellLen = 2 * (H - R) + (W - 2 * R) + Math.PI * (R - T / 2), bend = Math.PI / 2 * R;
    part('Shell (kerf-bent)', 1, shellLen, D, T, sh, 'both long edges', 2 * shellLen, 'one board: sides ' + Math.round(H - R) + ' + top ' + Math.round(W - 2 * R) + ' flat, kerfed over ' + Math.round(bend) + ' at each top corner (R' + R + ' outside)');
    var dH = H - T - (yB + T);
    if (divX.length) part('Divider', divX.length, dH, D - fT - B, T, bd, 'front', dH * divX.length, 'between the bottom panel and the shell top, centred on the face gaps');
    part('Bottom panel', 1, iw, D - fT - B, T, bd, 'front', iw, yB + ' above the floor (underside)');
    if (rows > 1) { var rl0 = {}; openX.forEach(function (o) { var w0 = Math.round((o[1] - o[0]) * 10) / 10; rl0[w0] = (rl0[w0] || 0) + rows - 1; });
      Object.keys(rl0).sort(function (a, b) { return b - a; }).forEach(function (w0) { part('Rail between rows', rl0[w0], Number(w0), D - fT - B, T, bd, 'front', Number(w0) * rl0[w0], 'behind the finger-pull channel'); }); }
    var support = s.centreSupport === true || s.centreSupport === 'yes';
    if (support) part('Centre support', 1, yB, D - fT - B - 2 * T, T, bd, 'front', yB, 'floor to the bottom panel, set ' + T + ' in front and back');
    part('Back', 1, iw, H - T - yB, B, bk, '', 0, 'between the sides, bottom panel to the top');
    // faces: same size ones on one line
    var fRows = {};
    faces.forEach(function (f) { var k = f.w + 'x' + Math.round(fh * 10) / 10; fRows[k] = fRows[k] || { w: f.w, n: 0 }; fRows[k].n++; });
    Object.keys(fRows).forEach(function (k) { part('Drawer face', fRows[k].n, fRows[k].w, fh, fT, fc, 'all round', fRows[k].n * 2 * (fRows[k].w + fh), 'the outer corner faces: corner rounded R' + (R - T - g) + ' to follow the shell'); });
    var boxes = openX.map(function (o) { return o[1] - o[0] - 2 * sc; }), n = cols * rows;
    var bRows = {}; boxes.forEach(function (w) { bRows[w] = (bRows[w] || 0) + rows; });
    part('Drawer box side', 2 * n, boxL, boxH, bt, bx, 'top', 2 * n * boxL, 'Blum undermount ' + runner + ' (all drawers)');
    Object.keys(bRows).forEach(function (w) {
      w = Number(w); var q = bRows[w];
      part('Drawer box front / back', 2 * q, w - 2 * bt, boxFrontH_(boxH, B > BOX_MAX ? bt : B), bt, bx, 'top', 2 * q * (w - 2 * bt), 'sits on the bottom');
      part('Drawer bottom', q, w - 2 * bt, boxL, B > BOX_MAX ? bt : B, B > BOX_MAX ? bx : bk, '', 0, 'between the sides, ' + BLUM_UNDER + ' up from their underside');
    });
    var hw = [{ code: 'H1', qty: n, name: runnerName_(rl.item, runner) + ' (pair)' }];
    var totals = totalsOf(parts), edging = {};
    parts.forEach(function (p) { if (!p.edgeLen) return; var m0 = [sh, bd, fc, bx].filter(function (x) { return x.code === p.code && x.edging; })[0]; if (m0) { var ec = m0.edgingCode || 'E1'; edging[ec] = edging[ec] || { code: ec, material: m0.edging, unit: 'm', amount: 0 }; edging[ec].amount += p.edgeLen / 1000; } });
    Object.keys(edging).forEach(function (k) { totals.push(edging[k]); });
    totals.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    var den = pickScale(function (k) { return (W + D) * k <= 255 && H * k <= 84 && D * k <= 62; });
    return { scale: '1:' + den, k: 1 / den, materials: materialsOf([sh, bd, fc, bx, bk]), W: W, D: D, H: H, T: T, R: R, cols: cols, rows: rows, g: g, tg: tg, base: base, ch: ch, fh: fh, fT: fT,
      faces: faces, divX: divX, openX: openX, yB: yB, B: B, bt: bt, boxH: boxH, boxBot: boxBot, boxRaise: boxRaise, runner: runner, boxL: boxL, sc: sc, support: support, inD: inD, parts: parts, hardware: hw, totals: totals,
      overall: { width: W, depth: D, height: H } };
  }
  // the shell outline seen from the front (outer then inner), bottom open; (ox, oy) = left at floor
  function chestShell(m, ox, oy, k, N) {
    var W = m.W * k, H = m.H * k, T = m.T * k, R = m.R * k, ri = R - T, o = []; N = N || 10;
    o.push([ox, oy]); o.push([ox, oy - H + R]);
    for (var i = 1; i <= N; i++) { var a = Math.PI - Math.PI / 2 * i / N; o.push([ox + R + R * Math.cos(a), oy - H + R - R * Math.sin(a)]); }
    o.push([ox + W - R, oy - H]);
    for (var j = 1; j <= N; j++) { var b2 = Math.PI / 2 - Math.PI / 2 * j / N; o.push([ox + W - R + R * Math.cos(b2), oy - H + R - R * Math.sin(b2)]); }
    o.push([ox + W, oy]); o.push([ox + W - T, oy]); o.push([ox + W - T, oy - H + R]);
    for (var q = 1; q <= N; q++) { var c3 = Math.PI / 2 * q / N; o.push([ox + W - R + ri * Math.cos(c3), oy - H + R - ri * Math.sin(c3)]); }
    o.push([ox + R, oy - H + T]);
    for (var r = 1; r <= N; r++) { var e = Math.PI / 2 + Math.PI / 2 * r / N; o.push([ox + R + ri * Math.cos(e), oy - H + R - ri * Math.sin(e)]); }
    o.push([ox + T, oy]);
    return o;
  }
  function chestFacePath(m, f, ox, oy, k) {            // a face; the outer corner of a corner face rounded to follow the shell
    var x0 = ox + f.x * k, x1 = ox + (f.x + f.w) * k, y0 = oy - f.top * k, y1 = oy - f.bot * k, rr = Math.max(0, (m.R - m.T - m.g)) * k;
    var tl = f.c === 0 && f.r === 0, tr = f.c === m.cols - 1 && f.r === 0;
    var d = 'M' + n2(x0 + (tl ? rr : 0)) + ',' + n2(y0) + ' L' + n2(x1 - (tr ? rr : 0)) + ',' + n2(y0);
    if (tr) d += ' A' + n2(rr) + ' ' + n2(rr) + ' 0 0 1 ' + n2(x1) + ',' + n2(y0 + rr);
    d += ' L' + n2(x1) + ',' + n2(y1) + ' L' + n2(x0) + ',' + n2(y1) + ' L' + n2(x0) + ',' + n2(y0 + (tl ? rr : 0));
    if (tl) d += ' A' + n2(rr) + ' ' + n2(rr) + ' 0 0 1 ' + n2(x0 + rr) + ',' + n2(y0);
    return d + ' Z';
  }
  function chestFront(s, m, ox, oy, withFaces) {
    var k = m.k, W = m.W * k, H = m.H * k, T = m.T * k, out = '', yB = oy - m.yB * k;
    out += poly2(chestShell(m, ox, oy, k), OAK, 0.35);
    if (!withFaces) {
      out += rect(ox + T, yB - T, (m.W - 2 * m.T) * k, T, 0.3, FACE);                                                         // bottom panel
      m.divX.forEach(function (x) { out += rect(ox + x * k, oy - (m.H - m.T) * k, T, (m.H - m.T - m.yB - m.T) * k, 0.3, FACE); });
      for (var r = 1; r < m.rows; r++) { var ry = oy - (m.H - m.T - m.tg - r * m.fh - (r - 0.5) * m.ch) * k; out += rect(ox + T, ry - T / 2, (m.W - 2 * m.T) * k, T, 0.25, FACE); }
      m.faces.forEach(function (f) {                                                                                       // drawer boxes, dashed, in their openings
        var o = m.openX[f.c], bx0 = ox + (o[0] + m.sc) * k, bw = (o[1] - o[0] - 2 * m.sc) * k, by = oy - (m.boxBot[f.r] + m.boxH) * k;
        out += rect(bx0, by, bw, m.boxH * k, 0.2, 'none', DASH);
      });
    } else {
      m.faces.forEach(function (f) { out += '<path d="' + chestFacePath(m, f, ox, oy, k) + '" fill="#e8d8bb" stroke="#111" stroke-width="0.3"/>'; });
      for (var r2 = 1; r2 < m.rows; r2++) { var cy = oy - (m.H - m.T - m.tg - r2 * m.fh - (r2 - 1) * m.ch) * k; out += rect(ox + T, cy, (m.W - 2 * m.T) * k, m.ch * k, 0.15, '#6e5537'); }   // finger-pull channel
    }
    if (m.support) { var sTop = withFaces ? Math.min(m.yB, m.faces.reduce(function (a, f) { return Math.min(a, f.bot); }, m.H)) : m.yB; if (sTop > 0) out += rect(ox + (m.W / 2 - m.T / 2) * k, oy - sTop * k, T, sTop * k, 0.3, withFaces ? '#8a6a48' : FACE); }   // behind the faces: only the part under them shows
    // dimensions
    out += hChain([ox, ox + W], [m.W], oy - H - 9, oy - H);
    if (withFaces) {
      var xs = [ox, ox + T], vs = [m.T]; m.faces.filter(function (f) { return f.r === 0; }).forEach(function (f) { xs.push(ox + f.x * k); vs.push(m.g); xs.push(ox + (f.x + f.w) * k); vs.push(f.w); });
      xs.push(ox + W - T); vs.push(Math.round((m.W - m.T - (m.faces[m.faces.length - 1].x + m.faces[m.faces.length - 1].w)) * 10) / 10); xs.push(ox + W); vs.push(m.T);
      out += hChain(xs, vs, oy - H - 4, oy - H);
      var ys = [oy - H, oy - H + T, oy - (m.H - m.T - m.tg) * k], yv = [m.T, m.tg];
      for (var r3 = 0; r3 < m.rows; r3++) { var tp = m.H - m.T - m.tg - r3 * (m.fh + m.ch); ys.push(oy - (tp - m.fh) * k); yv.push(Math.round(m.fh * 10) / 10); if (r3 < m.rows - 1) { ys.push(oy - (tp - m.fh - m.ch) * k); yv.push(m.ch); } }
      ys.push(oy); yv.push(Math.round((m.H - m.T - m.tg - m.rows * m.fh - (m.rows - 1) * m.ch) * 10) / 10);
      out += vChain(ys, yv, ox + W + 5, ox + W);
    } else {
      var xs2 = [ox, ox + T], vs2 = [m.T];
      m.openX.forEach(function (o, i) { xs2.push(ox + o[1] * k); vs2.push(Math.round((o[1] - o[0]) * 10) / 10); if (i < m.openX.length - 1) { xs2.push(ox + (o[1] + m.T) * k); vs2.push(m.T); } });
      xs2.push(ox + W); vs2.push(m.T);
      out += hChain(xs2, vs2, oy - H - 4, oy - H);
      out += vChain([oy - H, oy - H + T, yB - T, yB, oy], [m.T, Math.round((m.H - 2 * m.T - m.yB) * 10) / 10, m.T, m.yB], ox + W + 5, ox + W);
    }
    out += vChain([oy - H, oy], [m.H], ox + W + 12, ox + W);
    out += text(ox - 1.5, oy - H + m.R * k * 0.3, 'R' + m.R, 1.6, { anchor: 'end', fill: '#555' }) + text(ox - 1.5, oy - H + m.R * k * 0.3 + 2.2, 'kerfed', 1.6, { anchor: 'end', fill: '#555' });
    return out;
  }
  // side: client = the shell side; workshop = section with drawer boxes, runners, back
  function chestSide(s, m, ox, oy, section) {
    var k = m.k, D = m.D * k, H = m.H * k, out = '', fT = m.fT * k, B = m.B * k;
    if (!section) { out += rect(ox, oy - H, D, H, 0.35, OAK); }
    else {
      out += rect(ox, oy - H, D, m.T * k, 0.3, FACE) + rect(ox, oy - H, B, (m.H - m.yB) * k, 0.3, '#c9b48e');                       // top, back
      out += rect(ox + B, oy - (m.yB + m.T) * k, D - B - fT, m.T * k, 0.3, FACE);                                                    // bottom panel
      m.faces.filter(function (f) { return f.c === 0; }).forEach(function (f) {
        out += rect(ox + D - fT, oy - f.top * k, fT, m.fh * k, 0.3, '#e8d8bb');
        var by = oy - (m.boxBot[f.r] + m.boxH) * k, bx0 = ox + D - fT - m.boxL * k - 2 * k;
        out += rect(bx0, by, m.boxL * k, m.boxH * k, 0.2, 'none', DASH) + line(bx0, by + m.boxH * k + 0.6, bx0 + m.boxL * k, by + m.boxH * k + 0.6, 0.4);
      });
      for (var r = 1; r < m.rows; r++) { var ry = oy - (m.H - m.T - m.tg - r * m.fh - (r - 0.5) * m.ch) * k; out += rect(ox + B, ry - m.T * k / 2, D - B - fT, m.T * k, 0.25, FACE); }
      if (m.support) out += rect(ox + B + m.T * k, oy - m.yB * k, D - B - fT - 2 * m.T * k, m.yB * k, 0.2, FACE);
      out += hChain([ox, ox + B, ox + D - fT - m.boxL * k - 2 * k, ox + D - fT - 2 * k, ox + D - fT, ox + D], [m.B, Math.round(m.D - m.fT - m.B - m.boxL - 2), m.boxL, 2, m.fT], oy + 5, oy);
    }
    out += hChain([ox, ox + D], [m.D], oy - H - 5, oy - H) + vChain([oy - H, oy], [m.H], ox + D + 5, ox + D);
    return out;
  }
  function chestTop(s, m, ox, oy) {
    var k = m.k, W = m.W * k, D = m.D * k, out = '';
    out += '<rect x="' + n2(ox) + '" y="' + n2(oy) + '" width="' + n2(W) + '" height="' + n2(D) + '" fill="' + LIGHT + '" stroke="#111" stroke-width="0.35"/>';
    out += line(ox, oy + D - m.fT * k, ox + W, oy + D - m.fT * k, 0.15, DASH);
    out += hChain([ox, ox + W], [m.W], oy - 4, oy) + vChain([oy, oy + D], [m.D], ox + W + 5, ox + W);
    out += text(ox + W / 2, oy + D / 2 + 0.7, 'shell top, corners R' + m.R + ' (kerfed)', 1.7, { anchor: 'middle', fill: '#555' });
    return out;
  }
  function chestIso(s, m, bx, by, bw, bh) {
    var c = Math.cos(Math.PI / 6), sn = 0.34, W = m.W, D = m.D, H = m.H, out = '';
    var sc = Math.min(bw / ((W + D) * c), bh / ((W + D) * sn + H));
    var cx = bx + (bw - (W + D) * c * sc) / 2 + D * c * sc, cy = by + (bh - ((W + D) * sn + H) * sc) / 2 + H * sc;
    function P(x, y, z) { return [cx + (x * c - z * c) * sc, cy - y * sc + (x * sn + z * sn) * sc]; }
    function poly(pts, fill, sw) { return '<polygon points="' + pts.map(function (p) { return n2(p[0]) + ',' + n2(p[1]); }).join(' ') + '" fill="' + fill + '" stroke="#111" stroke-width="' + (sw || 0.25) + '" stroke-linejoin="round"/>'; }
    // outer surface of the shell: the profile strips that face the viewer, then the front ring and the faces
    var prof = [], N = 24, R = m.R;
    prof.push([0, 0]); prof.push([0, H - R]);
    for (var i = 1; i <= N; i++) { var a = Math.PI - Math.PI / 2 * i / N; prof.push([R + R * Math.cos(a), H - R + R * Math.sin(a)]); }
    prof.push([W - R, H]);
    for (var j = 1; j <= N; j++) { var b2 = Math.PI / 2 - Math.PI / 2 * j / N; prof.push([W - R + R * Math.cos(b2), H - R + R * Math.sin(b2)]); }
    prof.push([W, 0]);
    // seen through the open base, under the drawers: the inside face of the left side (leg) and the centre
    // support as a solid (its front edge and the side facing the viewer); drawn FIRST: the shell's side and the faces drawn after cover what is behind them (15 Dec 2026: drawn after, they showed through the right side)
    if (m.yB > 0) out += poly([P(m.T, 0, 0), P(m.T, m.yB, 0), P(m.T, m.yB, D), P(m.T, 0, D)], '#c4aa82', 0.2);
    if (m.support) {
      var sx0 = W / 2 - m.T / 2, sx1 = W / 2 + m.T / 2, sz0 = m.B + m.T, sz1 = D - m.fT - m.T;
      out += poly([P(sx1, 0, sz0), P(sx1, m.yB, sz0), P(sx1, m.yB, sz1), P(sx1, 0, sz1)], '#c4aa82', 0.2);
      out += poly([P(sx0, 0, sz1), P(sx1, 0, sz1), P(sx1, m.yB, sz1), P(sx0, m.yB, sz1)], '#d8c19c', 0.2);
    }
    // one smooth board (the kerfs are cut on the inside face, so none show): strips shaded from the top's
    // colour to the side's by their angle, no lines between them; outlines only on the silhouette
    function mix(a, b, t) { var o = '#'; for (var i2 = 1; i2 < 7; i2 += 2) { var v = Math.round(parseInt(a.substr(i2, 2), 16) * (1 - t) + parseInt(b.substr(i2, 2), 16) * t); o += (v < 16 ? '0' : '') + v.toString(16); } return o; }
    var vis = [];
    for (var q = 0; q < prof.length - 1; q++) {
      var p0 = prof[q], p1 = prof[q + 1], nx = -(p1[1] - p0[1]), ny = p1[0] - p0[0];   // outward (the profile runs up the left, over the top, down the right)
      if (nx + ny <= 0.001) continue;
      var tt = Math.max(0, Math.min(1, Math.atan2(nx, ny) / (Math.PI / 2))), col = mix('#e6d6b8', '#cdb690', tt);
      out += '<polygon points="' + [P(p0[0], p0[1], 0), P(p1[0], p1[1], 0), P(p1[0], p1[1], D), P(p0[0], p0[1], D)].map(function (pt) { return n2(pt[0]) + ',' + n2(pt[1]); }).join(' ') + '" fill="' + col + '" stroke="' + col + '" stroke-width="0.15" stroke-linejoin="round"/>';
      if (!vis.length) vis.push(p0); vis.push(p1);
    }
    if (vis.length) {
      out += '<polyline points="' + vis.map(function (v) { var pt = P(v[0], v[1], 0); return n2(pt[0]) + ',' + n2(pt[1]); }).join(' ') + '" fill="none" stroke="#111" stroke-width="0.25" stroke-linejoin="round"/>';
      var a0 = P(vis[0][0], vis[0][1], 0), a1 = P(vis[0][0], vis[0][1], D), e0 = P(W, 0, 0), e1 = P(W, 0, D);
      out += line(a0[0], a0[1], a1[0], a1[1], 0.2) + line(e0[0], e0[1], e1[0], e1[1], 0.25);
    }
    var ring = chestShell(m, 0, 0, 1, 24).map(function (p) { return P(p[0], -p[1], D); });
    out += poly(ring, '#d8c19c', 0.3);
    m.faces.forEach(function (f) {
      var rr = m.R - m.T - m.g, tl = f.c === 0 && f.r === 0, tr = f.c === m.cols - 1 && f.r === 0, pts = [];
      pts.push([f.x, f.bot]); pts.push([f.x + f.w, f.bot]);
      if (tr) { for (var t = 0; t <= 6; t++) { var a2 = Math.PI / 2 * t / 6; pts.push([f.x + f.w - rr + rr * Math.cos(a2), f.top - rr + rr * Math.sin(a2)]); } } else pts.push([f.x + f.w, f.top]);
      if (tl) { for (var t2 = 0; t2 <= 6; t2++) { var a3 = Math.PI / 2 + Math.PI / 2 * t2 / 6; pts.push([f.x + rr + rr * Math.cos(a3), f.top - rr + rr * Math.sin(a3)]); } } else pts.push([f.x, f.top]);
      out += poly(pts.map(function (p) { return P(p[0], p[1], D); }), '#e8d8bb', 0.25);
    });
    for (var r = 1; r < m.rows; r++) { var yc = m.H - m.T - m.tg - r * m.fh - (r - 1) * m.ch; out += poly([P(m.T, yc, D), P(m.W - m.T, yc, D), P(m.W - m.T, yc - m.ch, D), P(m.T, yc - m.ch, D)], '#6e5537', 0.15); }
    var tS = P(W * 0.55, H, D * 0.5), tF = P(m.faces[0].x + m.faces[0].w / 2, (m.faces[0].top + m.faces[0].bot) / 2, D);
    out += tag(tS[0], tS[1], (s.shell || {}).code) + tag(tF[0], tF[1], (s.faces || s.shell || {}).code);
    return out;
  }
  TEMPLATES.chest = {
    build: buildChest,
    clientViews: function (s, m) {
      var k = m.k, sx = 24 + m.W * k + 34, ix = 24 + m.W * k + 14;
      return chestFront(s, m, 24, 104, true) + viewTitle(24, 118, 1, 'FRONT VIEW', m.scale) +
        chestSide(s, m, sx, 104, false) + viewTitle(sx, 118, 2, 'SIDE VIEW', m.scale) +
        chestTop(s, m, 24, 142) + viewTitle(24, 212, 3, 'TOP VIEW', m.scale) +
        chestIso(s, m, ix, 126, 318 - ix, 80) + viewTitle(ix, 212, 4, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      var k = m.k, sx = 24 + m.W * k + 34;
      var notes = [
        'Shell: one ' + m.T + ' board, kerf-bent at the two top corners (R' + m.R + ' outside, about ' + Math.round(Math.PI / 2 * m.R) + ' of bend each): kerf the inside face, glue up on a former.',
        'Sides run to the floor (the legs). Dividers centred on the face gaps; a rail between the rows behind the ' + m.ch + ' finger-pull channel.',
        'Drawer faces in line with the shell front, ' + m.g + ' gaps; the outer corners of the corner faces rounded to follow the shell.',
        'Drawers: Blum undermount ' + m.runner + ', boxes ' + m.boxH + ' high and ' + m.boxL + ' long, each box ' + m.boxRaise + ' above the rail or bottom panel under it.' + (m.support ? ' Centre support from the floor to the bottom panel.' : ''),
        boxWords_(m.sc, m.bt),
        'In the frame view the drawer boxes are dashed (faces off); in the side section the heavy line under each box is the runner.'
      ];
      var out = chestFront(s, m, 24, 104, false) + viewTitle(24, 118, 1, 'FRAME (faces off)', m.scale) +
        chestSide(s, m, sx, 104, true) + viewTitle(sx, 118, 2, 'SIDE SECTION', m.scale);
      notes.forEach(function (t, i) { out += wrap(t, 24, 140 + i * 9, 290, 2); });
      return out;
    }
  };
  // ================================================================ families on the parts engine ==
  // Shane, 28 Nov 2026: every design starts from a basic family with plain questions; extra parts
  // and adjustments are made from there. These families turn their answers into parts (drawn by
  // the parts engine); `extraParts` / `extraMaterials` / `hardware` add to them, and "Edit every
  // part" in Batten turns the design into a plain parts design.
  function famMat(o, fallback) { o = o || {}; return { code: String(o.code || fallback), material: o.material || '', colour: o.colour || '', finish: o.finish || '' }; }
  function famNum(v, d) { if (v === null || v === undefined || v === '') return d; v = Number(v); return isFinite(v) ? v : d; }
  function famLegShape(lg) { return lg.type === 'round' ? 'round' : lg.type === 'taper' ? 'taper' : 'box'; }
  // Shelves / bookcase: sides, top, bottom, optional back, dividers, evenly spaced shelves, a plinth or legs
  function famShelves(s) {
    var W = famNum(s.width, 0), H = famNum(s.height, 0), D = famNum(s.depth, 0), bd = s.board || {}, T = famNum(bd.thickness, 18);
    var bk = s.back || {}, bt = famNum(bk.thickness, 0), cols = Math.max(1, Math.round(famNum(s.columns, 1))), n = Math.max(0, Math.round(famNum(s.shelves, 0)));
    var base = s.base || {}, type = base.type || 'plinth', bh = type === 'none' ? 0 : famNum(base.height, 80), mats = [famMat(bd, 'M1')], parts = [], hw = [];
    if (!(W > 0 && H > 0 && D > 0)) throw new Error('Width, height and depth must all be more than 0');
    // the dividers (and the shelves, unless they have their own) can be an inside board of their own (14 Dec 2026)
    var ibo = ownBoardOn_(s, 'innerBoard') ? ownBoardRef_(s, 'innerBoard') : null, Ti = ibo ? famNum(ibo.thickness, T) : T;
    var ih = H - bh - 2 * T, iw = W - 2 * T, colW = (iw - (cols - 1) * Ti) / cols, sd = D - bt;
    if (ih < 100) throw new Error('The unit is too low for its base and boards');
    if (colW < 100) throw new Error('The sections are only ' + Math.round(colW) + ' wide: fewer sections or a wider unit');
    // shelves in their own board (14 Dec 2026): s.shelfBoard with a material; blank = the carcass board
    var sbo = shelfBoardOn_(s) ? shelfBoardRef_(s) : ibo, Ts = sbo ? famNum(sbo.thickness, Ti) : Ti;
    var clear = (ih - n * Ts) / (n + 1);
    if (clear < 80) throw new Error('With ' + n + ' shelves the openings are only ' + Math.round(clear) + ' high');
    var fixed = s.shelvesFixed === 'yes', bc = mats[0].code, sc = bc, ic = bc;
    if (ibo && (cols > 1 || (n && sbo === ibo))) { var im = famMat(ibo, 'M5'); if (!(im.code === bc && im.material === mats[0].material)) { mats.push(im); ic = im.code; } }
    if (sbo && n) { if (sbo === ibo) sc = ic; else { var sm = famMat(sbo, 'M4'); if (!(sm.code === bc && sm.material === mats[0].material)) { mats.push(sm); sc = sm.code; } } }
    function P(name, w, h, d, x, y, z, code, extra) { var p = { name: name, shape: 'box', mat: code, w: w, h: h, d: d, x: x, y: y, z: z }; for (var k in extra || {}) p[k] = extra[k]; parts.push(p); }
    P('Side', T, H - bh, D, 0, bh, 0, bc); P('Side', T, H - bh, D, W - T, bh, 0, bc);
    P('Top', iw, T, D, T, H - T, 0, bc); P('Bottom', iw, T, D, T, bh, 0, bc);
    if (bt > 0) { var bkm = famMat(bk, 'M2'); mats.push(bkm); P('Back', iw, ih, bt, T, bh + T, 0, bkm.code, { note: 'between the sides, top and bottom' }); }
    for (var c = 1; c < cols; c++) P('Divider', Ti, ih, sd, T + c * colW + (c - 1) * Ti, bh + T, bt, ic);
    for (var c2 = 0; c2 < cols; c2++) for (var i = 1; i <= n; i++)
      P('Shelf', fixed ? colW : colW - 2, Ts, fixed ? sd : sd - 10, T + c2 * (colW + Ti) + (fixed ? 0 : 1), bh + T + i * clear + (i - 1) * Ts, bt, sc, { note: fixed ? 'fixed' : pinHoleCount(s) === 1 ? 'removable, on pins at a set height (one hole per pin)' : pinHoleCount(s) ? 'on pins, ' + pinHoleCount(s) + ' holes per pin' : 'adjustable, on pins' });
    if (!fixed && n) hw.push({ code: 'H1', qty: 4 * n * cols, item: 'Shelf pin 5 mm' });
    if (type === 'plinth' && bh > 0) {
      var sb = famNum(base.setBack, 50);
      P('Plinth front', W - 2 * T, bh, T, T, 0, D - sb - T, bc); P('Plinth back', W - 2 * T, bh, T, T, 0, bt, bc);
      P('Plinth side', T, bh, D - sb - 2 * T - bt, T, 0, bt + T, bc); P('Plinth side', T, bh, D - sb - 2 * T - bt, W - 2 * T, 0, bt + T, bc);
    } else if (type === 'legs' && bh > 0) {
      var lg = s.legs || {}, ls = famNum(lg.size, 40), li = famNum(lg.inset, 30), lm = famMat(lg, 'M3'); mats.push(lm);
      [[li, li], [W - li - ls, li], [li, D - li - ls], [W - li - ls, D - li - ls]].forEach(function (q) { P('Leg', ls, bh, ls, q[0], 0, q[1], lm.code, { shape: famLegShape(lg), axis: 'y', end: famNum(lg.end, 0) }); });
    }
    return { materials: mats, parts: parts, hardware: hw };
  }
  // Table / bench / stool: a top on four legs with aprons; optional stretchers and a seat cushion
  function famLegged(s) {
    var W = famNum(s.width, 0), H = famNum(s.height, 0), D = famNum(s.depth, 0), tp = s.top || {}, cane = tp.type === 'cane', tt = cane ? famNum(tp.frameHeight, 60) : famNum(tp.thickness, 30);
    var lg = s.legs || {}, compass = lg.type === 'compass', ls = compass ? (planeable(lg.material) && famNum(lg.thickness, 0) > 0 ? famNum(lg.thickness, 0) : matThick(lg.material) || famNum(lg.size, 23)) : famNum(lg.size, 50), li = famNum(lg.inset, 0), ap = s.apron || {}, ah = compass ? 0 : famNum(ap.height, 0), at = famNum(ap.thickness, 22), asb = famNum(ap.setBack, 10);
    // A-frame legs: `endInset` in from the ends of the seat, `feetIn` the feet in from its front and back edges (they were one figure)
    var fi = compass ? famNum(lg.feetIn, li) : li; if (compass) li = famNum(lg.endInset, li);
    var mats = [famMat(tp, 'M1'), famMat(lg, 'M2')], parts = [], hw = [], lh = H - tt;
    if (!(W > 0 && H > 0 && D > 0)) throw new Error('Width, height and depth must all be more than 0');
    if (lh < 50) throw new Error('The top is thicker than the height allows');
    if (!compass && 2 * (li + ls) >= Math.min(W, D)) throw new Error('The legs touch: smaller legs or less inset');
    function P(name, w, h, d, x, y, z, code, extra) { var p = { name: name, shape: 'box', mat: code, w: w, h: h, d: d, x: x, y: y, z: z }; for (var k in extra || {}) p[k] = extra[k]; parts.push(p); }
    var shape = cane ? 'rect' : (tp.shape || 'rect');
    if (cane) {
      // seat frame (Shane, 29 Nov, Grace Bench): rails on edge round the outside, dividers between the cane panels,
      // the cane 2 below the top; the rail width is the frame material's thickness
      var rw = (planeable(tp.material) && famNum(tp.thickness, 0) > 0 ? famNum(tp.thickness, 0) : matThick(tp.material)) || famNum(tp.thickness, 23), np = Math.max(1, Math.round(famNum(tp.panels, 3))), iw = W - 2 * rw - (np - 1) * rw, cd = D - 2 * rw;
      var pw = typeof tp.panelWidths === 'string' ? tp.panelWidths.split(/[,\s]+/).filter(Boolean).map(Number) : (tp.panelWidths || []).map(Number);
      if (pw.length !== np) pw = split(iw, np);
      else if (Math.abs(pw.reduce(function (a, b) { return a + b; }, 0) - iw) > 1) throw new Error('The rattan panels add up to ' + pw.reduce(function (a, b) { return a + b; }, 0) + ' but ' + Math.round(iw * 10) / 10 + ' fits between the rails (blank = equal)');
      if (pw.some(function (v) { return v < 100; }) || cd < 100) throw new Error('The rattan panels are too small: fewer panels or a bigger seat');
      var dh = Math.min(rw, tt - 2), cm = famMat(tp.cane || { material: 'Rattan' }, 'M2'), mitre = tp.corners !== 'butt', hs = 10;
      if (!cm.material) cm.material = 'Rattan';
      if (!cm.finish) cm.finish = 'none';
      // support rails (AOC1421): square, all round the inside of every panel, 2 below the seat top; the rattan sits on them. The dividers are then as high as the frame
      var rs = famNum(tp.supportSize, 0); if (rs > 0) { dh = tt; hs = 0; }
      if (rs > tt - 2) throw new Error('The support rails are higher than the seat frame');
      if (rs > 0 && (2 * rs >= cd || pw.some(function (v) { return 2 * rs >= v; }))) throw new Error('The support rails fill the whole panel: make them smaller');
      mats.push(cm);
      var lr = { note: mitre ? 'mitred both ends' : '' }, er = mitre ? { cutL: D, note: 'mitred both ends' } : { note: 'between the long rails' };
      P('Seat rail, long', W, tt, rw, 0, lh, 0, mats[0].code, lr); P('Seat rail, long', W, tt, rw, 0, lh, D - rw, mats[0].code, lr);
      P('Seat rail, end', rw, tt, cd, 0, lh, rw, mats[0].code, er); P('Seat rail, end', rw, tt, cd, W - rw, lh, rw, mats[0].code, er);
      var px = rw;
      pw.forEach(function (w0, i) {
        P('Rattan panel', w0, 2, cd, px, rs > 0 ? H - 2 : H - 4, rw, cm.code, { note: rs > 0 ? 'woven rattan, on the support rails' : 'woven rattan, 2 below the top' });
        if (rs > 0) {
          var sn = { note: '2 below the seat top', light: 1 };
          P('Support rail, long', w0, rs, rs, px, H - 2 - rs, rw, mats[0].code, sn); P('Support rail, long', w0, rs, rs, px, H - 2 - rs, D - rw - rs, mats[0].code, sn);
          P('Support rail, short', rs, rs, cd - 2 * rs, px, H - 2 - rs, rw + rs, mats[0].code, sn); P('Support rail, short', rs, rs, cd - 2 * rs, px + w0 - rs, H - 2 - rs, rw + rs, mats[0].code, sn);
        }
        px += w0;
        if (i < np - 1) { P('Seat divider', rw, dh, cd, px, rs > 0 ? lh : H - 2 - dh, rw, mats[0].code, rs > 0 ? { note: 'between the long rails, as high as the frame' } : { cutL: cd + 2 * hs, note: 'housed ' + hs + ' into the long rails, top 2 below the seat top' }); px += rw; }
      });
    }
    else if (shape === 'rect') P('Top', W, tt, D, 0, lh, 0, mats[0].code, { corner: famNum(tp.corner, 0), cnc: famNum(tp.corner, 0) > 0 ? 'yes' : 'no' });
    else P('Top', W, tt, D, 0, lh, 0, mats[0].code, { shape: 'round', axis: 'y', cnc: 'yes' });
    var x0 = li, x1 = W - li - ls, z0 = li, z1 = D - li - ls;
    if (shape !== 'rect') { x0 = W / 2 - (W / 2 - li - ls) * 0.72 - ls / 2; x1 = W - x0 - ls; z0 = D / 2 - (D / 2 - li - ls) * 0.72 - ls / 2; z1 = D - z0 - ls; }   // legs inside the curve
    var cmp = null;
    if (compass) {
      // compass legs (Grace Bench): at each end two boards meet under the middle of the seat, butted on the centre
      // line down to the apex, and splay out to the front and back edges; feet in from the edges by the inset
      var lt = famNum(lg.top, 74), lf = famNum(lg.foot, 30), la = famNum(lg.apex, 60), zc = D / 2, tn = famNum(lg.tenon, 30);
      if (la >= lh - 50) throw new Error('The legs join too low: less below the seat');
      if (fi + lf >= zc - 20) throw new Error('The A-frame legs are too wide at the floor for the depth');
      var front = [[fi, 0], [fi + lf, 0], [zc, lh - la], [zc, lh], [zc - lt, lh]], back = front.map(function (v) { return [D - v[0], v[1]]; }).reverse();
      [li, W - li - ls].forEach(function (lx) {
        var ln = { shape: 'profile', axis: 'x', note: 'feet rounded; + ' + tn + ' tenon at the top', cutPlus: tn };
        P('A-frame leg', ls, lh, zc - fi, lx, 0, fi, mats[1].code, Object.assign({ profile: front }, ln));
        P('A-frame leg', ls, lh, zc - fi, lx, 0, zc, mats[1].code, Object.assign({ profile: back }, ln));
      });
      cmp = { fi: fi, zt: zc - lt / 2, zf: fi + lf / 2, lt: lt, lf: lf, la: la, zc: zc, tn: tn, tt: Math.round(ls / 3) };   // centre line: top middle, foot middle (front leg)
    } else
    [[x0, z0], [x1, z0], [x0, z1], [x1, z1]].forEach(function (q) { P('Leg', ls, lh, ls, q[0], 0, q[1], mats[1].code, { shape: famLegShape(lg), axis: 'y', end: famNum(lg.end, 0) }); });
    var am = null;
    if (ah > 0) {
      am = famMat(ap, 'M3'); if (am.code !== mats[0].code && am.code !== mats[1].code) mats.push(am);
      var ay = lh - ah;
      P('Apron, long', x1 - x0 - ls, ah, at, x0 + ls, ay, z0 + asb, am.code); P('Apron, long', x1 - x0 - ls, ah, at, x0 + ls, ay, z1 + ls - asb - at, am.code);
      P('Apron, short', at, ah, z1 - z0 - ls, x0 + asb, ay, z0 + ls, am.code); P('Apron, short', at, ah, z1 - z0 - ls, x1 + ls - asb - at, ay, z0 + ls, am.code);
      hw.push({ code: 'H1', qty: 2 * Math.max(2, Math.round((W + D) / 300)), item: 'Top fixing button / buttonhole clip' });
    }
    // stretchers: from the apron material (its thickness), else from the leg material; centred on the legs
    var st = s.stretchers || {}, sty = famNum(st.height, 150), sth = Math.max(famNum(st.size, 40), am ? at : ls), stc = am ? am.code : mats[1].code, sw = am ? at : ls, so = (ls - sw) / 2;
    if (sth > ls && !am && !compass) sth = ls;
    if (compass && (st.type || 'none') !== 'none') {
      // two long rails between the end frames, one on each leg's centre line (the leg thickness wide, tenoned into the legs)
      // (Shane, 29 Nov) turned to the leg's angle: the section's long side runs along the leg, square to its faces
      // `down` = where the rail starts, measured down the leg's centre line from the seat (AOC1421: 92); without it, the height from the floor
      if (famNum(st.down, 0) > 0) { sth = famNum(st.size, 50); sty = lh - (famNum(st.down, 0) + sth / 2) * lh / Math.hypot(cmp.zt - cmp.zf, lh) - sth / 2; }
      if (sty < 0) throw new Error('The long rails would go through the floor: start them higher up the leg');
      var yc = sty + sth / 2, zr = cmp.zf + (cmp.zt - cmp.zf) * yc / lh, rwd = ls;
      var uz = cmp.zt - cmp.zf, uy = lh, ul = Math.hypot(uz, uy); uz /= ul; uy /= ul;   // along the front leg, upwards
      var sec = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (t) { return [zr + t[0] * sth / 2 * uz + t[1] * rwd / 2 * uy, yc + t[0] * sth / 2 * uy - t[1] * rwd / 2 * uz]; });
      var zs = sec.map(function (v) { return v[0]; }), ys = sec.map(function (v) { return v[1]; }), z0r = Math.min.apply(null, zs), z1r = Math.max.apply(null, zs), y0r = Math.min.apply(null, ys), y1r = Math.max.apply(null, ys);
      var ang = Math.round(Math.atan2(uy, uz) * 180 / Math.PI * 10) / 10, rn = { shape: 'profile', axis: 'x', note: 'between the end frames; section turned to the leg (' + ang + '° to the floor)' };
      P('Long rail', W - 2 * (li + ls), y1r - y0r, z1r - z0r, li + ls, y0r, z0r, mats[1].code, Object.assign({ profile: sec }, rn));
      P('Long rail', W - 2 * (li + ls), y1r - y0r, z1r - z0r, li + ls, y0r, D - z1r, mats[1].code, Object.assign({ profile: sec.map(function (v) { return [D - v[0], v[1]]; }) }, rn));
      cmp.rails = [zr, D - zr]; cmp.sec = sec; cmp.rwd = rwd; cmp.sty = sty; cmp.sth = sth; cmp.yc = yc; cmp.ang = ang; cmp.along = Math.round((lh - yc) / uy);
    } else if (st.type === 'sides' || st.type === 'H') {
      P('Stretcher, side', sw, sth, z1 - z0 - ls, x0 + so, sty, z0 + ls, stc); P('Stretcher, side', sw, sth, z1 - z0 - ls, x1 + so, sty, z0 + ls, stc);
      if (st.type === 'H') P('Stretcher, middle', x1 - x0 - ls, sth, sw, x0 + ls, sty, (D - sw) / 2, stc);
    } else if (st.type === 'box') {
      P('Stretcher, long', x1 - x0 - ls, sth, sw, x0 + ls, sty, z0 + so, stc); P('Stretcher, long', x1 - x0 - ls, sth, sw, x0 + ls, sty, z1 + so, stc);
      P('Stretcher, side', sw, sth, z1 - z0 - ls, x0 + so, sty, z0 + ls, stc); P('Stretcher, side', sw, sth, z1 - z0 - ls, x1 + so, sty, z0 + ls, stc);
    }
    var info = { compass: cmp, cane: cane ? { rs: rs, rw: rw, fh: tt, np: np, pw: pw, mitre: mitre, hs: hs, dh: dh } : null, W: W, D: D, H: H, lh: lh, tt: tt, li: li, ls: ls };
    var cu = s.cushion || {}, ct = famNum(cu.thickness, 0);
    if (ct > 0) {
      if (!cu.material || /^Foam - \d+\s*mm$/i.test(cu.material)) cu.material = 'Foam - ' + ct + 'mm'; else if (/^\d+\s*mm Foam$/i.test(cu.material)) cu.material = ct + 'mm Foam';   // the foam name follows its thickness
      var fm = famMat(cu, 'M4'), fb = famMat(cu.fabric || {}, 'M5'); mats.push(fm);
      if (fb.material) mats.push(fb);
      P('Seat cushion', W, ct, D, 0, H, 0, fm.code, { shape: 'cushion', radius: Math.min(ct / 2, 30), cover: fb.material ? fb.code : '' });
    }
    return { materials: mats, parts: parts, hardware: hw, info: info };
  }
  // Upholstered bench / daybed (Shane, 31 Dec 2026, Aya Bench AOC2139): a solid wood frame with slats on two support rails, a steel
  // end frame at each end (round bar on the outside of the wooden frame, standing up past it, a cross bar under it), a foam seat,
  // shaped armrests and loose cushions in fabric. `height` = the top of the seat; the frame's height above the floor is worked out.
  // Foam is glued up from the thickness on the rate card (150 = 3 x 50). fabric.by 'client' = their own fabric: measured, never costed.
  var OWN_FABRIC = "Client's own fabric";
  // legs.type 'posts' = round wooden legs standing on the corners of the frame (Harlow, AOC2098), a pair in the middle if wanted; frame.cross 'edge' = rails on
  // edge instead of flat slats; box.material = the seat is a board box with foam over it. show: the seat as the one soft block you see, not the parts inside it.
  function famDaybed(s, show) {
    var W = famNum(s.width, 0), D = famNum(s.depth, 0), Hs = famNum(s.height, 0), fr = s.frame || {}, lg = s.legs || {}, st = famNum((s.seat || {}).thickness, 150), am = s.arms || {}, cu = s.cushions || {};
    var T = planeable(fr.material) && famNum(fr.thickness, 0) > 0 ? famNum(fr.thickness, 0) : matThick(fr.material) || famNum(fr.thickness, 23), fh = famNum(fr.height, 90), top = Hs - st, y0 = top - fh, rs = famNum(fr.railSize, 30), sw = famNum(fr.slatWidth, 50), nm = Math.max(0, Math.round(famNum(fr.slats, 3)));
    var bar = /\b(bar|tube)\b/i.test(lg.material || ''), posts = lg.type === 'posts', edge = fr.cross === 'edge', sq = /square/i.test(lg.material || ''), ls = (bar && Number((/(\d+(?:\.\d+)?)\s*mm/i.exec(lg.material) || [])[1])) || famNum(lg.size, posts ? 50 : 25), lh = famNum(lg.height, 0) || (posts ? Math.round(top + st / 2) : top + 40), li = famNum(lg.inset, 100);
    if (!(W > 0 && D > 0 && Hs > 0)) throw new Error('Length, depth and seat height must all be more than 0');
    if (!(st > 0)) throw new Error('Fill in how thick the seat is');
    if (y0 < (posts ? 20 : ls + 20)) throw new Error('The frame is too close to the floor: a higher seat, or a thinner seat or frame');
    if (2 * T + 100 > Math.min(W, D)) throw new Error('The frame is too small for ' + T + ' mm wood');
    if (!edge && T + rs > fh) throw new Error('The slats and their support rails do not fit in a frame ' + fh + ' high');
    if (lh <= y0) throw new Error('The legs stop below the frame: they must be longer than ' + Math.round(y0));
    if (posts && lh > Hs) throw new Error('The legs stand higher than the seat: ' + Math.round(Hs) + ' at most');
    if (posts && famNum(am.width, 0) > 0) throw new Error('Armrests need the steel legs: wooden legs on the corners would stand inside them');
    if (!posts && 2 * (li + ls) >= W) throw new Error('The legs touch: less in from the ends');
    var bx = s.box || {}, box = famNum(am.width, 0) > 0 || !String(bx.material || '').trim() ? null : { m: Object.assign(famMat(bx, 'M5'), { hidden: 1 }), b: matThick(bx.material) || 16, tf: famNum(bx.topFoam, 60), sf: famNum(bx.sideFoam, 10) };
    var foam = famMat(s.foam || { material: 'Foam - 50mm' }, 'M3'), fb = famMat(s.fabric || {}, 'M4'), mats = [famMat(fr, 'M1'), famMat(lg, 'M2'), foam], parts = [], own = (s.fabric || {}).by === 'client';
    if (own) fb.material = OWN_FABRIC;
    if (fb.material) mats.push(fb);
    if (box) mats.push(box.m);
    var fabric = [];
    function P(name, w, h, d, x, y, z, code, extra) { var p = { name: name, shape: 'box', mat: code, w: w, h: h, d: d, x: x, y: y, z: z }; for (var k in extra || {}) p[k] = extra[k]; parts.push(p); }
    function per(pf) { var a = 0, l = 0; pf.forEach(function (v, i) { var n = pf[(i + 1) % pf.length]; a += v[0] * n[1] - n[0] * v[1]; l += Math.hypot(n[0] - v[0], n[1] - v[1]); }); return [Math.abs(a) / 2, l]; }
    // an upholstered block: an outline run through `len`; its cover = both ends and all the way round
    function pad(name, axis, pf, at, len, note) {
      var us = pf.map(function (v) { return v[0]; }), vs = pf.map(function (v) { return v[1]; }), u0 = Math.min.apply(null, us), v0 = Math.min.apply(null, vs), wu = Math.max.apply(null, us) - u0, hv = Math.max.apply(null, vs) - v0, q = per(pf), ar = (2 * q[0] + q[1] * len) / 1e6, have = fabric.filter(function (f) { return f.name === name; })[0];
      if (have) have.qty++; else fabric.push({ name: name, qty: 1, area: ar });
      var e = { shape: 'profile', axis: axis, profile: pf, cover: fb.material ? fb.code : '', coverArea: ar, note: note };
      if (axis === 'x') P(name, len, hv, wu, at, v0, u0, foam.code, e); else P(name, wu, hv, len, u0, v0, at, foam.code, e);
    }
    // wooden frame: the long sides run through, the ends between them
    P('Frame side, long', W, fh, T, 0, y0, 0, mats[0].code); P('Frame side, long', W, fh, T, 0, y0, D - T, mats[0].code);
    P('Frame end', T, fh, D - 2 * T, 0, y0, T, mats[0].code, { note: 'between the long sides' }); P('Frame end', T, fh, D - 2 * T, W - T, y0, T, mats[0].code, { note: 'between the long sides' });
    var aw = famNum(am.width, 0), ah = famNum(am.height, 355), slats = [];
    if (edge) {
      // rails on edge, as high as the frame: the middle ones a set distance apart (blank = all spaces equal), what is left goes to the two ends
      var cg = fr.crossGap == null || fr.crossGap === '' ? (W - 2 * T - nm * T) / (nm + 1) : famNum(fr.crossGap, 0), x1 = (W - nm * T - (nm - 1) * cg) / 2;
      if (nm > 0 && (cg < 0 || x1 < T)) throw new Error('The cross rails do not fit: fewer of them, or closer together');
      for (var ci = 0; ci < nm; ci++) slats.push([x1 + ci * (T + cg), T, 'Cross rail']);
    } else if (aw > 0) {
      // a slat at each end, a wide one under the front of each armrest (it carries the armrest and the end of the seat), the rest spread equally
      var ww = famNum(fr.wideSlat, 112), eg = fr.endGap == null || fr.endGap === '' ? aw - ww / 2 - T - sw : famNum(fr.endGap, 0), xw = T + sw + eg, left = W - 2 * (xw + ww), gap = (left - nm * sw) / (nm + 1);
      if (eg < 0 || gap < 0) throw new Error('The slats do not fit: fewer or narrower slats');
      slats = [[T, sw, 'Slat'], [xw, ww, 'Slat, wide']]; for (var i = 0; i < nm; i++) slats.push([xw + ww + gap + i * (sw + gap), sw, 'Slat']);
      slats.push([W - xw - ww, ww, 'Slat, wide'], [W - T - sw, sw, 'Slat']);
    } else {
      var ns = nm + 2, g2 = (W - 2 * T - ns * sw) / (ns - 1); if (g2 < 0) throw new Error('The slats do not fit: fewer or narrower slats');
      for (var j = 0; j < ns; j++) slats.push([T + j * (sw + g2), sw, 'Slat']);
    }
    if (edge) slats.forEach(function (q) { P(q[2], T, fh, D - 2 * T, q[0], y0, T, mats[0].code, { note: 'on edge, between the long sides' }); });
    else slats.forEach(function (q) { P(q[2], q[1], T, D - 2 * T, q[0], top - T, T, mats[0].code, { light: 1, note: 'on the support rails, level with the top of the frame' }); });
    if (!edge && rs > 0) [T, D - T - rs].forEach(function (z) { P('Support rail', W - 2 * T, rs, rs, T, top - T - rs, z, mats[0].code, { light: 1, note: 'under the slats, glued and screwed to the long sides' }); });
    // steel end frames: legs on the outside of the wooden frame, the cross bar between them right under it
    // or round wooden legs: their centre on the corner of the frame, the corner let into a cut-out; the middle pair with its inside level with the long side's
    var midOut = Math.max(0, ls / 2 - T), mid = posts && lg.middle === 'yes';
    if (posts) {
      var shp = bar && sq ? 'box' : 'round', nl = shp === 'round' ? layersFor(mats[1].material, ls) : 1, ct = (nl > 1 ? 'blank glued up from ' + nl + ' x ' + matThick(mats[1].material) + '; ' : '') + 'cut-out ' + n2(fh) + ' high, from ' + n2(y0) + ' to ' + n2(top) + ' up, for the ';
      [0, W].forEach(function (x) { [0, D].forEach(function (z) { P('Leg, corner', ls, lh, ls, x - ls / 2, 0, z - ls / 2, mats[1].code, { shape: shp, axis: 'y', note: ct + 'corner of the frame' }); }); });
      if (mid) [-midOut, D + midOut].forEach(function (z) { P('Leg, middle', ls, lh, ls, W / 2 - ls / 2, 0, z - ls / 2, mats[1].code, { shape: shp, axis: 'y', note: ct + 'long side, ' + n2(T) + ' deep' }); });
    } else [li, W - li - ls].forEach(function (x) {
      [-ls, D].forEach(function (z) { P('Steel leg', ls, lh, ls, x, 0, z, mats[1].code, { shape: sq || !bar ? 'box' : 'round', axis: 'y' }); });
      P('Steel cross bar', ls, ls, D, x, y0 - ls, 0, mats[1].code, { shape: sq || !bar ? 'box' : 'round', axis: 'z', note: 'welded between the two legs, under the frame' });
    });
    // seat: soft edges at the front and back
    var se = s.seat || {}, blank = function (v) { return v == null || v === ''; }, r0 = famNum(se.radius, 0), sr = Math.min(aw > 0 || !r0 ? 20 : r0, st / 2 - 1), soft = !aw && (r0 > 0 || box);
    var sx0 = aw > 0 ? aw : blank(se.fromEnds) ? (posts ? T / 2 : 0) : famNum(se.fromEnds, 0), sz0 = aw > 0 ? 0 : blank(se.fromSides) ? (posts ? T : 0) : famNum(se.fromSides, 0), sl = W - 2 * sx0, sd = D - 2 * sz0;
    if (sd < 100) throw new Error('The seat is too narrow: less in from the front and back');
    if (posts && lh > top && (Math.hypot(Math.max(0, sx0), Math.max(0, sz0)) < ls / 2 - 0.01 || (mid && sz0 < ls / 2 - midOut - 0.01))) throw new Error('The seat runs into the legs: further in from the ends or from the front and back');
    if (sl < 200) throw new Error('The armrests leave no room for the seat');
    if (!soft) pad('Seat', 'x', bedRound_([[sz0, top], [D - sz0, top], [D - sz0, top + st], [sz0, top + st]], [sr, sr, sr, sr]), sx0, sl, '');
    else {
      // rounded all round the top, straight down to a flat bottom. Fabric: the top and the four sides, and 50 turned under all round (over a box) or the bottom as well
      var perS = 2 * (sl + sd), sAr = (sl * sd + perS * st + (box ? perS * 50 : sl * sd)) / 1e6, cv = { cover: fb.material ? fb.code : '', coverArea: sAr };
      fabric.push({ name: 'Seat', qty: 1, area: sAr });
      if (!box || show) P('Seat', sl, st, sd, sx0, top, sz0, foam.code, Object.assign({ shape: 'cushion', radius: Math.min(sr, st) }, cv));
      else {
        var b = box.b, bh = st - box.tf, bd = sd - 2 * box.sf, H1 = { hidden: 1 };
        if (!(box.tf > 0 && box.sf >= 0) || bh < 3 * b || bd < 100) throw new Error('The box under the foam does not fit: less foam on top or on the sides');
        P('Box top and bottom', sl, b, bd, sx0, top, sz0 + box.sf, box.m.code, H1); P('Box top and bottom', sl, b, bd, sx0, top + bh - b, sz0 + box.sf, box.m.code, H1);
        [sz0 + box.sf, D - sz0 - box.sf - b].forEach(function (z) { P('Box side, long', sl, bh - 2 * b, b, sx0, top + b, z, box.m.code, Object.assign({ note: 'between the top and the bottom' }, H1)); });
        [sx0, sx0 + sl - b].forEach(function (x) { P('Box end', b, bh - 2 * b, bd - 2 * b, x, top + b, sz0 + box.sf + b, box.m.code, Object.assign({ note: 'between the long sides' }, H1)); });
        if (box.tf > 0) P('Seat foam, top', sl, box.tf, sd, sx0, top + bh, sz0, foam.code, cv);
        if (box.sf > 0) [sz0, D - sz0 - box.sf].forEach(function (z) { P('Seat foam, front and back', sl, bh, box.sf, sx0, top, z, foam.code, {}); });
        box.h = bh; box.d = bd;
      }
    }
    var arm = null, cush = null, clear = famNum(am.angle, 90) || 90;
    if (aw > 0) {
      if (ah <= st) throw new Error('The armrests must be higher than the seat (' + st + ' above the frame)');
      if (clear < 45 || clear > 90) throw new Error('The slope of the armrest must be between 45 and 90 degrees');
      var rad = clear * Math.PI / 180, run = (ah - st) / Math.tan(rad), tw = aw - (clear === 90 ? 0 : run), ro = famNum(am.radiusOut, 20), ri = famNum(am.radiusIn, 55), tq = ri / Math.tan((Math.PI - rad) / 2);
      if (tw < ro + tq + 1) throw new Error('The armrest is too narrow at the top: a steeper slope, wider armrests or smaller rounding');
      if (tq > Math.hypot(run, ah - st)) throw new Error('The rounding of the armrest is bigger than its slope');
      var pl = bedRound_([[0, top], [aw, top], [aw, top + st], [tw, top + ah], [0, top + ah]], [0, 0, 0, ri, ro]);
      pad('Armrest', 'z', pl, 0, D, 'cut to the outline on the upholstery sheet'); pad('Armrest', 'z', pl.map(function (v) { return [W - v[0], v[1]]; }).reverse(), 0, D, 'cut to the outline on the upholstery sheet');
      arm = { w: aw, h: ah, angle: clear, ri: ri, ro: ro, tw: tw, at: tw + tq * Math.cos(rad), pf: pl.map(function (v) { return [v[0], v[1] - top]; }) };
      var nc = Math.max(0, Math.min(2, Math.round(famNum(cu.count, 0))));
      if (nc > 0) {
        // a loose cushion leans against the slope of the armrest, its lower corner on the seat
        var cw = famNum(cu.width, 380), ch = famNum(cu.height, 290), ct = famNum(cu.thickness, 100), cr = Math.min(famNum(cu.radius, 20), ct / 2 - 1), ux = -Math.cos(rad), uy = Math.sin(rad), vx = Math.sin(rad), vy = Math.cos(rad), bx = aw, by = top + st;
        if (!(cw > 0 && ch > 0 && ct > 2)) throw new Error('Fill in the size of the loose cushions');
        if (cw > D) throw new Error('The loose cushions are wider than the seat is deep');
        var cp = bedRound_([[bx, by], [bx + vx * ct, by + vy * ct], [bx + vx * ct + ux * ch, by + vy * ct + uy * ch], [bx + ux * ch, by + uy * ch]], [cr, cr, cr, cr]), z = (D - cw) / 2;
        pad('Loose cushion', 'z', cp, z, cw, ''); if (nc === 2) pad('Loose cushion', 'z', cp.map(function (v) { return [W - v[0], v[1]]; }).reverse(), z, cw, '');
        cush = { n: nc, w: cw, h: ch, t: ct, r: cr, top: Math.max.apply(null, cp.map(function (v) { return v[1]; })) };
      }
    }
    var info = { bed: 1, posts: posts, mid: mid, midOut: midOut, edge: edge, box: box, soft: soft, sx: sx0, sz: sz0, sd: sd, W: W, D: D, H: aw > 0 ? top + ah : Hs, Hs: Hs, T: T, fh: fh, top: top, y0: y0, rs: edge ? 0 : rs, slats: slats, ls: ls, lh: lh, li: li, st: st, sr: sr, sl: sl, arm: arm, cush: cush, fabric: fabric, own: own, fabricRef: fb.code, fabricName: fb.material, foamName: foam.material, ft: matThick(foam.material) };
    return { materials: mats, parts: parts, hardware: [], info: info };
  }
  // a polygon (anticlockwise, y up) with its own radius on every corner
  function bedRound_(pts, r) {
    var out = [], n = pts.length;
    pts.forEach(function (p, i) {
      var a = pts[(i + n - 1) % n], b = pts[(i + 1) % n], la = Math.hypot(a[0] - p[0], a[1] - p[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
      if (!(r[i] > 0)) return out.push([p[0], p[1]]);
      var ua = [(a[0] - p[0]) / la, (a[1] - p[1]) / la], ub = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb], half = Math.acos(ua[0] * ub[0] + ua[1] * ub[1]) / 2, t = r[i] / Math.tan(half), bs = [ua[0] + ub[0], ua[1] + ub[1]], bl = Math.hypot(bs[0], bs[1]), c = [p[0] + bs[0] / bl * r[i] / Math.sin(half), p[1] + bs[1] / bl * r[i] / Math.sin(half)];
      var a0 = Math.atan2(p[1] + ua[1] * t - c[1], p[0] + ua[0] * t - c[0]), sw = Math.PI - 2 * half;
      for (var k = 0; k <= 8; k++) out.push([c[0] + r[i] * Math.cos(a0 + sw * k / 8), c[1] + r[i] * Math.sin(a0 + sw * k / 8)]);
    });
    return out;
  }
  var FAMILIES = { shelves: famShelves, legtable: famLegged, bench: famLegged, daybed: famDaybed };
  // a family design as a plain parts design: its parts, then the extras
  function expandFamily(s, show) {
    var f = FAMILIES[s.template]; if (!f) return s;
    var e = f(s, show), seen = {}, mats = [];
    e.materials.concat(s.extraMaterials || []).forEach(function (m) { var c = String(m.code || '').trim(); if (c && !seen[c]) { seen[c] = 1; mats.push(m); } });
    var out = {}; for (var k in s) out[k] = s[k];
    out.materials = mats; out.parts = e.parts.concat(s.extraParts || []); out.hardware = e.hardware.concat(s.hardware || []); out._fam = e.info || null;
    return out;
  }
  // workshop: the end frame of a compass-legged piece drawn large with every setting-out size, and the joints
  // (Shane, 29 Nov, Grace Bench). Sizes from the AOC1421 drawing are given as they are; the rest say "confirm".
  function famJoints(f) {
    var out = [], c = f.compass, k = f.cane;
    if (c) {
      out.push(['Leg to leg', 'butt on the centre line from the seat down to the apex (' + c.la + '), glued, 2 x Ø8 dowels (confirm)']);
      out.push(['Leg to seat', 'stub tenon ' + c.tt + ' thick x ' + (c.lt - 20) + ' long x ' + c.tn + ' deep into the end rail, 10 shoulders (confirm)']);
      if (c.rails) out.push(['Long rail to leg', 'section ' + c.rwd + ' x ' + c.sth + ' turned to the leg (' + c.ang + '°), its centre ' + c.along + ' down the leg from the seat; butts against the inside of the leg, glued, 2 dowels each end (confirm)']);
    }
    if (k) {
      out.push(['Seat corners', (k.mitre ? 'mitred (as drawn on AOC1421), glued with a loose tenon' : 'end rails between the long rails, loose tenons') + ' (confirm)']);
      if (k.np > 1) out.push(['Dividers', k.rs > 0 ? 'full height, between the long rails, glued and dowelled (confirm)' : 'housed ' + k.hs + ' into the long rails, top 2 below the seat top (confirm)']);
      if (k.rs > 0) out.push(['Support rails', k.rs + ' x ' + k.rs + ' all round the inside of every panel, 2 below the seat top, glued and pinned to the frame']);
      out.push(['Rattan', k.rs > 0 ? 'sits on the support rails, level with the seat top' : 'panels 2 below the top, pressed into a spline groove or on a loose frame']);
    }
    return out;
  }
  function famDetail(s, m, rx, ry, rw0, rh0) {
    var f = m.fam, c = f.compass, kc = f.cane, D = f.D, H = f.H, lh = f.lh, li = c ? c.fi : f.li, out = '';
    var den = [5, 7, 8, 10, 15, 20].filter(function (d) { return D / d + 22 <= rw0 && H / d + 24 <= rh0; })[0];
    if (!den) return '';
    var k = 1 / den, ox = rx + 8, oy = ry + 8 + H * k;
    function X(z) { return ox + z * k; } function Y(y) { return oy - y * k; }
    // seat (end rail, the long rails at front and back)
    if (kc) {
      out += rect(X(kc.rw), Y(H), (D - 2 * kc.rw) * k, kc.fh * k, 0.3, '#ead9bd');
      out += rect(X(0), Y(H), kc.rw * k, kc.fh * k, 0.3, '#d9c4a0') + rect(X(D - kc.rw), Y(H), kc.rw * k, kc.fh * k, 0.3, '#d9c4a0');
      out += line(X(kc.rw), Y(H - 2), X(D - kc.rw), Y(H - 2), 0.15, ' stroke-dasharray="0.8 0.6"');
      if (kc.rs > 0) out += rect(X(kc.rw), Y(H - 2), kc.rs * k, kc.rs * k, 0.25, '#c9a878') + rect(X(D - kc.rw - kc.rs), Y(H - 2), kc.rs * k, kc.rs * k, 0.25, '#c9a878');
    } else out += rect(X(0), Y(H), D * k, f.tt * k, 0.3, '#ead9bd');
    if (c) {
      var front = [[li, 0], [li + c.lf, 0], [c.zc, lh - c.la], [c.zc, lh], [c.zc - c.lt, lh]];
      [front, front.map(function (v) { return [D - v[0], v[1]]; })].forEach(function (pf) { out += poly2(pf.map(function (v) { return [X(v[0]), Y(v[1])]; }), '#e2cba4', 0.3); });
      // stub tenons into the end rail, dashed
      [[c.zc - c.lt + 10, c.zc - 10], [c.zc + 10, c.zc + c.lt - 10]].forEach(function (t) { out += rect(X(t[0]), Y(lh + c.tn), (t[1] - t[0]) * k, c.tn * k, 0.2, 'none', DASH); });
      // dowels across the apex joint
      [lh - c.la * 0.3, lh - c.la * 0.75].forEach(function (y) { out += line(X(c.zc - 12), Y(y), X(c.zc + 12), Y(y), 0.15, ' stroke-dasharray="0.6 0.5"'); });
      // long rails: their section, through the legs
      if (c.rails) [c.sec, c.sec.map(function (v) { return [D - v[0], v[1]]; })].forEach(function (sc) { out += poly2(sc.map(function (v) { return [X(v[0]), Y(v[1])]; }), '#b89466', 0.25); });
      // edges: length and angle to the floor (outer, inner)
      var eo = [[li, 0], [c.zc - c.lt, lh]], ei = [[li + c.lf, 0], [c.zc, lh - c.la]];
      [[eo, 'outer', -1], [ei, 'inner', 1]].forEach(function (e) {
        var a = e[0][0], b = e[0][1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
        var mx = X((a[0] + b[0]) / 2), my = Y((a[1] + b[1]) / 2), off = e[2] * 2.2;
        out += text(mx + off * Math.sin(ang * Math.PI / 180), my + off * Math.cos(ang * Math.PI / 180) * 0.4, Math.round(L) + ' ' + e[1] + ', ' + (Math.round(ang * 10) / 10) + '°', 1.5, { anchor: 'middle', rotate: -ang, fill: '#333' });
      });
      // setting out: across the top, the feet, the rails; up the right
      out += hChain([0, kc ? kc.rw : null, c.zc - c.lt, c.zc, c.zc + c.lt, kc ? D - kc.rw : null, D].filter(function (v) { return v !== null; }).map(X),
        chainV([0, kc ? kc.rw : null, c.zc - c.lt, c.zc, c.zc + c.lt, kc ? D - kc.rw : null, D].filter(function (v) { return v !== null; })), Y(H) - 4, Y(H));
      var fz = [0, li, li + c.lf, D - li - c.lf, D - li, D].filter(function (v, i, a) { return i === 0 || v > a[i - 1] + 0.5; });
      out += hChain(fz.map(X), chainV(fz), oy + 4, oy);
      if (c.rails) { var rz = [0, c.rails[0], c.rails[1], D]; out += hChain(rz.map(X), chainV(rz), oy + 9, oy) + text(X(D) + 1.5, oy + 9.6, 'rail centres', 1.5, { fill: '#555' }); }
      var vy = c.rails ? [0, c.yc, lh - c.la, lh, H] : [0, lh - c.la, lh, H];
      out += vChain(vy.slice().reverse().map(Y), chainV(vy).reverse(), X(D) + 5, X(D));
      out += vChain([Y(H), Y(0)], [H], X(D) + 11, X(D));
    }
    out += viewTitle(rx, oy + 17, 5, 'END FRAME DETAIL', '1:' + den);
    // beside the title: on the drawing itself they ran over the legs and the seat
    var tell = []; if (c && c.rails) tell.push('long rails ' + c.rwd + ' x ' + c.sth + ' at ' + c.ang + '°, centre ' + c.along + ' down the leg');
    if (kc) tell.push(kc.rs > 0 ? 'support rails ' + kc.rs + ' x ' + kc.rs + ', 2 below the seat top' : 'rattan 2 below the seat top');
    tell.forEach(function (v, i) { out += text(rx + 47, oy + 15.6 + i * 2.6, v, 1.6, { fill: '#333' }); });
    return out;
  }
  function chainV(e) { var v = []; for (var i = 1; i < e.length; i++) v.push(Math.round((e[i] - e[i - 1]) * 10) / 10); return v; }
  function famWorkshop(s, m) {
    var out = TEMPLATES.parts.workshopViews(s, m), f = m.fam;
    if (!f || !(f.compass || f.cane)) return out;
    // free space: A = under the top view (left of the 3D), B = under the part positions table
    var k = m.k, w = m.W * k, d = m.D * k, oy = 26 + m.H * k, ty = oy + 30, ix = 30 + w + 34;
    var nRows = Math.min(m.list.length, Math.floor((204 - 26) / 3.2)), tb = 26 + 3.2 * (nRows + 1) + 6;
    var A = { x: 24, y: ty + d + 18, w: ix - 30, h: 196 - (ty + d + 18) }, B = { x: 232, y: tb, w: 86, h: 196 - tb };
    function fit(R) { return [5, 7, 8, 10, 15, 20].filter(function (dd) { return f.D / dd + 22 <= R.w && f.H / dd + 24 <= R.h; })[0] || 99; }
    if (f.cane) {
      var kc = f.cane, xs = [0, kc.rw], px = kc.rw; kc.pw.forEach(function (w0, i) { px += w0; xs.push(px); if (i < kc.np - 1) { px += kc.rw; xs.push(px); } }); xs.push(f.W);
      out += hChain(xs.map(function (x) { return 30 + x * k; }), chainV(xs), ty + d + 6, ty + d);
      out += vChain([0, kc.rw, f.D - kc.rw, f.D].map(function (z) { return ty + z * k; }), chainV([0, kc.rw, f.D - kc.rw, f.D]), 24, 30);
    }
    var det = fit(A) <= fit(B) ? A : B, jt = det === A ? B : A, J = famJoints(f);
    out += famDetail(s, m, det.x, det.y, det.w, det.h);
    var jy = jt.y + 2;
    out += text(jt.x, jy, 'JOINTS', 2.4, { weight: 'bold' }); jy += 4;
    J.forEach(function (j) { out += text(jt.x, jy, j[0], 1.8, { weight: 'bold' }); out += wrap(j[1], jt.x + 22, jy, jt.w - 24, 1.8); jy += 2.4 * Math.max(1, Math.ceil(j[1].length / ((jt.w - 24) / 0.9))) + 1.6; });
    return out;
  }
  Object.keys(FAMILIES).forEach(function (k) {
    if (k === 'daybed') return;                             // its own views, below
    TEMPLATES[k] = { build: function (s) { return buildParts(expandFamily(s)); }, clientViews: function (s, m) { return TEMPLATES.parts.clientViews(s, m); }, workshopViews: k === 'shelves' ? function (s, m) { return TEMPLATES.parts.workshopViews(s, m); } : famWorkshop };
  });
  // ---- upholstered bench: its own views (every size of the original AOC2139 drawing) ----
  function bedList_(m, keep, order) { return Object.assign({}, m, { list: m.list.filter(keep), isoOrder: order || null }); }
  // from the right front corner: back legs, cross bars, frame, left armrest, seat, cushions, right armrest, front legs
  function bedOrder_(m) { return function (q) { var right = q.lo[0] > m.fam.W / 2; return /^Steel leg/.test(q.name) ? (q.lo[2] < 0 ? 0 : 9) : /^Steel/.test(q.name) ? 1 : !q.cover ? (/^Frame/.test(q.name) ? (q.hi[2] >= m.fam.D ? 2.5 : 2) : 2.2) : q.name === 'Armrest' ? (right ? 8 : 3) : q.name === 'Seat' ? 4 : right ? 6 : 5; }; }
  // wooden legs stand through the corners of the frame: back side, back legs, ends and cross rails, seat, front side, front legs
  function bedOrder2_(m) { return function (q) { var f = m.fam, front = q.lo[2] > f.D / 2, x = (q.lo[0] + q.hi[0]) / 2 / f.W / 10; return (/^Leg/.test(q.name) ? (front ? 6 : 2) : q.name === 'Frame side, long' ? (front ? 5 : 1) : /^(Frame end|Cross rail|Slat|Support)/.test(q.name) ? 3 : 4) + x; }; }
  function bedSoft_(q) { return !!q.cover || /^(Box |Seat)/.test(q.name); }
  function bedBuild(s) {
    var m = buildParts(expandFamily(s)), f = m.fam, tot = f.posts ? m.D : (f.D + 2 * f.ls);
    if (f.box) m.show = buildParts(expandFamily(s, true));                                       // what you see: one soft block; the 3D pictures use it too
    var den = pickScale(function (k) { return m.W * k <= 178 && tot * k <= (f.posts ? 58 : 56) && m.H * k <= 80; });
    m.k = 1 / den; m.scale = '1:' + den; m.overall = { width: Math.round(f.posts ? m.W : f.W), depth: Math.round(tot), height: Math.round(f.H) };
    if (m.show) { m.show.k = m.k; m.show.scale = m.scale; }
    return m;
  }
  function r1_(v) { return Math.round(v * 10) / 10; }
  TEMPLATES.daybed = {
    build: bedBuild,
    clientViews: function (s, m) {
      if (m.fam.posts) return postClient_(s, m.show || m);
      if (m.show) m = Object.assign({}, m.show, { fam: m.fam });
      var f = m.fam, k = m.k, a = f.arm, w = f.W * k, d = f.D * k, l = f.ls * k, ox = 42, oy = 34 + m.H * k, sx = ox + w + 44, out = '';
      m = bedList_(m, function (q) { return !/^S(lat|upport)/.test(q.name); }, bedOrder_(m));      // what is under the seat is on the workshop sheet
      function X(v) { return ox + v * k; } function Y(v) { return oy - v * k; }
      out += partsView(s, m, ox, oy, 'front');
      out += hChain([X(0), X(f.W)], [f.W], Y(m.H) - 10, Y(m.H)); if (a) out += hChain([X(0), X(a.w), X(f.W - a.w), X(f.W)], [a.w, r1_(f.sl), a.w], Y(m.H) - 4, Y(m.H));
      out += hChain([0, f.li, f.li + f.ls, f.W - f.li - f.ls, f.W - f.li, f.W].map(X), [f.li, f.ls, r1_(f.W - 2 * f.li - 2 * f.ls), f.ls, f.li], oy + 5, oy);
      out += vChain([f.H, f.top, f.y0, 0].map(Y), [r1_(f.H - f.top), f.fh, r1_(f.y0)], ox - 6, ox) + vChain([Y(f.H), Y(0)], [r1_(f.H)], ox - 13, ox);
      out += vChain([Y(f.Hs), Y(f.top)], [f.st], ox + w + 5, ox + w) + vChain([Y(f.Hs), Y(0)], [f.Hs], ox + w + 11, ox + w);
      out += viewTitle(24, oy + 19, 1, 'FRONT VIEW', m.scale); if (f.cush) out += text(80, oy + 22.8, 'The loose cushions stand to about ' + Math.round(f.cush.top) + ' from the floor.', 2, { fill: '#555' });
      out += partsView(s, m, sx, oy, 'side') + hChain([sx, sx + l, sx + l + d, sx + 2 * l + d], [f.ls, f.D, f.ls], oy + 5, oy) + hChain([sx, sx + 2 * l + d], [r1_(f.D + 2 * f.ls)], oy + 11, oy);
      out += vChain(f.lh < f.H ? [f.H, f.lh, 0].map(Y) : [Y(f.H), Y(0)], f.lh < f.H ? [r1_(f.H - f.lh), f.lh] : [f.H], sx - 6, sx) + vChain([Y(f.H), Y(0)], [r1_(f.H)], sx + 2 * l + d + 6, sx + 2 * l + d);
      out += viewTitle(sx - 6, oy + 19, 2, 'SIDE VIEW', m.scale);
      var ty = oy + 36, lo = m.bb.lo[2];
      out += partsView(s, m, ox, ty, 'top') + vChain([ty, ty + l, ty + l + d, ty + 2 * l + d], [f.ls, f.D, f.ls], ox - 6, ox);
      if (f.cush) { var cz = (f.D - f.cush.w) / 2; out += vChain([-0, cz, cz + f.cush.w, f.D].map(function (z) { return ty + (z - lo) * k; }), [r1_(cz), f.cush.w, r1_(cz)], ox + w + 6, ox + w); }
      out += viewTitle(24, ty + d + 2 * l + 12, 3, 'TOP VIEW', m.scale);
      var ix = ox + w + 20, iy = oy + 28;
      return out + partsIso(s, m, ix, iy, 322 - ix, 200 - iy, false) + viewTitle(ix, 212, 4, '3D VIEW', 'not to scale');
    },
    workshopViews: function (s, m) {
      if (m.fam.posts) return postWorkshop_(s, m);
      var f = m.fam, k = m.k, w = f.W * k, d = f.D * k, T = f.T, ox = 38, out = '', fm = bedList_(m, function (q) { return !bedSoft_(q); }), hh = f.lh * k, oy = 34 + hh, wood = '#ead9bd';
      function X(v) { return ox + v * k; } function Y(v) { return oy - v * k; }
      var cx = [0, T]; f.slats.forEach(function (q) { cx.push(q[0], q[0] + q[1]); }); cx.push(f.W - T, f.W); cx = edgeChain(0, f.W, cx);
      // 1: the wooden frame and the legs from the front, slats and rails dashed
      out += partsView(s, fm, ox, oy, 'front');
      var sh = f.edge ? f.fh : T;
      f.slats.forEach(function (q) { if (q[0] < f.li + f.ls && q[0] + q[1] > f.li) return; out += line(X(q[0]), Y(f.top), X(q[0]), Y(f.top - sh), 0.15, DASH) + line(X(q[0] + q[1]), Y(f.top), X(q[0] + q[1]), Y(f.top - sh), 0.15, DASH); });
      if (!f.edge) out += line(X(T), Y(f.top - T), X(f.W - T), Y(f.top - T), 0.15, DASH) + (f.rs > 0 ? line(X(T), Y(f.top - T - f.rs), X(f.W - T), Y(f.top - T - f.rs), 0.15, DASH) : '');
      out += hChain([X(0), X(f.W)], [f.W], Y(f.lh) - 5, Y(f.lh)) + hChain([0, f.li, f.li + f.ls, f.W - f.li - f.ls, f.W - f.li, f.W].map(X), [f.li, f.ls, r1_(f.W - 2 * f.li - 2 * f.ls), f.ls, f.li], oy + 5, oy);
      out += vChain([f.top, f.y0, 0].map(Y), [f.fh, r1_(f.y0)], ox - 6, ox) + viewTitle(24, oy + 18, 1, 'FRAME, FRONT', m.scale);
      // 2: from above
      var ty = oy + 40, tz = function (z) { return ty + (z - m.bb.lo[2]) * k; };
      out += partsView(s, fm, ox, ty, 'top');
      if (f.rs > 0) [T + f.rs, f.D - T - f.rs].forEach(function (z) { out += line(X(T), tz(z), X(f.W - T), tz(z), 0.15, DASH); });
      out += hChain(cx.map(X), chainV(cx), ty - 5, ty) + hChain([X(0), X(T), X(f.W - T), X(f.W)], [T, r1_(f.W - 2 * T), T], ty - 11, ty);
      out += vChain([0, T, f.D - T, f.D].map(tz), [T, r1_(f.D - 2 * T), T], ox - 6, ox) + (f.rs > 0 ? vChain([T, T + f.rs, f.D - T - f.rs, f.D - T].map(tz), [f.rs, r1_(f.D - 2 * T - 2 * f.rs), f.rs], ox + w + 6, ox + w) : '');
      out += viewTitle(24, tz(f.D + f.ls) + 12, 2, 'FRAME, FROM ABOVE', m.scale);
      // 3: through the frame, with a steel end frame
      var bx = 246, tot = f.D + 2 * f.ls, dn = pickScale(function (q) { return tot * q <= 62 && f.lh * q <= 60; }), e = 1 / dn, by = 40 + f.lh * e, steel = '#a9b0b5';
      function E(z) { return bx + (z + f.ls) * e; } function V(y) { return by - y * e; }
      out += rect(E(0), V(f.top), T * e, f.fh * e, 0.3, wood) + rect(E(f.D - T), V(f.top), T * e, f.fh * e, 0.3, wood) + rect(E(T), V(f.top), (f.D - 2 * T) * e, (f.edge ? f.fh : T) * e, 0.25, '#f3e8d3');
      if (f.rs > 0) [T, f.D - T - f.rs].forEach(function (z) { out += rect(E(z), V(f.top - T), f.rs * e, f.rs * e, 0.25, '#c9a878'); });
      out += rect(E(0), V(f.y0), f.D * e, f.ls * e, 0.3, steel) + rect(E(-f.ls), V(f.lh), f.ls * e, f.lh * e, 0.3, steel) + rect(E(f.D), V(f.lh), f.ls * e, f.lh * e, 0.3, steel);
      out += hChain([0, T, T + f.rs, f.D - T - f.rs, f.D - T, f.D].filter(function (v, i, q) { return !i || v > q[i - 1]; }).map(E), f.rs > 0 ? [T, f.rs, r1_(f.D - 2 * T - 2 * f.rs), f.rs, T] : [T, f.D - 2 * T, T], V(f.lh) - 5, V(f.lh));
      out += hChain([E(-f.ls), E(0), E(f.D), E(f.D + f.ls)], [f.ls, f.D, f.ls], by + 5, by) + hChain([E(-f.ls), E(f.D + f.ls)], [tot], by + 11, by);
      out += vChain([f.lh, f.y0, f.y0 - f.ls, 0].map(V), [r1_(f.lh - f.y0), f.ls, r1_(f.y0 - f.ls)], bx - 6, bx) + vChain([V(f.lh), V(0)], [f.lh], bx - 13, bx);
      out += f.edge ? vChain([V(f.top), V(f.y0)], [f.fh], E(f.D + f.ls) + 5, E(f.D + f.ls)) : vChain([f.top, f.top - T, f.top - T - f.rs, f.y0].filter(function (v, i, q) { return !i || v < q[i - 1]; }).map(V), (f.rs > 0 ? [T, f.rs, r1_(f.fh - T - f.rs)] : [T, f.fh - T]).filter(function (v) { return v > 0; }), E(f.D + f.ls) + 5, E(f.D + f.ls));
      out += viewTitle(bx - 13, by + 21, 3, 'STEEL END FRAME AND SECTION', '1:' + dn);
      var ix = 236, iy = by + 28; if (200 - iy > 30) out += partsIso(s, fm, ix, iy, 84, 194 - iy, true) + viewTitle(ix - 3, 203, 4, 'PART NUMBERS', 'not to scale');
      var ny = tz(f.D + f.ls) + 24, notes = [
        'Wooden frame: long sides run through, ends between them. Glued and screwed or dowelled (confirm).',
        f.edge ? 'Cross rails: on edge, as high as the frame, between the long sides, glued and dowelled or screwed (confirm).' : 'Slats: ' + T + ' thick, on the support rails, level with the top of the frame, glued and screwed.',
        'Steel: 2 end frames, each 2 legs of ' + f.lh + ' and 1 cross bar of ' + f.D + ' welded between them. The cross bar carries the wooden frame. Grind the welds before coating.',
        'Fixing of the steel to the wood is not on the original drawing: screws or bolts through the cross bar (confirm).',
        'Upholstery: see the last sheet.' ];
      out += text(24, ny, 'NOTES', 2.4, { weight: 'bold' }); ny += 4; notes.forEach(function (t) { var n = wrapLines(t, 196, 1.9).length; out += wrap(t, 24, ny, 196, 1.9); ny += n * 2.5 + 1; });
      return out;
    }
  };
  // ---- wooden legs on the corners (Harlow, AOC2098) ----
  function postLegs_(f) { var l = []; [0, f.W].forEach(function (x) { l.push([x, 0], [x, f.D]); }); if (f.mid) l.push([f.W / 2, -f.midOut], [f.W / 2, f.D + f.midOut]); return l; }
  function postAcross_(f, X, y, from) {                       // the legs along the length: leg, space, leg...
    var r = f.ls / 2, e = [-r, r]; if (f.mid) e.push(f.W / 2 - r, f.W / 2 + r); e.push(f.W - r, f.W + r);
    return hChain(e.map(X), chainV(e), y, from);
  }
  function postClient_(s, m) {
    var f = m.fam, k = m.k, r = f.ls / 2, L0 = m.bb.lo[0], Z0 = m.bb.lo[2], w = m.W * k, dd = m.D * k, ox = 42, oy = 34 + m.H * k, sx = ox + w + 44, out = '', o = bedOrder2_(m);
    m = bedList_(m, function (q) { return !/^(S(lat|upport)|Cross)/.test(q.name); }, o);
    function X(v) { return ox + (v - L0) * k; } function Y(v) { return oy - v * k; } function Z(v) { return sx + (v - Z0) * k; }
    var up = [f.Hs, f.lh, 0].filter(function (v, i, q) { return !i || v < q[i - 1]; });
    out += partsView(s, m, ox, oy, 'front') + hChain([X(-r), X(f.W + r)], [r1_(f.W + 2 * r)], Y(f.Hs) - 10, Y(f.Hs)) + hChain([X(f.sx), X(f.W - f.sx)], [r1_(f.sl)], Y(f.Hs) - 4, Y(f.Hs)) + postAcross_(f, X, oy + 5, oy);
    out += vChain(up.map(Y), chainV(up.slice().reverse()).reverse(), ox - 6, ox) + vChain([Y(f.Hs), Y(0)], [f.Hs], ox - 13, ox) + vChain([f.Hs, f.top, f.y0, 0].map(Y), [f.st, f.fh, r1_(f.y0)], ox + w + 6, ox + w);
    out += viewTitle(24, oy + 17, 1, 'FRONT VIEW', m.scale);
    out += partsView(s, m, sx, oy, 'side') + hChain([-r, r, f.D - r, f.D + r].map(Z), [f.ls, r1_(f.D - f.ls), f.ls], oy + 5, oy) + hChain([Z(-r), Z(f.D + r)], [r1_(f.D + 2 * r)], oy + 11, oy) + hChain([Z(f.sz), Z(f.D - f.sz)], [r1_(f.sd)], Y(f.Hs) - 4, Y(f.Hs));
    out += vChain(up.map(Y), chainV(up.slice().reverse()).reverse(), sx - 6, sx) + vChain([Y(f.Hs), Y(0)], [f.Hs], sx + dd + 6, sx + dd) + viewTitle(sx - 6, oy + 19, 2, 'SIDE VIEW', m.scale);
    var ty = oy + 36, lc = shadeHex(partColour((m.list.filter(function (q) { return /^Leg/.test(q.name); })[0] || { mat: {} }).mat.material), 1.08);
    function T(v) { return ty + (v - Z0) * k; }
    out += partsView(s, m, ox, ty, 'top') + postLegs_(f).map(function (c) { return circle(X(c[0]), T(c[1]), r * k, lc, 0.25); }).join('');
    out += vChain([T(-r), T(f.D + r)], [r1_(f.D + 2 * r)], ox - 13, ox) + vChain([T(0), T(f.D)], [f.D], ox - 6, ox) + vChain([0, f.sz, f.D - f.sz, f.D].filter(function (v, i, q) { return !i || v > q[i - 1]; }).map(T), f.sz > 0 ? [r1_(f.sz), r1_(f.sd), r1_(f.sz)] : [f.D], ox + w + 6, ox + w);
    out += hChain([X(0), X(f.W)], [f.W], T(f.D + r) + 6, T(f.D + r)) + viewTitle(24, T(f.D + r) + 18, 3, 'TOP VIEW', m.scale);
    if (f.midOut > 0 && f.mid) out += text(80, T(f.D + r) + 21.8, 'The middle legs stand ' + n2(r1_(f.midOut)) + ' further out than the corner legs.', 2, { fill: '#555' });
    var ix = ox + w + 20, iy = oy + 28;
    return out + partsIso(s, m, ix, iy, 322 - ix, 200 - iy, false) + viewTitle(ix, 212, 4, '3D VIEW', 'not to scale');
  }
  function postWorkshop_(s, m) {
    var f = m.fam, k = m.k, r = f.ls / 2, T = f.T, ox = 40, out = '', fm = bedList_(m, function (q) { return !bedSoft_(q); }, bedOrder2_(m)), oy = 34 + f.lh * k, L0 = m.bb.lo[0], Z0 = m.bb.lo[2], w = m.W * k, wood = '#ead9bd', legc = '#d3b283';
    function X(v) { return ox + (v - L0) * k; } function Y(v) { return oy - v * k; }
    var cx = [0, T]; f.slats.forEach(function (q) { cx.push(q[0], q[0] + q[1]); }); cx.push(f.W - T, f.W); cx = edgeChain(0, f.W, cx);
    var cross = f.edge ? f.fh : T, legsX = f.mid ? [0, f.W / 2, f.W] : [0, f.W];
    // 1: from the front
    out += partsView(s, fm, ox, oy, 'front');
    f.slats.forEach(function (q) { [q[0], q[0] + q[1]].forEach(function (x) { if (legsX.some(function (c) { return Math.abs(x - c) < r; })) return; out += line(X(x), Y(f.top), X(x), Y(f.top - cross), 0.15, DASH); }); });
    out += hChain([X(0), X(f.W)], [f.W], Y(f.lh) - 5, Y(f.lh)) + postAcross_(f, X, oy + 5, oy);
    out += vChain([f.lh, f.top, f.y0, 0].map(Y), [r1_(f.lh - f.top), f.fh, r1_(f.y0)], ox - 6, ox) + vChain([Y(f.lh), Y(0)], [f.lh], ox - 13, ox) + viewTitle(24, oy + 17, 1, 'FRAME AND LEGS, FRONT', m.scale);
    // 2: from above, the legs over the frame as an outline
    var ty = oy + 40; function Q(v) { return ty + (v - Z0) * k; }
    out += partsView(s, bedList_(fm, function (q) { return !/^Leg/.test(q.name); }), ox + (0 - L0) * k - (0 - fm.bb.lo[0]) * k, ty, 'top');
    if (!f.edge && f.rs > 0) [T + f.rs, f.D - T - f.rs].forEach(function (z) { out += line(X(T), Q(z), X(f.W - T), Q(z), 0.15, DASH); });
    out += postLegs_(f).map(function (c) { return circle(X(c[0]), Q(c[1]), r * k, 'none', 0.35); }).join('');
    out += hChain(cx.map(X), chainV(cx), ty - 5, ty) + hChain([X(0), X(f.W)], [f.W], ty - 11, ty) + postAcross_(f, X, Q(f.D + r) + 6, Q(f.D + r));
    out += vChain([0, T, f.D - T, f.D].map(Q), [T, r1_(f.D - 2 * T), T], ox - 6, ox) + vChain([Q(0), Q(f.D)], [f.D], ox - 13, ox) + vChain([-r, r, f.D - r, f.D + r].map(Q), [f.ls, r1_(f.D - f.ls), f.ls], ox + w + 6, ox + w);
    var y3 = Q(f.D + r) + 18; out += viewTitle(24, y3, 2, 'FRAME, FROM ABOVE', m.scale);
    // 3: across, through the frame
    var bx = 252, dn = pickScale(function (q) { return (f.D + 2 * r) * q <= 60 && f.lh * q <= 46; }), e = 1 / dn, by = 38 + f.lh * e;
    function E(z) { return bx + (z + r) * e; } function V(y) { return by - y * e; }
    [-r, f.D - r].forEach(function (z) { out += rect(E(z), V(f.lh), f.ls * e, f.lh * e, 0.3, legc); });
    out += rect(E(0), V(f.top), T * e, f.fh * e, 0.3, wood) + rect(E(f.D - T), V(f.top), T * e, f.fh * e, 0.3, wood) + rect(E(T), V(f.top), (f.D - 2 * T) * e, cross * e, 0.25, '#f3e8d3');
    if (!f.edge && f.rs > 0) [T, f.D - T - f.rs].forEach(function (z) { out += rect(E(z), V(f.top - T), f.rs * e, f.rs * e, 0.25, '#c9a878'); });
    out += hChain([-r, r, f.D - r, f.D + r].map(E), [f.ls, r1_(f.D - f.ls), f.ls], by + 5, by) + hChain([E(-r), E(f.D + r)], [r1_(f.D + f.ls)], by + 11, by) + hChain([0, T, f.D - T, f.D].map(E), [T, r1_(f.D - 2 * T), T], V(f.lh) - 5, V(f.lh));
    out += vChain([f.lh, f.top, f.y0, 0].map(V), [r1_(f.lh - f.top), f.fh, r1_(f.y0)], bx - 6, bx) + vChain([V(f.lh), V(0)], [f.lh], E(f.D + r) + 6, E(f.D + r)) + viewTitle(bx - 19, by + 19, 3, 'SECTION, ACROSS', '1:' + dn);
    // 4: the leg joints from above, large
    var jn = pickScale2_(function (q) { return 80 * q <= 34 && f.ls * q <= 24; }), g = 1 / jn, jy = by + 42;
    [[bx - 6, 'corner'], [bx + 40, 'middle']].forEach(function (J) {
      if (J[1] === 'middle' && !f.mid) return;
      // z out of the frame is up the page: outside face at 0, the inside of the long side at T
      var cx0 = J[0] + r * g, zc = J[1] === 'middle' ? -f.midOut : 0, far = Math.max(r, T) + 14, Z2 = function (z) { return jy + (z + r + f.midOut) * g; }, a0 = J[1] === 'middle' ? cx0 - (r + 6) * g : cx0, a1 = cx0 + (r + (J[1] === 'middle' ? 6 : 14)) * g;
      out += rect(a0, Z2(0), a1 - a0, T * g, 0.3, wood); if (J[1] === 'corner') out += rect(cx0, Z2(T), T * g, (far - T) * g, 0.3, '#f3e8d3');
      out += circle(cx0, Z2(zc), r * g, legc, 0.35, ' fill-opacity="0.45"');
      if (J[1] === 'corner') out += hChain([cx0 - r * g, cx0, cx0 + r * g], [r1_(r), r1_(r)], Z2(-r) - 4, Z2(-r)) + vChain([Z2(-r), Z2(0), Z2(r)], [r1_(r), r1_(r)], cx0 - r * g - 5, cx0 - r * g);
      else out += vChain([Z2(zc - r), Z2(0), Z2(zc + r)], [r1_(r + f.midOut), r1_(r - f.midOut)], a1 + 5, cx0 + r * g) + hChain([cx0 - r * g, cx0 + r * g], [f.ls], Z2(zc - r) - 4, Z2(zc - r));
      out += text(cx0 + (J[1] === 'corner' ? 4 : 0), Z2(far) + 3.5, J[1] === 'corner' ? 'corner leg' : 'middle leg', 2, { anchor: 'middle', fill: '#555' });
    });
    var jb = jy + (r + f.midOut + Math.max(r, T) + 14) * g; out += viewTitle(bx - 19, jb + 11, 4, 'LEG CUT-OUTS, FROM ABOVE', '1:' + jn);
    // 5: the notes under the frame, and the part numbers
    var notes = [
      'Frame: ' + n2(T) + ' x ' + n2(f.fh) + ', long sides run through, ends between them. Glued and dowelled or screwed (confirm).',
      f.edge ? 'Cross rails: on edge, level with the frame top and bottom, between the long sides, glued and dowelled or screwed (confirm).' : 'Slats: ' + n2(T) + ' thick, on the support rails, level with the top of the frame, glued and screwed.',
      'Legs: round, Ø' + n2(f.ls) + ' x ' + n2(f.lh) + '. Cut-out ' + n2(f.fh) + ' high, starting ' + n2(r1_(f.y0)) + ' from the floor: a quarter (' + n2(r1_(r)) + ' x ' + n2(r1_(r)) + ') in the corner legs' + (f.mid ? ', ' + n2(r1_(r - f.midOut)) + ' deep across the middle legs' : '') + '. Glued, screwed from the inside (confirm).',
      'Upholstery' + (f.box ? ' and the box inside the seat' : '') + ': see the last sheet.' ], ny = y3 + 12;
    out += text(24, ny, 'NOTES', 2.4, { weight: 'bold' }); ny += 4; notes.forEach(function (t) { var n = wrapLines(t, 196, 1.9).length; out += wrap(t, 24, ny, 196, 1.9); ny += n * 2.5 + 1; });
    var iy = jb + 18; if (198 - iy > 24) out += partsIso(s, fm, bx - 14, iy, 82, 191 - iy, true) + viewTitle(bx - 19, 201, 5, 'PART NUMBERS', 'not to scale');
    return out;
  }
  function pickScale2_(fit) { var l = [1, 1.5, 2, 2.5, 3, 4, 5]; for (var i = 0; i < l.length; i++) if (fit(1 / l[i])) return l[i]; return 5; }
  // a seat rounded all round the top, from the front; the box inside it dashed
  function softOutline_(w, h, r) { return bedRound_([[0, 0], [w, 0], [w, h], [0, h]], [0, 0, r, r]); }
  function softSeat_(f, k, ox, oy, col) {
    var x0 = ox + f.sx * k, b = f.box, out = poly2(softOutline_(f.sl, f.st, Math.min(f.sr, f.st)).map(function (v) { return [x0 + v[0] * k, oy - v[1] * k]; }), col, 0.3);
    if (!b) return out;
    var x1 = x0 + f.sl * k, t = b.b * k, h = b.h * k;
    out += line(x0, oy - h, x1, oy - h, 0.18, DASH) + line(x0, oy - h + t, x1, oy - h + t, 0.18, DASH) + line(x0, oy - t, x1, oy - t, 0.18, DASH) + line(x0 + t, oy - t, x0 + t, oy - h + t, 0.18, DASH) + line(x1 - t, oy - t, x1 - t, oy - h + t, 0.18, DASH);
    out += hChain([x0, x0 + t, x1 - t, x1], [b.b, r1_(f.sl - 2 * b.b), b.b], oy + 5, oy) + vChain([oy - f.st * k, oy - h, oy], [b.tf, b.h], ox - 6, x0) + vChain([oy - f.st * k, oy], [f.st], ox - 13, x0);
    return out;
  }
  // the same from the end, larger, with every size of the box and the foam
  function softEnd_(f, m, dn, ex, oy, col) {
    var b = f.box, de = b ? pickScale(function (q) { return f.sd * q <= 66 && f.st * q <= 62; }) : dn, e = 1 / de, top = b ? 40 : oy - f.st * e, x0 = b ? 236 : ex, y0 = top + f.st * e, w = f.sd * e, out = '';
    function X(v) { return x0 + v * e; } function Y(v) { return y0 - v * e; }
    out += poly2(softOutline_(f.sd, f.st, Math.min(f.sr, f.st)).map(function (v) { return [X(v[0]), Y(v[1])]; }), col, 0.35);
    if (b) {
      var T = b.b, bd = '#e4d3b4';
      out += rect(X(b.sf), Y(b.h), b.d * e, T * e, 0.25, bd) + rect(X(b.sf), Y(T), b.d * e, T * e, 0.25, bd) + rect(X(b.sf), Y(b.h - T), T * e, (b.h - 2 * T) * e, 0.25, bd) + rect(X(f.sd - b.sf - T), Y(b.h - T), T * e, (b.h - 2 * T) * e, 0.25, bd);
      out += (b.sf > 0 ? hChain([0, b.sf, f.sd - b.sf, f.sd].map(X), [b.sf, r1_(b.d), b.sf], Y(f.st) - 5, Y(f.st)) : '') + hChain([X(0), X(f.sd)], [r1_(f.sd)], Y(f.st) - 11, Y(f.st)) + hChain([b.sf, b.sf + T, f.sd - b.sf - T, f.sd - b.sf].map(X), [T, r1_(b.d - 2 * T), T], y0 + 5, y0);
      out += vChain([f.st, b.h, b.h - T, T, 0].map(Y), [b.tf, T, r1_(b.h - 2 * T), T], x0 + w + 5, x0 + w) + vChain([Y(f.st), y0], [f.st], x0 + w + 12, x0 + w) + text(X(f.sr * 0.45), Y(f.st - f.sr * 0.75), 'R' + n2(f.sr), 2.2);
      out += text(X(f.sd / 2), Y((b.h + f.st) / 2) + 0.8, 'foam', 2, { anchor: 'middle', fill: '#555' }) + text(X(f.sd / 2), Y(b.h / 2) + 0.8, 'board box', 2, { anchor: 'middle', fill: '#555' });
    } else out += hChain([X(0), X(f.sd)], [r1_(f.sd)], Y(f.st) - 5, Y(f.st)) + vChain([Y(f.st), y0], [f.st], x0 + w + 6, x0 + w) + text(x0, y0 + 5, 'top edges rounded R' + n2(f.sr), 2, { fill: '#555' });
    return out + viewTitle(x0 - 2, y0 + (b ? 18 : 13), 2, b ? 'THROUGH THE SEAT, FROM THE END' : 'SEAT, FROM THE END', '1:' + de);
  }
  // The upholsterer's sheet: every foam block with its sizes, how many layers, and the fabric it takes.
  function sheetUpholstery(s, m, no, count) {
    var f = m.fam, a = f.arm, c = f.cush, was = SCALE; SCALE = 'as shown'; var fr = frame(s, no, count, 'WORKSHOP · UPHOLSTERY', '#7a4b1f'), out = fr.svg, col = '#cfd6dc'; SCALE = was;
    var dn = pickScale(function (q) { return f.W * q <= 178; }), k = 1 / dn, hT = (Math.max(f.H, c ? c.top : 0) - f.top), ox = 42, oy = 34 + hT * k;
    function X(v) { return ox + v * k; } function Y(v) { return oy - v * k; }
    if (f.soft) out += softSeat_(f, k, ox, oy, col); else m.list.forEach(function (q) { if (q.cover) out += poly2((q.axis === 'x' ? [[q.lo[0], q.lo[1]], [q.hi[0], q.lo[1]], [q.hi[0], q.hi[1]], [q.lo[0], q.hi[1]]] : q.profile).map(function (v) { return [X(v[0]), Y(v[1] - f.top)]; }), col, 0.3); });
    out += (f.sx > 0 && !a ? hChain([X(f.sx), X(f.W - f.sx)], [r1_(f.sl)], Y(hT) - 5, Y(hT)) : hChain([X(0), X(f.W)], [f.W], Y(hT) - 10, Y(hT))) + (a ? hChain([0, a.w, f.W - a.w, f.W].map(X), [a.w, r1_(f.sl), a.w], Y(hT) - 4, Y(hT)) : '');
    out += (a ? vChain([Y(a.h), Y(f.st), oy], [r1_(a.h - f.st), f.st], ox - 6, ox) + vChain([Y(a.h), oy], [a.h], ox - 13, ox) : (f.box ? '' : vChain([Y(f.st), oy], [f.st], ox - 6, ox))) + viewTitle(24, oy + 13, 1, 'UPHOLSTERY, FRONT', '1:' + dn);
    // seat from the end
    var ex = X(f.W) + 34; if (f.soft) out += softEnd_(f, m, dn, ex, oy, col); else out += poly2(bedRound_([[0, 0], [f.D, 0], [f.D, f.st], [0, f.st]], [f.sr, f.sr, f.sr, f.sr]).map(function (v) { return [ex + v[0] * k, oy - v[1] * k]; }), col, 0.3);
    if (!f.soft) out += hChain([ex, ex + f.D * k], [f.D], oy - f.st * k - 5, oy - f.st * k) + vChain([oy - f.st * k, oy], [f.st], ex + f.D * k + 6, ex + f.D * k) + text(ex, oy + 5, 'edges rounded R' + n2(f.sr), 2, { fill: '#555' }) + viewTitle(ex - 2, oy + 13, 2, 'SEAT, FROM THE END', '1:' + dn);
    var y2 = oy + 32;
    if (a) {
      var da = pickScale(function (q) { return a.h * q <= 170 - y2 && a.w * q <= 60; }), e = 1 / da, x3 = 44, b3 = y2 + a.h * e, U = function (v) { return x3 + v * e; }, Q = function (v) { return b3 - v * e; };
      out += poly2(a.pf.map(function (v) { return [U(v[0]), Q(v[1])]; }), col, 0.35);
      out += hChain([U(0), U(a.w)], [a.w], b3 + 6, b3) + vChain([Q(a.h), Q(f.st), Q(0)], [r1_(a.h - f.st), f.st], x3 - 6, x3) + vChain([Q(a.h), Q(0)], [a.h], x3 - 13, x3);
      out += hChain([U(0), U(a.at)], [Math.round(a.at)], Q(a.h) - 5, Q(a.h));
      out += text(U(a.w) + 3, Q(f.st + (a.h - f.st) * 0.35), 'slope ' + n2(a.angle) + '° to the seat', 2.2) + text(U(a.w * 0.62), Q(a.h) + a.ri * e * 0.9 + 2, 'R' + n2(a.ri), 2.2, { anchor: 'middle' }) + text(U(a.ro) + 1, Q(a.h) + a.ro * e + 2, 'R' + n2(a.ro), 2.2);
      out += text(U(a.w) + 3, Q(f.st * 0.5), 'straight up to the top of the seat', 2, { fill: '#555' }) + text(U(0), b3 + 12, f.D + ' deep, front to back', 2.2) + viewTitle(24, b3 + 22, 3, 'ARMREST, 1 LEFT + 1 RIGHT', '1:' + da);
    }
    if (c) {
      var dc = pickScale(function (q) { return c.h * q <= 166 - y2 && (c.w + c.t) * q <= 90; }), g = 1 / dc, x4 = 150, y4 = y2 + 8, x5 = x4 + c.w * g + 22;
      out += rect(x4, y4, c.w * g, c.h * g, 0.35, col, ' rx="' + n2(c.r * g) + '"') + hChain([x4, x4 + c.w * g], [c.w], y4 - 5, y4) + vChain([y4, y4 + c.h * g], [c.h], x4 - 6, x4);
      out += rect(x5, y4, c.t * g, c.h * g, 0.35, col, ' rx="' + n2(c.r * g) + '"') + hChain([x5, x5 + c.t * g], [c.t], y4 - 5, y4) + text(x5 + c.t * g + 2, y4 + 4, 'R' + n2(c.r), 2.2) + viewTitle(x4 - 6, y4 + c.h * g + 14, 4, 'LOOSE CUSHION, ' + c.n + ' OFF', '1:' + dc);
    }
    // foam and fabric
    var ty = 206, foam = m.parts.filter(function (p) { return /foam/i.test(p.material); }), waste = 1 + (s.fabricWaste == null ? 15 : Number(s.fabricWaste)) / 100, net = f.fabric.reduce(function (t, x) { return t + x.qty * x.area; }, 0);
    out += line(M, ty - 7, TB_X, ty - 7, 0.4) + text(24, ty, 'FOAM', 2.8, { weight: 'bold' }) + text(24, ty + 4, f.foamName + ', per unit', 2.1, { fill: '#666' });
    out += table(24, ty + 10, [{ title: 'PIECE', w: f.box ? 44 : 32 }, { title: 'QTY', w: 10, align: 'end' }, { title: 'LENGTH', w: 18, align: 'end' }, { title: 'WIDTH', w: 18, align: 'end' }, { title: 'THICK', w: 16, align: 'end' }, { title: '', w: 4 }, { title: 'GLUED UP FROM', w: 42 }],
      foam.map(function (p) { return [p.name, p.qty, p.length, p.width, p.thickness, '', p.layers > 1 ? p.layers + ' layers of ' + f.ft + ' mm' + (p.layers * f.ft > p.thickness ? ', trimmed' : '') : p.share ? Math.round(1 / p.share) + ' out of one ' + f.ft + ' slab' : 'one piece']; }), { boldFirst: true, zebra: true });
    out += text(180, ty, 'FABRIC', 2.8, { weight: 'bold' }) + text(180, ty + 4, (f.fabricName || 'none') + ', per unit' + (f.own ? '. The client supplies it: not in our price.' : ''), 2.1, { fill: '#666' });
    out += table(180, ty + 10, [{ title: 'COVER', w: 40 }, { title: 'QTY', w: 10, align: 'end' }, { title: 'M² EACH', w: 22, align: 'end' }, { title: 'M²', w: 20, align: 'end' }],
      f.fabric.map(function (x) { return [x.name, x.qty, x.area.toFixed(2), (x.qty * x.area).toFixed(2)]; }).concat([['With ' + Math.round((waste - 1) * 100) + '% for seams and cutting', '', '', (net * waste).toFixed(2)]]), { boldFirst: true, zebra: true });
    var ny = ty + 38; [f.box ? 'Fabric: the top and the four sides, turned under 50 all round. Sizes are finished sizes: add your own seam allowance.' : 'Every cover is counted all the way round, bottom included. Sizes are finished sizes: add your own seam allowance.'].concat(a ? ['Foam all the way through in the armrests, unless told otherwise: the original drawing does not show what is inside them (confirm).'] : [], f.box ? ['Box: ' + f.box.m.material + ', top and bottom over the sides, glued and screwed (confirm). Sizes are on the cutting list. The seat is screwed to the frame from below, through the cross rails (confirm).'] : [], c ? ['Loose cushions lean against the armrests; covers with a zip (confirm).'] : []).forEach(function (t, i) { out += wrap((i + 1) + '. ' + t, 24, ny + i * 4.5, 290, 2.1); });
    (s.notes || []).slice(1).forEach(function (t, i) { out += wrap(t, 24, ny + 15 + i * 4.5, 290, 2.1); });
    return svgDoc(out);
  }
  // the client's 3D page (Shane, 28 Nov 2026): rendered views from batten-render.js, the finishes shown
  // and how the colours were taken. r = { views: [{ title, img }], missing: [colour names without a swatch] }
  function renderSheet(spec, m, r) {
    LOGO = LOGO || '';
    SCALE = m.scale;
    var f = frame(spec, 1, m.sheetCount || 2, '3D VIEWS · FOR CLIENT APPROVAL', '#2f5d6b', '1 (3D views)'), out = f.svg;
    var v = r.views || [];
    if (v[0]) out += '<image href="' + v[0].img + '" x="19" y="20" width="300" height="150" preserveAspectRatio="xMidYMid slice"/>' + rect(19, 20, 300, 150, 0.2) + viewTitle(19, 180, 1, v[0].title.toUpperCase(), 'not to scale');
    if (v[1]) out += '<image href="' + v[1].img + '" x="19" y="192" width="150" height="75" preserveAspectRatio="xMidYMid slice"/>' + rect(19, 192, 150, 75, 0.2) + viewTitle(19, 277, 2, v[1].title.toUpperCase(), 'not to scale');
    var x = 182, y = 197;
    out += text(x, y, 'FINISHES SHOWN', 2.6, { weight: 'bold' });
    out += table(x, y + 5, [{ title: 'REF', w: 9 }, { title: 'MATERIAL', w: 52 }, { title: 'COLOUR', w: 76 }], (m.materials || []).filter(function (x2) { return !x2.hidden && !(m.fam && m.fam.bed && /\bfoam\b/i.test(x2.material)); }).map(function (x2) { return [x2.code, x2.material, x2.colour || 'natural / to confirm']; }), { boldFirst: true, size: 2.1, rowH: 3.6 });
    var ny = y + 9 + 3.6 * ((m.materials || []).length + 1) + 3;
    var cols = (m.materials || []).map(function (x2) { return String(x2.colour || ''); }), nie = cols.some(function (c) { return /^Niemann /.test(c); }), woodC = cols.some(function (c) { return /^(Jax Oleum|Rubio Monocoat) - /.test(c); });
    var woodNote = 'Wood colours are taken from the makers\' own swatches on oak (Jax Oleum colour chart, Rubio Monocoat Oil Plus 2C on white oak). Real wood varies with the species, the boards and the batch: approve the colour on a sample. ';
    out += wrap((nie ? 'Board colours are taken from Niemann SA\'s own swatches (niemannsa.co.za); a screen cannot show the real gloss or texture: approve the board on Niemann\'s sample. ' + (woodC ? woodNote : '') : woodNote) + 'Sizes, shapes and hardware are as on the drawing.', x, ny, 138, 2);
    var ly = ny + 14;
    if (r.estimated && r.estimated.length) { out += wrap('Estimated colour (the maker publishes no swatch for it): ' + r.estimated.join(', ') + '. Check against the maker\'s sample.', x, ly, 138, 2); ly += 9; }
    if (r.missing && r.missing.length) out += wrap('No swatch yet for: ' + r.missing.join(', ') + ' (shown as plain oiled oak).', x, ly, 138, 2);
    return svgDoc(out);
  }
  // ================================================================ shaped parts for the CNC / laser cutters ==
  // Cutting files (Shane, 29 Dec 2026: "add a dxf download when jobs are in production"): every part that is cut to a shape, as
  // its FINISHED outline at real size. cutParts(spec) = { parts: [{ name, qty (for the whole job), each, material, thickness, how
  // cnc | laser | glass | stone, note, w, h, shapes }], skipped: [CNC parts that are not a flat outline] }. A shape = { layer CUT |
  // CUT_INSIDE | POCKET_..., circle [x, y, r] } or { layer, start [x, y], segs [[x, y] straight | [x, y, viaX, viaY] arc through
  // via] }, always closed; mm, seen as on the drawing, origin at the bottom left, y up. batten-dxf.js writes the files. New
  // shaped parts in a template must be added here as well.
  function arcSeg_(cx, cy, r, a0, sw) { return [cx + r * Math.cos(a0 + sw), cy + r * Math.sin(a0 + sw), cx + r * Math.cos(a0 + sw / 2), cy + r * Math.sin(a0 + sw / 2)]; }
  function curveShape_(layer, f, n) {                    // a closed curve f(0..1) as n arcs through its own points
    var segs = []; for (var i = 0; i < n; i++) segs.push(f((i + 1) / n).concat(f((i + 0.5) / n)));
    return { layer: layer, start: f(0), segs: segs };
  }
  function polyShape_(layer, pts) { return { layer: layer, start: pts[0], segs: pts.slice(1) }; }
  function roundRect_(layer, w, h, r) {
    r = Math.min(Math.max(0, r || 0), w / 2, h / 2); if (!r) return polyShape_(layer, [[0, 0], [w, 0], [w, h], [0, h]]);
    var P = Math.PI / 2;
    return { layer: layer, start: [r, 0], segs: [[w - r, 0], arcSeg_(w - r, r, r, -P, P), [w, h - r], arcSeg_(w - r, h - r, r, 0, P), [r, h], arcSeg_(r, h - r, r, P, P), [0, r], arcSeg_(r, r, r, 2 * P, P)] };
  }
  function ovalShape_(layer, w, h) { return Math.abs(w - h) < 0.01 ? { layer: layer, circle: [w / 2, h / 2, w / 2] } : curveShape_(layer, function (u) { var t = 2 * Math.PI * u; return [w / 2 + w / 2 * Math.cos(t), h / 2 + h / 2 * Math.sin(t)]; }, 48); }
  function archShape_(layer, m, d) {                     // the arched mirror's outline `d` in: straight sides, two shoulders, a crown
    var p = archOutline(m.W, m.H, m.Rc, m.Rs, d, 2);     // [bottom, side top, via, touch, ., crown top, ., touch, via, side top, bottom]
    return { layer: layer, start: p[0], segs: [p[1], p[3].concat(p[2]), p[7].concat(p[5]), p[9].concat(p[8]), p[10]] };
  }
  function waveShape_(layer, cs, inset) {
    var segs = [], start = null, at = null;
    waveArcs(cs, inset).forEach(function (a) {
      var p = [a.x + a.r * Math.cos(a.from), a.y + a.r * Math.sin(a.from)], q = arcSeg_(a.x, a.y, a.r, a.from, a.sw);
      if (!start) start = p; else if (Math.hypot(p[0] - at[0], p[1] - at[1]) > 0.001) segs.push(p);
      segs.push(q); at = q;
    });
    return { layer: layer, start: start, segs: segs };
  }
  function freeShape_(layer, sh) {
    var p = freeOutline(sh), s = [];
    if (sh.type === 'kidney') return { layer: layer, start: p[0], segs: [p[60].concat(p[30]), p[80].concat(p[70]), p[140].concat(p[110]), p[0].concat(p[150])] };   // outside, end, inside, end: four true arcs
    for (var i = 0; i < p.length; i += 2) s.push(p[(i + 2) % p.length].concat(p[i + 1]));
    return { layer: layer, start: p[0], segs: s };
  }
  function waveEdge_(w, h, f0, f1, pitch, d, gap) {           // an apron or drawer face with the wavy bottom edge, seen from the outside
    var L = w - f0 - f1, n = arches(L, pitch), N = 12, segs = [[w, 0], [w, h]], y = function (u) { return h - d * (1 - Math.cos(2 * Math.PI * u)) / 2; };
    if (f1 > 0) segs.push([w - f1, h]);
    if (gap) {                                           // rounds: true arcs, half a round, the gap, half a round
      var ww = L / n, pt = function (i, u) { return [f0 + ww * (i + u), h - waveRise(u, ww, d, gap)]; }, ut = gap / roundsSum(ww, d) / 2;
      for (var q = n - 1; q >= 0; q--) [[0.5 + ut, 0.75 + ut / 2, 1], [0.5 - ut, 0.5, 0.5 + ut], [0, 0.25 - ut / 2, 0.5 - ut]].forEach(function (a) { segs.push(pt(q, a[0]).concat(pt(q, a[1]))); });
    } else for (var i = n * N; i > 0; i--) segs.push([f0 + L * (i - 1) / (n * N), y((i - 1) / N), f0 + L * (i - 0.5) / (n * N), y((i - 0.5) / N)]);
    if (f0 > 0) segs.push([0, h]);
    return { layer: 'CUT', start: [0, 0], segs: segs };
  }
  function shapePts_(s) {                                // points along it, for its size and the picture
    var out = [];
    if (s.circle) { for (var i = 0; i < 72; i++) out.push([s.circle[0] + s.circle[2] * Math.cos(i * Math.PI / 36), s.circle[1] + s.circle[2] * Math.sin(i * Math.PI / 36)]); return out; }
    var p = s.start; out.push(p);
    s.segs.forEach(function (q) {
      if (q.length > 2) {
        var b = arcBulge_(p, q);
        if (b) { var dx = q[0] - p[0], dy = q[1] - p[1], c = (1 - b * b) / (4 * b), cx = (p[0] + q[0]) / 2 - dy * c, cy = (p[1] + q[1]) / 2 + dx * c, r = Math.hypot(p[0] - cx, p[1] - cy), a0 = Math.atan2(p[1] - cy, p[0] - cx), sw = 4 * Math.atan(b), n = Math.max(2, Math.ceil(Math.abs(sw) / 0.05)), at = []; for (var j = 1; j < n; j++) at.push(j / n);
          for (var e = -8; e <= 8; e++) { var f = (e * Math.PI / 2 - a0) / sw; if (f > 1e-9 && f < 1 - 1e-9) at.push(f); }      // its highest, lowest and widest points exactly
          at.sort(function (g, h) { return g - h; }).forEach(function (f2) { out.push([cx + r * Math.cos(a0 + sw * f2), cy + r * Math.sin(a0 + sw * f2)]); }); }
      }
      out.push([q[0], q[1]]); p = q;
    });
    return out;
  }
  // the DXF "bulge" of an arc from p through (q[2], q[3]) to q: tan(angle / 4), + = anti-clockwise with y up; 0 = straight
  function arcBulge_(p, q) {
    var ax = p[0] - q[2], ay = p[1] - q[3], bx = q[0] - q[2], by = q[1] - q[3], cr = ax * by - ay * bx, dt = ax * bx + ay * by;
    if (Math.abs(cr) < 1e-9 * (1 + Math.abs(dt))) return 0;
    return (cr < 0 ? 1 : -1) * Math.tan((Math.PI - Math.atan2(Math.abs(cr), dt)) / 2);
  }
  function cutParts(spec) {
    var m = sheets(spec, {}).model, jobQty = Math.max(1, Math.round(Number(spec.quantity) || 1)), out = [], skipped = [];
    function add(name, each, mat, th, how, shapes, note) {
      var box = [1e9, 1e9, -1e9, -1e9];
      shapes.forEach(function (s) { shapePts_(s).forEach(function (p) { box[0] = Math.min(box[0], p[0]); box[1] = Math.min(box[1], p[1]); box[2] = Math.max(box[2], p[0]); box[3] = Math.max(box[3], p[1]); }); });
      var X = function (x) { return x - box[0]; }, Y = function (y) { return box[3] - y; };        // paper (y down) to the file (y up)
      out.push({ name: name, each: each, qty: each * jobQty, material: String(mat && mat.material || '').trim() || String(mat && mat.code || ''), thickness: Number(th) || 0, how: how, note: note || '', w: n2(box[2] - box[0]), h: n2(box[3] - box[1]),
        shapes: shapes.map(function (s) { return s.circle ? { layer: s.layer, circle: [X(s.circle[0]), Y(s.circle[1]), s.circle[2]] } : { layer: s.layer, start: [X(s.start[0]), Y(s.start[1])], segs: s.segs.map(function (q) { return q.length > 2 ? [X(q[0]), Y(q[1]), X(q[2]), Y(q[3])] : [X(q[0]), Y(q[1])]; }) }; }) });
    }
    function cabinet(s, c, tag) {
      if (c.arch) [[c.doorH, c.tier ? ', upper' : '']].concat(c.tier ? [[c.tier.h, ', lower']] : []).forEach(function (row) {
        var fr = {}; c.doors.forEach(function (w, i) { if (!isDrw_(c, i)) fr[w] = (fr[w] || 0) + 1; });
        Object.keys(fr).map(Number).sort(function (a, b) { return b - a; }).forEach(function (w) {
          var o = archOf_(c, w, row[0]), h = row[0], yc = o.top + o.r, top = [w / 2, o.top];
          add(tag + 'Door face' + row[1] + ' ' + w + ' wide', fr[w], c.boardFace, c.Tf, 'cnc', [o.side > 0
            ? { layer: 'CUT', start: [0, 0], segs: [[w, 0], [w, h], [w - o.side, h], [w - o.side, yc], [o.side, yc].concat(top), [o.side, h], [0, h]] }
            : { layer: 'CUT', start: [0, 0], segs: [[w, 0], [w, yc], [0, yc].concat(top)] }], 'arch R' + o.r + ', open at the bottom; glued on the door');
        });
      });
      if (c.holeD) {
        var pw = c.W - 2 * c.T + 2 * c.R, ph = c.H - 2 * c.T + 2 * c.R, sh = [roundRect_('CUT', pw, ph, 0)], cx = c.R;
        c.bays.forEach(function (bay, i) {
          if (c.holeIn.indexOf(i + 1) !== -1) { var at = holeAt(c.holeV, c.holeH, c.H - 2 * c.T, bay, c.holeD); sh.push({ layer: 'CUT_INSIDE', circle: [cx + at.x, c.R + at.y, c.holeD / 2] }); }
          cx += bay + c.Ti;
        });
        add(tag + 'Back', 1, s.back, c.B, 'cnc', sh, 'seen from the front of the cabinet; ' + c.holeIn.length + ' x Ø' + c.holeD + (c.holeIn.length > 1 ? ' holes' : ' hole'));
      }
    }
    var t = spec.template;
    if (t === 'carcass') { if (m.units) m.units.forEach(function (u) { cabinet(u.s, u.m, u.tag); }); else cabinet(spec, m, ''); }
    else if (t === 'pedestal') {
      var w = m.cw, d = m.sideLen, r = m.notchR, dx = m.L / 2 - m.cx0, dz = m.L / 2 - m.cz0, a = Math.sqrt(r * r - dz * dz) + dx, b = Math.sqrt(r * r - dx * dx) + dz, vx = dx + r * Math.SQRT1_2, vz = dz + r * Math.SQRT1_2;
      if (m.S > 0) add('Stone top', 1, spec.stoneTop, m.S, 'stone', [{ layer: 'CUT', start: [a, 0], segs: [[w - a, 0], [w, b, w - vx, vz], [w, d - b], [w - a, d, w - vx, d - vz], [a, d], [0, d - b, vx, d - vz], [0, b], [a, 0, vx, vz]] }], 'notches R' + r + ' round the legs');
    } else if (t === 'table') {
      if (m.hasTop) add('Top', 1, spec.top, m.T, 'cnc', [{ layer: 'CUT', circle: [m.D / 2, m.D / 2, m.D / 2] }], m.bevel ? m.ang + '° mitre under the edge, ' + m.edge + ' left (not in the file)' : '');
      if (m.hasSub) {
        var c0 = m.Ds / 2, g = m.t / 2 + m.clr, q1 = m.r1 + m.t / 2, q2 = m.r2 - m.t / 2;      // q1, q2: centres of the rounded ends
        add('Sub-base', 1, spec.subBase, m.St, 'cnc', [{ layer: 'CUT', circle: [c0, c0, c0] }].concat(m.under ? [] : m.angles.map(function (an) {
          var co = Math.cos(an), si = Math.sin(an), p = function (rr, side) { return [c0 + co * rr - si * g * side, c0 + si * rr + co * g * side]; };
          return { layer: 'CUT_INSIDE', start: p(q1, 1), segs: [p(q2, 1), p(q2, -1).concat(p(q2 + g, 0)), p(q1, -1), p(q1, 1).concat(p(q1 - g, 0))] };
        })), (m.under ? '' : m.n + ' leg cut-outs, leg + ' + m.clr + ' all round') + (m.sBevel ? (m.under ? '' : '; ') + m.sAng + '° mitre under the edge, ' + m.sEdge + ' left (not in the file)' : ''));
      }
    } else if (t === 'mirror' && m.arch) {
      if (m.ring) add('Laser-cut ring', 1, { material: m.ring.t + 'mm mild steel' }, m.ring.t, 'laser', [archShape_('CUT', m, m.ring.inset), archShape_('CUT_INSIDE', m, m.ring.inset + m.ring.w)], m.ring.w + ' wide');
      add('Mirror glass', 1, spec.mirror, spec.mirror.thickness, 'glass', [archShape_('CUT', m, spec.mirror.inset)], 'polished edge');
      add('Back', 1, spec.backing, spec.backing.thickness, 'cnc', [archShape_('CUT', m, spec.backing.inset)]);
    } else if (t === 'mirror') {
      var b1 = Number(spec.backing.thickness), b2 = b1 + Number(spec.mirror.thickness), dep = function (v) { return String(n2(v)).replace('.', '_') + 'MM'; };
      add('Frame', 1, spec.frame, m.Tf, 'cnc', [waveShape_('CUT', m.circles, 0), waveShape_('CUT_INSIDE', m.circles, m.w), waveShape_('POCKET_' + dep(b1) + '_DEEP', m.circles, m.bi), waveShape_('POCKET_' + dep(b2) + '_DEEP', m.circles, m.mi)],
        'seen from the back, joined and glued up first; rebates from the back: ' + b1 + ' deep from the backing line, ' + b2 + ' deep from the mirror line, both to the inside edge');
      add('Backing', 1, spec.backing, b1, 'cnc', [waveShape_('CUT', m.circles, m.bi)]);
      add('Mirror glass', 1, spec.mirror, spec.mirror.thickness, 'glass', [waveShape_('CUT', m.circles, m.mi)], 'polished edge');
    } else if (t === 'desk') {
      if (m.wave) {
        var face = function (nm, q, f0, f1) { add(nm, q, spec.faces, spec.faces.thickness, 'cnc', [waveEdge_(m.fw, m.faceH, f0, f1, m.pitch, m.wave, m.gapR)], 'seen from the front' + (nm === 'Drawer face, middle' ? '' : '; 45° mitre on the outer end' + (m.n === 1 ? 's' : ''))); };
        if (m.n === 1) face('Drawer face', 1, m.flat, m.flat); else { face('Drawer face, left', 1, m.flat, 0); if (m.n > 2) face('Drawer face, middle', m.n - 2, 0, 0); face('Drawer face, right', 1, 0, m.flat); }
        add('Side apron', 2, spec.apron, m.ta, 'cnc', [waveEdge_(m.D, m.A, m.flatS, m.flatS, m.pitch, m.wave, m.gapR)], '45° mitre both ends');
        if (m.waveBack) add('Back apron', 1, spec.apron, m.ta, 'cnc', [waveEdge_(m.W, m.A, m.flat, m.flat, m.pitch, m.wave, m.gapR)], '45° mitre both ends');
      }
    } else if (t === 'chair' && m.arm) add('Back frame', 1, spec.upholstery.base, spec.upholstery.base.thickness, 'cnc', [roundRect_('CUT', m.W, m.H - m.lh, 0)]);
    else if (t === 'chair') {
      var st = spec.seat, bk = spec.back, up = spec.upholstery, wd = spec.wood || { material: '30mm Solid Oak', thickness: 30 }, x0 = (m.W - st.backWidth) / 2, x1 = (m.W - st.frontWidth) / 2;
      var sp = roundedPoly([[x0, 0], [x0 + st.backWidth, 0], [x1 + st.frontWidth, st.depth], [x1, st.depth]], st.cornerRadius || 0, 2), sg = [];
      for (var i = 0; i < 4; i++) { if (i) sg.push(sp[3 * i]); if (st.cornerRadius > 0) sg.push(sp[3 * i + 2].concat(sp[3 * i + 1])); }
      add(m.seatWood ? 'Seat' : 'Seat base', 1, m.seatWood ? wd : up.base, m.seatWood ? wd.thickness : up.base.thickness, 'cnc', [{ layer: 'CUT', start: sp[0], segs: sg }], 'back edge at the top' + (m.seatWood ? '; edges eased' : ''));
      add(m.backWood ? 'Back' : 'Back base', 1, m.backWood ? wd : up.base, m.backWood ? wd.thickness : up.base.thickness, 'cnc', [ovalShape_('CUT', bk.width, bk.height)], m.backWood ? 'edges eased' : '');
    } else if (t === 'freeform') {
      if (m.T) add('Top', 1, spec.top, m.T, 'cnc', [freeShape_('CUT', spec.shape)], 'seen from above');
      add('Sub-base', 1, spec.subBase, m.St, 'cnc', [freeShape_('CUT', spec.shape)], 'seen from above');
      skipped.push('Legs: curved and tapered, shaped from a thick blank. Use the sizes on the workshop sheet.');
    } else if (m.list) {                                 // drawn from parts: shelves, tables on legs, benches, build from parts
      var seen = {};
      m.list.forEach(function (q) {
        var ai = { x: 0, y: 1, z: 2 }[q.axis], sz = [q.w, q.h, q.d], sh = null, th = 0, note = q.note, s3 = sz.slice().sort(function (x, y) { return y - x; });
        if (q.shape === 'round') { var o = ai === 1 ? [q.w, q.d] : ai === 0 ? [q.d, q.h] : [q.w, q.h]; th = sz[ai]; if (th < Math.max(o[0], o[1])) { sh = ovalShape_('CUT', o[0], o[1]); if (q.end > 0) note = 'edge tapers to Ø' + q.end + ' (not in the file)' + (note ? '; ' + note : ''); } }
        else if (q.shape === 'profile') { if (partCut(q).note) { th = sz[ai]; sh = polyShape_('CUT', q.profile.map(function (v) { return [v[0], ai === 1 ? v[1] : -v[1]]; })); } }
        else if (q.shape === 'box' && q.corner > 0 && q.h <= Math.min(q.w, q.d)) { th = q.h; sh = roundRect_('CUT', q.w, q.d, q.corner); note = 'R' + q.corner + ' corners' + (note ? '; ' + note : ''); }
        else if (q.shape === 'box' && q.cnc && !(q.corner > 0)) { th = s3[2]; sh = roundRect_('CUT', s3[0], s3[1], 0); }
        if (!sh) { if (q.cnc && !seen['-' + q.name]) { seen['-' + q.name] = 1; skipped.push(q.name + ': not a flat outline. Use the sizes on the workshop sheet.'); } return; }
        add(q.name, 1, q.mat, th, 'cnc', [sh], note);
        var p = out.pop(), key = function (flip) { return shapePts_(p.shapes[0]).map(function (v) { return Math.round((flip ? p.w - v[0] : v[0]) * 10) + ',' + Math.round(v[1] * 10); }).sort().join(' '); }, id = [q.name, q.code, n2(th), note].join('|'), k1 = id + key(false), k2 = id + key(true), had = seen[k1] || seen[k2];
        if (had) { had.each++; had.qty += jobQty; } else { seen[k1] = p; out.push(p); }     // the same part, or the same turned over
      });
    }
    return { parts: out, skipped: skipped };
  }
  function sheets(spec, opts) {
    LOGO = (opts && opts.logo) || '';
    var tpl = TEMPLATES[spec.template];
    if (!tpl) throw new Error('Unknown template: ' + spec.template);
    var m = tpl.build(spec);
    checkThickness(spec); laminate(m); (m.units || []).forEach(function (u) { laminate(u.m); });
    SCALE = m.scale;
    if (m.units) {   // a unit with another on top: the client sheet shows both, then one workshop sheet per unit
      m.sheetCount = 1 + m.units.length + m.units.filter(function (u) { return u.m.drw; }).length;
      var out = [sheetClient(spec, m, tpl)];
      m.units.forEach(function (u, i) { u.m.sheetCount = m.sheetCount; SCALE = u.m.scale; out.push(sheetWorkshop(u.s, u.m, tpl, i + 2, m.sheetCount, 'WORKSHOP · ' + u.label)); });
      m.units.forEach(function (u) { if (u.m.drw) out.push(sheetDrawers(u.s, u.m, out.length + 1, m.sheetCount)); });
      SCALE = m.scale;
      return { model: m, svgs: out };
    }
    var more = cutRows(m).length > CUT_FIT; m.sheetCount = 2 + (more ? 1 : 0) + (m.ring || m.drw || (m.fam && m.fam.bed) ? 1 : 0);
    var svgs = [sheetClient(spec, m, tpl), sheetWorkshop(spec, m, tpl)];
    if (more) svgs.push(sheetCutMore(spec, m));
    if (m.drw) svgs.push(sheetDrawers(spec, m, m.sheetCount, m.sheetCount));
    if (m.fam && m.fam.bed) svgs.push(sheetUpholstery(spec, m, m.sheetCount, m.sheetCount));
    if (m.ring) svgs.push(sheetLaser(spec, m, m.sheetCount, m.sheetCount));
    return { model: m, svgs: svgs };
  }

  var api = { boxLengths: boxLengths, buildCarcass: buildCarcass, buildPedestal: buildPedestal, buildTable: buildTable, buildMirror: buildMirror, buildDesk: buildDesk, buildChair: buildChair, buildFreeform: buildFreeform, buildParts: buildParts, buildChest: buildChest, chestShell: chestShell, armBand: armBand, renderSheet: function (spec, m, r, opts) { LOGO = (opts && opts.logo) || ''; return renderSheet(spec, m, r); }, matThick: matThick, planeable: planeable, isStone: isStone, expandFamily: expandFamily, cutParts: cutParts, arcBulge: arcBulge_, shapePts: shapePts_, families: Object.keys(FAMILIES), sheets: sheets, split: split, templates: Object.keys(TEMPLATES) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BattenDrawings = api;
})(this);
