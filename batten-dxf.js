/* Batten: cutting files (DXF) of a design's shaped parts, for the CNC and the laser cutters (29 Dec 2026).
 * The shapes come from BattenDrawings.cutParts(spec). Real size in millimetres, cut lines only (no text), closed polylines with
 * true arcs, AutoCAD R12 format: every CNC / laser program opens it. Also a small zip writer for "Download all". */
(function (root) {
  function num(v) { var s = (Math.round(v * 1e4) / 1e4).toFixed(4); return s === '-0.0000' ? '0.0000' : s; }
  function same(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.0005; }
  function vertices(s, BD) {                             // [x, y, bulge to the next one]
    var v = [], p = s.start;
    s.segs.forEach(function (q) { if (same(p, q)) return; v.push([p[0], p[1], q.length > 2 ? BD.arcBulge(p, q) : 0]); p = q; });
    if (!same(p, s.start)) v.push([p[0], p[1], 0]);
    return v;
  }
  function dxf(part, BD) {
    BD = BD || root.BattenDrawings;
    var o = [], put = function () { for (var i = 0; i < arguments.length; i += 2) o.push(String(arguments[i]), String(arguments[i + 1])); }, layers = [];
    part.shapes.forEach(function (s) { if (layers.indexOf(s.layer) === -1) layers.push(s.layer); });
    put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSBASE', 10, '0.0', 20, '0.0', 30, '0.0', 9, '$EXTMIN', 10, '0.0', 20, '0.0', 30, '0.0', 9, '$EXTMAX', 10, num(part.w), 20, num(part.h), 30, '0.0', 0, 'ENDSEC');
    put(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 1, 0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, '0.0', 0, 'ENDTAB');
    put(0, 'TABLE', 2, 'LAYER', 70, layers.length + 1, 0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'CONTINUOUS');
    layers.forEach(function (l, i) { put(0, 'LAYER', 2, l, 70, 0, 62, l === 'CUT' ? 7 : l === 'CUT_INSIDE' ? 1 : i % 2 ? 5 : 3, 6, 'CONTINUOUS'); });
    put(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
    part.shapes.forEach(function (s) {
      if (s.circle) { put(0, 'CIRCLE', 8, s.layer, 10, num(s.circle[0]), 20, num(s.circle[1]), 30, '0.0', 40, num(s.circle[2])); return; }
      put(0, 'POLYLINE', 8, s.layer, 66, 1, 10, '0.0', 20, '0.0', 30, '0.0', 70, 1);
      vertices(s, BD).forEach(function (v) { put(0, 'VERTEX', 8, s.layer, 10, num(v[0]), 20, num(v[1]), 30, '0.0', 42, (Math.abs(v[2]) < 1e-9 ? 0 : v[2]).toFixed(9)); });
      put(0, 'SEQEND', 8, s.layer);
    });
    put(0, 'ENDSEC', 0, 'EOF');
    return o.join('\r\n') + '\r\n';
  }
  function title(spec) { var j = String(spec.job || '').trim(); return ((/^\d+$/.test(j) ? 'Job ' + j : j) + ' ' + (spec.product || '')).trim() || 'Design'; }   // "2 Emily Mirror" reads like two of them
  function fileName(spec, p, BD) {
    BD = BD || root.BattenDrawings;
    var mat = p.material + (BD.matThick(p.material) == null && p.thickness ? ' ' + p.thickness + 'mm' : '');
    return [title(spec), p.name, mat, p.qty + ' off'].filter(Boolean).join(' - ').replace(/Ø/g, 'D').replace(/[\\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').slice(0, 150) + '.dxf';
  }
  function picture(p, BD) {                              // a small picture of the part, in its own proportions
    BD = BD || root.BattenDrawings;
    var pad = Math.max(p.w, p.h) * 0.03, d = p.shapes.map(function (s) { return 'M' + BD.shapePts(s).map(function (v) { return Math.round(v[0] * 10) / 10 + ' ' + Math.round((p.h - v[1]) * 10) / 10; }).join('L') + 'Z'; });
    var solid = p.shapes.map(function (s, i) { return /^CUT/.test(s.layer) ? d[i] : ''; }).join(' '), lines = p.shapes.map(function (s, i) { return /^CUT/.test(s.layer) ? '' : d[i]; }).join(' ');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + [-pad, -pad, p.w + 2 * pad, p.h + 2 * pad].join(' ') + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d="' + solid + '" fill="#e9dcc7" fill-rule="evenodd" stroke="#111" stroke-width="1.2" vector-effect="non-scaling-stroke"/>' + (lines.trim() ? '<path d="' + lines + '" fill="none" stroke="#2f5d6b" stroke-width="1" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/>' : '') + '</svg>';
  }
  // zip without compression: files = [{ name, text }]
  function zip(files, when) {
    var enc = new TextEncoder(), T = [], parts = [], dir = [], off = 0, dt = when || new Date();
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[n] = c >>> 0; }
    function crc(b) { var r = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) r = T[(r ^ b[i]) & 255] ^ (r >>> 8); return (r ^ 0xFFFFFFFF) >>> 0; }
    function rec(list) { var len = 0; list.forEach(function (x) { len += x[0]; }); var v = new DataView(new ArrayBuffer(len)), at = 0; list.forEach(function (x) { if (x[0] === 4) v.setUint32(at, x[1], true); else v.setUint16(at, x[1], true); at += x[0]; }); return new Uint8Array(v.buffer); }
    var time = dt.getHours() << 11 | dt.getMinutes() << 5 | dt.getSeconds() >> 1, date = (dt.getFullYear() - 1980) << 9 | (dt.getMonth() + 1) << 5 | dt.getDate();
    files.forEach(function (f) {
      var nm = enc.encode(f.name), b = enc.encode(f.text), h = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crc(b)], [4, b.length], [4, b.length], [2, nm.length], [2, 0]];
      var loc = rec([[4, 0x04034b50]].concat(h)); parts.push(loc, nm, b);
      dir.push(rec([[4, 0x02014b50], [2, 20]].concat(h).concat([[2, 0], [2, 0], [2, 0], [4, 0], [4, off]])), nm); off += loc.length + nm.length + b.length;
    });
    var size = 0; dir.forEach(function (x) { size += x.length; });
    parts = parts.concat(dir); parts.push(rec([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, off], [2, 0]]));
    var tot = 0; parts.forEach(function (x) { tot += x.length; }); var out = new Uint8Array(tot), p = 0; parts.forEach(function (x) { out.set(x, p); p += x.length; });
    return out;
  }
  // two parts with the same file name get (2), (3) ...
  function files(spec, cut, BD) { var used = {}; return cut.parts.map(function (p) { var n = fileName(spec, p, BD), k = n.toLowerCase(); used[k] = (used[k] || 0) + 1; return { name: used[k] > 1 ? n.replace(/\.dxf$/, ' (' + used[k] + ').dxf') : n, text: dxf(p, BD) }; }); }
  var api = { dxf: dxf, title: title, fileName: fileName, picture: picture, zip: zip, files: files };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BattenDxf = api;
})(this);
