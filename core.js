/* Trail Cue core: GPX parsing, turn-cue generation and the live guide.
   No DOM use here, so the same code runs in the browser and in Node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrailCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const R_EARTH = 6371008.8;
  const DEG = Math.PI / 180;
  const FT = 0.3048;

  /* ---------------- GPX parsing ---------------- */

  function decodeXml(s) {
    if (s == null) return '';
    s = String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    return s
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
      .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16)))
      .replace(/&amp;/g, '&').trim();
  }
  function encodeXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function attr(tag, name) {
    const m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*["\']([^"\']*)["\']', 'i'));
    return m ? parseFloat(m[1]) : NaN;
  }
  function child(body, name) {
    const m = body.match(new RegExp('<(?:\\w+:)?' + name + '\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?' + name + '>', 'i'));
    return m ? decodeXml(m[1]) : '';
  }
  // Points of one element type: <trkpt .../> or <trkpt ...>...</trkpt>
  function points(xml, el) {
    const re = new RegExp('<(?:\\w+:)?' + el + '\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?' + el + '>)', 'gi');
    const out = [];
    let m;
    while ((m = re.exec(xml))) {
      const lat = attr(m[1], 'lat'), lon = attr(m[1], 'lon');
      if (!isFinite(lat) || !isFinite(lon)) continue;
      const body = m[2] || '';
      const ele = parseFloat(child(body, 'ele'));
      out.push({ lat, lon, ele: isFinite(ele) ? ele : null, name: child(body, 'name'), desc: child(body, 'desc') || child(body, 'cmt'), type: child(body, 'type') });
    }
    return out;
  }

  function parseGpx(xml) {
    xml = String(xml || '');
    if (!/<gpx\b/i.test(xml)) throw new Error('That file is not a GPX file.');
    const meta = xml.match(/<metadata\b[^>]*>([\s\S]*?)<\/metadata>/i);
    const trkName = (xml.match(/<trk\b[^>]*>([\s\S]*?)<\/trk>/i) || [])[1];
    let name = (meta && child(meta[1], 'name')) || (trkName && child(trkName.replace(/<trkseg[\s\S]*$/i, ''), 'name')) || '';
    let track = points(xml, 'trkpt');
    if (track.length < 2) track = points(xml, 'rtept');
    if (track.length < 2) throw new Error('No track or route points were found in that file.');
    const wpts = points(xml, 'wpt').filter(w => w.name || w.desc);
    return { name: name || 'Trail', track, waypoints: wpts };
  }

  function toGpx(route, cues) {
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="Trail Cue" xmlns="http://www.topografix.com/GPX/1/1">',
      '<metadata><name>' + encodeXml(route.name) + '</name></metadata>'];
    for (const c of cues) {
      const p = route.at(c.d);
      lines.push('<wpt lat="' + p.lat.toFixed(6) + '" lon="' + p.lon.toFixed(6) + '"><name>' + encodeXml(c.text) + '</name>' +
        (c.note ? '<desc>' + encodeXml(c.note) + '</desc>' : '') + '<type>' + encodeXml(c.kind) + '</type></wpt>');
    }
    lines.push('<trk><name>' + encodeXml(route.name) + '</name><trkseg>');
    for (const p of route.src) lines.push('<trkpt lat="' + p.lat.toFixed(6) + '" lon="' + p.lon.toFixed(6) + '">' + (p.ele != null ? '<ele>' + p.ele.toFixed(1) + '</ele>' : '') + '</trkpt>');
    lines.push('</trkseg></trk></gpx>');
    return lines.join('\n') + '\n';
  }

  /* ---------------- geometry ---------------- */

  function haversine(a, b) {
    const dLat = (b.lat - a.lat) * DEG, dLon = (b.lon - a.lon) * DEG;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  const norm180 = a => { a = ((a + 180) % 360 + 360) % 360 - 180; return a === -180 ? 180 : a; };
  // Bearing in local x (east) / y (north) metres: 0 = north, 90 = east.
  const bearingXY = (a, b) => (Math.atan2(b.x - a.x, b.y - a.y) / DEG + 360) % 360;

  /* A route: the track resampled every STEP metres in a local metric frame. */
  const STEP = 5;
  function buildRoute(parsed, opts) {
    opts = opts || {};
    let src = parsed.track.slice();
    // drop exact duplicates
    src = src.filter((p, i) => i === 0 || p.lat !== src[i - 1].lat || p.lon !== src[i - 1].lon);
    if (opts.reverse) src.reverse();
    const lat0 = src.reduce((s, p) => s + p.lat, 0) / src.length;
    const lon0 = src.reduce((s, p) => s + p.lon, 0) / src.length;
    const mLat = 111132.954 - 559.822 * Math.cos(2 * lat0 * DEG);
    const mLon = 111412.84 * Math.cos(lat0 * DEG) - 93.5 * Math.cos(3 * lat0 * DEG);
    const toXY = (lat, lon) => ({ x: (lon - lon0) * mLon, y: (lat - lat0) * mLat });
    const toLL = (x, y) => ({ lat: lat0 + y / mLat, lon: lon0 + x / mLon });

    function resample(raw) {
      const rawD = [0];
      for (let i = 1; i < raw.length; i++) rawD.push(rawD[i - 1] + Math.hypot(raw[i].x - raw[i - 1].x, raw[i].y - raw[i - 1].y));
      const len = rawD[rawD.length - 1];
      const out = [];
      let j = 0;
      for (let d = 0; d < len; d += STEP) {
        while (j < raw.length - 2 && rawD[j + 1] < d) j++;
        const seg = rawD[j + 1] - rawD[j] || 1;
        const t = (d - rawD[j]) / seg;
        out.push({ x: raw[j].x + (raw[j + 1].x - raw[j].x) * t, y: raw[j].y + (raw[j + 1].y - raw[j].y) * t, d });
      }
      out.push({ x: raw[raw.length - 1].x, y: raw[raw.length - 1].y, d: len });
      return out;
    }
    let pts = resample(src.map(p => toXY(p.lat, p.lon)));
    // remove little GPS knots and spikes (for example where a recording stood still): a path under 15 m that comes back to where it started
    const clean = [pts[0]];
    for (let i = 0; i < pts.length - 1;) {
      let jump = i + 1;
      for (let k = i + 2; k <= Math.min(pts.length - 1, i + 3); k++) if (Math.hypot(pts[k].x - pts[i].x, pts[k].y - pts[i].y) < 3) jump = k;
      if (jump !== i + 1 && i >= 3 && jump + 3 < pts.length) {
        // keep it if the trail really turns back on itself here (the tip of an out-and-back)
        const bin = bearingXY(pts[i - 3], pts[i]), bout = bearingXY(pts[jump], pts[jump + 3]);
        if (Math.abs(norm180(bout - bin)) > 140) jump = i + 1;
      }
      if (jump !== i + 1) clean.push(pts[jump]); else clean.push(pts[i + 1]);
      i = jump;
    }
    if (clean.length >= 2 && clean.length < pts.length) pts = resample(clean);
    const length = pts[pts.length - 1].d;

    const route = {
      name: parsed.name, src, pts, length, reversed: !!opts.reverse, toXY, toLL,
      // point at a distance along the route
      xyAt(d) {
        d = Math.max(0, Math.min(length, d));
        let i = Math.min(pts.length - 2, Math.floor(d / STEP));
        while (i > 0 && pts[i].d > d) i--;
        while (i < pts.length - 2 && pts[i + 1].d < d) i++;
        const a = pts[i], b = pts[i + 1], t = (d - a.d) / ((b.d - a.d) || 1);
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      },
      at(d) { const p = this.xyAt(d); return toLL(p.x, p.y); },
      bearingAt(d, w) { w = w || 10; return bearingXY(this.xyAt(d - w), this.xyAt(d + w)); },
      // nearest point on the route, optionally only between dMin and dMax
      project(p, dMin, dMax) {
        const lo = Math.max(0, Math.floor((dMin == null ? 0 : dMin) / STEP));
        const hi = Math.min(pts.length - 1, Math.ceil((dMax == null ? length : dMax) / STEP));
        let best = null;
        for (let i = lo; i < hi; i++) {
          const a = pts[i], b = pts[i + 1];
          const vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy || 1;
          let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / L2;
          t = Math.max(0, Math.min(1, t));
          const qx = a.x + vx * t, qy = a.y + vy * t;
          const dist = Math.hypot(p.x - qx, p.y - qy);
          if (!best || dist < best.dist - 0.01) best = { dist, d: a.d + (b.d - a.d) * t, x: qx, y: qy };
        }
        return best;
      },
      // all separate passes within r metres of p (for out-and-back routes)
      passes(p, r) {
        const hits = [];
        let cur = null;
        for (let i = 0; i < pts.length; i++) {
          const dist = Math.hypot(pts[i].x - p.x, pts[i].y - p.y);
          if (dist <= r) { if (!cur || dist < cur.dist) cur = { d: pts[i].d, dist }; }
          else if (cur && dist > r + 10) { hits.push(cur); cur = null; }
        }
        if (cur) hits.push(cur);
        return hits;
      }
    };
    return route;
  }

  /* ---------------- cues ---------------- */

  const KINDS = {
    left: { arrow: '←', word: 'Turn left' }, right: { arrow: '→', word: 'Turn right' },
    slightleft: { arrow: '↖', word: 'Bear left' }, slightright: { arrow: '↗', word: 'Bear right' },
    sharpleft: { arrow: '↰', word: 'Sharp left' }, sharpright: { arrow: '↱', word: 'Sharp right' },
    keepleft: { arrow: '↖', word: 'Keep left at the fork' }, keepright: { arrow: '↗', word: 'Keep right at the fork' },
    straight: { arrow: '↑', word: 'Keep straight' }, uturn: { arrow: '↶', word: 'Make a U-turn' },
    caution: { arrow: '!', word: 'Caution' }, note: { arrow: 'i', word: 'Note' },
    start: { arrow: '●', word: 'Start' }, finish: { arrow: '✓', word: 'Finish' }
  };
  const TURN_KINDS = ['left', 'right', 'slightleft', 'slightright', 'sharpleft', 'sharpright', 'keepleft', 'keepright', 'straight', 'uturn'];
  const FLIP = { left: 'right', right: 'left', slightleft: 'slightright', slightright: 'slightleft', sharpleft: 'sharpright', sharpright: 'sharpleft', keepleft: 'keepright', keepright: 'keepleft' };

  function kindFromText(type, name) {
    const t = String(type || '').toLowerCase().replace(/[\s_-]/g, '');
    if (KINDS[t]) return t;
    const s = (t + ' ' + String(name || '')).toLowerCase();
    if (/u-?turn|turn around/.test(s)) return 'uturn';
    if (/keep left|stay left/.test(s)) return 'keepleft';
    if (/keep right|stay right/.test(s)) return 'keepright';
    if (/sharp left/.test(s)) return 'sharpleft';
    if (/sharp right/.test(s)) return 'sharpright';
    if (/bear left|slight left/.test(s)) return 'slightleft';
    if (/bear right|slight right/.test(s)) return 'slightright';
    if (/\bleft\b/.test(s)) return 'left';
    if (/\bright\b/.test(s)) return 'right';
    if (/straight|continue/.test(s)) return 'straight';
    if (/caution|danger|steep|drop|root|rock|walk/.test(s)) return 'caution';
    return 'note';
  }

  // Turn angle at distance d: + is right, - is left.
  function turnAngle(route, d, w) {
    const a = route.xyAt(d - w), b = route.xyAt(d), c = route.xyAt(d + w);
    return norm180(bearingXY(b, c) - bearingXY(a, b));
  }

  function classify(angle) {
    const a = Math.abs(angle), side = angle > 0 ? 'right' : 'left';
    if (a >= 150) return 'uturn';
    if (a >= 115) return 'sharp' + side;
    if (a >= 60) return side;
    return 'slight' + side;
  }

  const SENS = { low: { min: 75, w: 25 }, medium: { min: 55, w: 20 }, high: { min: 38, w: 15 } };

  function autoCues(route, sensitivity) {
    const cfg = SENS[sensitivity] || SENS.medium;
    if (sensitivity === 'off') return [];
    const L = route.length, cues = [];
    const step = STEP;
    const ang = [];
    for (let d = 0; d <= L; d += step) ang.push({ d, a: (d < cfg.w || d > L - cfg.w) ? 0 : turnAngle(route, d, cfg.w) });
    // local maxima of |angle| over a 30 m neighbourhood
    for (let i = 0; i < ang.length; i++) {
      const v = Math.abs(ang[i].a);
      if (v < cfg.min) continue;
      let isMax = true;
      for (let k = Math.max(0, i - 6); k <= Math.min(ang.length - 1, i + 6); k++) {
        if (k !== i && (Math.abs(ang[k].a) > v || (Math.abs(ang[k].a) === v && k < i))) { isMax = false; break; }
      }
      if (!isMax) continue;
      cues.push({ d: ang[i].d, kind: classify(ang[i].a), auto: true, angle: Math.round(ang[i].a) });
    }
    // junctions: where the route starts or stops running over another part of itself
    const near = [];
    for (let i = 0; i < route.pts.length; i++) {
      const p = route.pts[i];
      let hit = false;
      for (let k = 0; k < route.pts.length; k += 1) {
        const q = route.pts[k];
        if (Math.abs(q.d - p.d) < 60) continue;
        if (Math.abs(q.x - p.x) < 9 && Math.abs(q.y - p.y) < 9 && Math.hypot(q.x - p.x, q.y - p.y) < 9) { hit = true; break; }
      }
      near.push(hit);
    }
    for (let i = 1; i < near.length; i++) {
      if (near[i] === near[i - 1]) continue;
      // require the change to last at least 25 m so GPS wobble does not create junctions
      let stable = true;
      for (let k = i; k < Math.min(near.length, i + 5); k++) if (near[k] !== near[i]) { stable = false; break; }
      if (!stable) continue;
      const d = route.pts[i].d;
      if (d < 20 || d > L - 20) continue;
      const a = turnAngle(route, d, 15);
      let kind;
      if (Math.abs(a) < 20) kind = 'straight';
      else if (Math.abs(a) < 60) kind = a > 0 ? 'keepright' : 'keepleft';
      else kind = classify(a);
      cues.push({ d, kind, auto: true, junction: true, angle: Math.round(a) });
    }
    cues.sort((a, b) => a.d - b.d);
    // the start of an out-and-back overlap right after a U-turn is not a junction
    for (let i = cues.length - 1; i >= 0; i--) {
      const c = cues[i];
      if (c.junction && cues.some(u => u.kind === 'uturn' && c.d > u.d - 20 && c.d - u.d < 90)) cues.splice(i, 1);
    }
    // merge cues closer than 25 m: keep the junction or the bigger turn
    const out = [];
    for (const c of cues) {
      const prev = out[out.length - 1];
      if (prev && c.d - prev.d < 25) {
        const score = x => (x.junction ? 1000 : 0) + Math.abs(x.angle);
        if (score(c) > score(prev)) out[out.length - 1] = c;
        continue;
      }
      out.push(c);
    }
    return out.map(c => ({ ...c, text: defaultText(c) }));
  }

  function defaultText(c) {
    if (c.junction && c.kind === 'straight') return 'Keep straight at the junction';
    if (c.junction && /^(left|right|sharpleft|sharpright)$/.test(c.kind)) return KINDS[c.kind].word + ' at the junction';
    return KINDS[c.kind] ? KINDS[c.kind].word : 'Note';
  }

  // Waypoints from the GPX become cues, placed in file order along the route.
  function waypointCues(route, waypoints) {
    const out = [];
    let last = -1;
    for (const w of waypoints) {
      const p = route.toXY(w.lat, w.lon);
      const passes = route.passes(p, 30).filter(h => h.d > last - 5);
      let hit = passes[0];
      if (!hit) { const any = route.passes(p, 30); hit = any[0]; }
      if (!hit) continue; // waypoint is far from the trail
      last = hit.d;
      let kind = kindFromText(w.type, w.name);
      let text = w.name || KINDS[kind].word;
      if (route.reversed && TURN_KINDS.includes(kind)) continue; // its direction no longer applies
      out.push({ d: hit.d, kind, text, note: w.desc || '', fromFile: true });
    }
    return out;
  }

  function makeCues(route, waypoints, sensitivity) {
    const fileCues = waypointCues(route, waypoints || []);
    const auto = autoCues(route, sensitivity).filter(a => !fileCues.some(f => Math.abs(f.d - a.d) < 60));
    const cues = fileCues.concat(auto).sort((a, b) => a.d - b.d);
    if (!cues.some(c => c.d > route.length - 30 && c.kind === 'finish')) {
      cues.push({ d: route.length, kind: 'finish', text: isLoop(route) ? 'Loop complete' : 'End of the route', auto: true });
    }
    return cues;
  }

  function isLoop(route) {
    const a = route.pts[0], b = route.pts[route.pts.length - 1];
    return Math.hypot(a.x - b.x, a.y - b.y) < 40;
  }

  /* ---------------- formatting ---------------- */

  function fmtDist(m, units) {
    if (units === 'metric') return m < 950 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1) + ' km';
    const ft = m / FT;
    if (ft < 1000) return (ft < 100 ? Math.round(ft / 10) * 10 : Math.round(ft / 50) * 50) + ' ft';
    return (m / 1609.344).toFixed(m < 16093 ? 1 : 0) + ' mi';
  }
  function spokenDist(m, units) {
    return fmtDist(m, units).replace(/ ft$/, ' feet').replace(/ mi$/, ' miles').replace(/ km$/, ' kilometers').replace(/ m$/, ' meters').replace(/^1\.0 miles/, 'one mile');
  }
  function clockSide(rel) {
    rel = norm180(rel);
    if (Math.abs(rel) < 30) return 'ahead of you';
    if (Math.abs(rel) > 150) return 'behind you';
    return rel > 0 ? 'to your right' : 'to your left';
  }

  /* ---------------- the live guide ---------------- */
  /* Feed it GPS fixes; it returns events for the screen and the voice. */

  function Guide(route, cues, opts) {
    this.route = route;
    this.cues = cues.slice().sort((a, b) => a.d - b.d).map(c => ({ ...c }));
    this.o = Object.assign({ units: 'imperial', offRoute: 30, farM: 75, nearM: 25, maxAccuracy: 50 }, opts || {});
    this.s = null; // distance along the route
    this.lastFix = null;
    this.moveRef = null;
    this.state = 'searching';
    this.wrongCount = 0;
    this.offCount = 0;
    this.lastOffSpeak = 0;
    this.lostSince = null;
    this.finished = false;
  }

  Guide.prototype.setOptions = function (o) { Object.assign(this.o, o); };

  Guide.prototype.nextCue = function () {
    if (this.s == null) return null;
    return this.cues.find(c => !c.passed && c.d >= this.s - 3) || null;
  };

  Guide.prototype.cueSpeech = function (c, withDistance) {
    const u = this.o.units;
    // notes in brackets, like "(likely)", are for the screen only
    let words = (c.text || KINDS[c.kind].word).replace(/\s*\([^)]*\)/g, '').trim() || KINDS[c.kind].word;
    const i = this.cues.indexOf(c), n = this.cues[i + 1];
    if (n && n.d - c.d < 60 && TURN_KINDS.includes(n.kind) && TURN_KINDS.includes(c.kind) && !/then/i.test(words)) {
      words += ', then ' + (KINDS[n.kind].word.replace(/^Turn /, '').replace(/^Keep straight$/, 'straight').toLowerCase());
    }
    if (withDistance) {
      if (TURN_KINDS.includes(c.kind)) return 'In ' + spokenDist(c.d - this.s, u) + ', ' + lc(words) + '.';
      return lc0(words) + ' in ' + spokenDist(c.d - this.s, u) + '.';
    }
    return words.replace(/\.?$/, '.');
  };
  const lc = s => s.charAt(0).toLowerCase() + s.slice(1);
  const lc0 = s => s;

  Guide.prototype.update = function (fix) {
    // fix: {lat, lon, accuracy, t (ms)}
    const ev = { say: [], state: null };
    const R = this.route, o = this.o;
    if (fix.accuracy != null && fix.accuracy > o.maxAccuracy) {
      ev.state = 'weak';
      ev.weak = true;
      return this.snapshot(ev, fix);
    }
    const p = R.toXY(fix.lat, fix.lon);

    // movement direction from fixes at least 8 m apart
    let moveBearing = null;
    let moved = false;
    if (!this.moveRef) this.moveRef = p;
    else if (Math.hypot(p.x - this.moveRef.x, p.y - this.moveRef.y) >= 8) {
      moveBearing = bearingXY(this.moveRef, p);
      this.moveRef = p;
      moved = true;
    }
    if (moveBearing != null) this.heading = moveBearing;

    let m;
    if (this.s == null || this.lostSince != null && fix.t - this.lostSince > 20000) {
      // global search; prefer the earliest pass on out-and-back sections
      const best = R.project(p);
      if (best && best.dist < o.offRoute) {
        const passes = R.passes(p, Math.max(15, best.dist + 5));
        m = passes.length ? R.project(p, passes[0].d - 15, passes[0].d + 15) : best;
        if (this.s != null && passes.length > 1) {
          // pick the pass closest to where we last were
          passes.sort((a, b) => Math.abs(a.d - this.s) - Math.abs(b.d - this.s));
          m = R.project(p, passes[0].d - 15, passes[0].d + 15);
        }
      } else m = best;
    } else {
      const ahead = 120 + (fix.speed || 4) * 10;
      // prefer the part of the route ahead; only fall back if clearly closer behind
      let fwd = R.project(p, this.s, this.s + ahead);
      // on out-and-back trails the way back lies on the same line: take the nearer-in-distance pass
      if (fwd && fwd.d - this.s > 25) {
        const closer = R.project(p, this.s, fwd.d - 20);
        if (closer && closer.dist < fwd.dist + 6) fwd = closer;
      }
      const back = R.project(p, this.s - 40, this.s);
      m = !fwd ? back : !back ? fwd : (back.dist < fwd.dist - 6 ? back : fwd);
      if (!m || m.dist > o.offRoute) {
        const g = R.project(p);
        if (g && g.dist < (m ? m.dist : Infinity) - 10) m = g.dist < o.offRoute ? g : m;
      }
    }
    if (!m) return this.snapshot(ev, fix);
    this.cross = m.dist;
    this.nearest = m;

    if (m.dist > o.offRoute) {
      this.offCount++;
      if (this.lostSince == null) this.lostSince = fix.t;
      if (this.offCount >= 2) {
        const was = this.state;
        this.state = 'off';
        const toRoute = bearingXY(p, m);
        const side = this.heading != null ? clockSide(toRoute - this.heading) : 'nearby';
        ev.offDir = side;
        if (was !== 'off' || fix.t - this.lastOffSpeak > 30000) {
          ev.say.push({ text: 'Off route. The trail is ' + spokenDist(m.dist, o.units) + ' ' + side + '.', pri: 2 });
          this.lastOffSpeak = fix.t;
        }
      }
      this.lastFix = fix;
      return this.snapshot(ev, fix);
    }

    // on route
    if (this.state === 'off') ev.say.push({ text: 'Back on route.', pri: 2 });
    this.offCount = 0;
    this.lostSince = null;
    const prevS = this.s;
    // ignore small backward jitter
    this.s = (prevS != null && m.d < prevS && prevS - m.d < 8) ? prevS : m.d;
    if (prevS == null) {
      this.state = 'on';
      ev.say.push({ text: this.s < 30 ? 'On the route. Let\'s go.' : 'On the route, ' + spokenDist(R.length - this.s, o.units) + ' to go.', pri: 1 });
    }

    // wrong way: you moved, but your place on the route went backward
    if (!this.wrongRef) this.wrongRef = { p, s: this.s };
    const movedFar = Math.hypot(p.x - this.wrongRef.p.x, p.y - this.wrongRef.p.y) >= 15;
    const nearUturn = this.cues.some(c => c.kind === 'uturn' && Math.abs(c.d - this.s) < 50);
    if (movedFar && nearUturn) this.wrongRef = { p, s: this.s };
    else if (movedFar) {
      const ds = this.s - this.wrongRef.s;
      if (ds < -8) this.wrongCount++;
      else if (ds > 5) this.wrongCount = 0;
      this.wrongRef = { p, s: this.s };
      if (this.wrongCount === 3) ev.say.push({ text: 'You are riding the route backward. Turn around, or use Reverse route.', pri: 2 });
      if (this.wrongCount === 0 && this.state === 'wrong') ev.say.push({ text: 'Right direction again.', pri: 1 });
      this.state = this.wrongCount >= 3 ? 'wrong' : 'on';
    } else if (this.state !== 'wrong') this.state = 'on';

    // cues
    for (const c of this.cues) {
      if (c.passed) continue;
      const dist = c.d - this.s;
      if (dist < -8) { c.passed = true; continue; }
      if (this.state === 'wrong') break;
      if (dist <= o.nearM) {
        if (!c.saidNear) {
          c.saidNear = c.saidFar = true;
          ev.say.push({ text: this.cueSpeech(c, false), pri: 1 });
          if (c.kind === 'finish') this.finished = true;
        }
      } else if (dist <= o.farM && !c.saidFar && TURN_KINDS.includes(c.kind)) {
        // only give the early warning if there is room before the near one
        c.saidFar = true;
        if (dist > o.nearM + 15) ev.say.push({ text: this.cueSpeech(c, true), pri: 0 });
      }
      break; // only the next cue matters
    }
    this.lastFix = fix;
    return this.snapshot(ev, fix);
  };

  Guide.prototype.snapshot = function (ev, fix) {
    ev.state = ev.state || this.state;
    ev.s = this.s;
    ev.remaining = this.s == null ? null : Math.max(0, this.route.length - this.s);
    ev.cross = this.cross;
    ev.next = this.nextCue();
    ev.nextDist = ev.next ? Math.max(0, ev.next.d - this.s) : null;
    ev.accuracy = fix.accuracy;
    ev.finished = this.finished;
    return ev;
  };

  Guide.prototype.reset = function () {
    this.s = null; this.state = 'searching'; this.moveRef = null; this.wrongRef = null; this.wrongCount = 0; this.offCount = 0; this.lostSince = null; this.finished = false;
    for (const c of this.cues) { c.passed = c.saidFar = c.saidNear = false; }
  };

  /* ---------------- way back to the trailhead ---------------- */
  // Shortest way back to the start along the trail from where you are (p in route metres).
  // Looks at every pass of the route through this spot, and on a loop also forward to the finish.
  function returnRoute(route, p, cues, heading) {
    let passes = route.passes(p, 20);
    if (!passes.length) { const m = route.project(p); if (!m) return null; passes = [{ d: m.d }]; }
    const loop = isLoop(route);
    let best = null;
    for (const h of passes) {
      const m = route.project(p, h.d - 15, h.d + 15) || { d: h.d };
      if (!best || m.d < best.len) best = { d: m.d, fwd: false, len: m.d };
      if (loop && route.length - m.d < best.len) best = { d: m.d, fwd: true, len: route.length - m.d };
    }
    const s = best.d, cur = route.xyAt(s);
    let pts = route.pts.filter(q => best.fwd ? q.d > s + 1 : q.d < s - 1).map(q => ({ x: q.x, y: q.y }));
    pts = best.fwd ? [cur].concat(pts) : pts.concat([cur]).reverse();
    if (pts.length < 2) pts = [cur, route.xyAt(0)];
    const track = pts.map(q => { const ll = route.toLL(q.x, q.y); return { lat: ll.lat, lon: ll.lon, ele: null }; });
    const r2 = buildRoute({ name: 'Back to the trailhead', track, waypoints: [] });
    const keep = [];
    for (const c of cues || []) {
      if (c.kind === 'finish' || c.kind === 'start') continue;
      if (best.fwd && c.d > s + 5) keep.push({ ...c, d: c.d - s });
      // riding a stretch backward: left and right swap, and trail names may no longer fit
      if (!best.fwd && c.d < s - 5 && c.kind !== 'uturn') {
        if (TURN_KINDS.includes(c.kind)) { const k = FLIP[c.kind] || c.kind; keep.push({ d: s - c.d, kind: k, text: KINDS[k].word, auto: true }); }
        else keep.push({ ...c, d: s - c.d });
      }
    }
    const auto = autoCues(r2, 'medium').filter(a => !keep.some(k => Math.abs(k.d - a.d) < 50));
    const out = keep.concat(auto).filter(c => c.d < r2.length - 20).sort((a, b) => a.d - b.d);
    // tell the rider to turn around if they are heading the other way
    let turnAround = false;
    if (heading != null) turnAround = Math.abs(norm180(heading - r2.bearingAt(Math.min(15, r2.length / 2), 10))) > 110;
    if (turnAround) out.unshift({ d: 0, kind: 'uturn', text: 'Turn around', auto: true });
    out.push({ d: r2.length, kind: 'finish', text: 'You are back at the trailhead', auto: true });
    return { route: r2, cues: out, length: r2.length, ahead: best.fwd, turnAround };
  }

  // Straight-line distance and compass bearing from p to the trailhead (route start), in route metres.
  function toTrailhead(route, p) {
    const s = route.pts[0];
    return { dist: Math.hypot(s.x - p.x, s.y - p.y), bearing: bearingXY(p, s) };
  }
  const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const compass = b => COMPASS[Math.round(((b % 360) + 360) % 360 / 45) % 8];

  return { returnRoute, toTrailhead, compass, clockSide, norm180, parseGpx, toGpx, buildRoute, makeCues, autoCues, waypointCues, Guide, KINDS, TURN_KINDS, FLIP, fmtDist, spokenDist, haversine, kindFromText, isLoop, FT };
});
