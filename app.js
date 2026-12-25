/* Trail Cue app: screens, GPS, voice, map, preview rides. Logic lives in core.js. */
(function () {
  'use strict';
  const T = window.TrailCore;
  const C = window.TrailConditions;
  const $ = id => document.getElementById(id);
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('tc.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('tc.' + k, JSON.stringify(v)); return true; } catch (e) { toast('This phone is out of storage for saved trails.'); return false; } },
    del(k) { try { localStorage.removeItem('tc.' + k); } catch (e) {} }
  };

  /* ---------------- state ---------------- */
  const settings = Object.assign({ voice: 'on', units: 'imperial', far: 75, off: 30, mapStyle: 'sat' }, LS.get('settings', {}));
  let parsed = null, routeId = null, route = null, cues = [], guide = null;
  let watchId = null, sim = null, wakeLock = null, muted = false, mapMode = 'track', lastEv = null, lastFix = null, trail = [];

  /* ---------------- saved trails ---------------- */
  function hashRoute(p) {
    const a = p.track[0], b = p.track[p.track.length - 1];
    const s = [p.track.length, a.lat.toFixed(5), a.lon.toFixed(5), b.lat.toFixed(5), b.lon.toFixed(5)].join(',');
    let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 'r' + h.toString(36);
  }
  // keep the stored copy small: drop points less than 2 m apart
  function compact(p) {
    const t = [];
    for (const q of p.track) {
      const l = t[t.length - 1];
      if (l && T.haversine(l, q) < 2) continue;
      t.push({ lat: +q.lat.toFixed(6), lon: +q.lon.toFixed(6), ele: q.ele == null ? null : +q.ele.toFixed(1) });
    }
    const last = p.track[p.track.length - 1];
    if (t[t.length - 1] !== last) t.push({ lat: +last.lat.toFixed(6), lon: +last.lon.toFixed(6), ele: null });
    return { id: hashRoute(p), name: p.name, track: t, waypoints: p.waypoints.map(w => ({ lat: w.lat, lon: w.lon, name: w.name, desc: w.desc, type: w.type })) };
  }
  function savedList() { return LS.get('list', []); }
  function saveTrail(p) {
    const id = hashRoute(p);
    const list = savedList().filter(x => x.id !== id);
    list.unshift({ id, name: p.name, at: Date.now() });
    while (list.length > 12) { const old = list.pop(); LS.del('trail.' + old.id); }
    if (LS.set('trail.' + id, compact(p))) LS.set('list', list);
    return id;
  }
  function renderSaved() {
    const box = $('saved'); box.textContent = '';
    for (const x of savedList()) {
      if (x.id === routeId) continue;
      const b = document.createElement('button'); b.className = 'btn ghost';
      const n = document.createElement('b'); n.textContent = x.name;
      const s = document.createElement('span'); s.textContent = new Date(x.at).toLocaleDateString();
      b.append(n, s);
      b.onclick = () => { const p = LS.get('trail.' + x.id, null); if (p) openParsed(p, false); };
      box.append(b);
    }
  }

  /* ---------------- loading ---------------- */
  function showErr(m) { const e = $('loadErr'); e.textContent = m; e.hidden = !m; }
  $('file').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => { try { const p = T.parseGpx(r.result); if (!p.name || p.name === 'Trail') p.name = f.name.replace(/\.gpx$/i, ''); openParsed(p, true); } catch (err) { showErr(err.message); } };
    r.onerror = () => showErr('That file could not be read.');
    r.readAsText(f);
    e.target.value = '';
  });
  document.querySelectorAll('.btn.sample').forEach(b => b.onclick = () => {
    fetch(b.dataset.gpx).then(r => { if (!r.ok) throw new Error('The sample could not load.'); return r.text(); })
      .then(x => openParsed(T.parseGpx(x), true)).catch(e => showErr(e.message));
  });

  function openParsed(p, save, quiet) {
    showErr('');
    parsed = p;
    routeId = save ? saveTrail(p) : (p.id || hashRoute(p));
    const pref = LS.get('pref.' + routeId, {});
    $('dir').value = pref.dir || 'fwd';
    $('sens').value = pref.sens || 'medium';
    LS.set('last', routeId);
    rebuild();
    $('routeCard').hidden = false;
    renderSaved();
    if (!quiet) $('routeCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function cueKey() { return 'cues.' + routeId + '.' + $('dir').value; }
  function rebuild() {
    if (!parsed) return;
    route = T.buildRoute(parsed, { reverse: $('dir').value === 'rev' });
    const edited = LS.get(cueKey(), null);
    cues = edited ? edited.filter(c => c.d >= 0 && c.d <= route.length + 1) : T.makeCues(route, parsed.waypoints, $('sens').value);
    $('rName').textContent = parsed.name;
    $('rStats').textContent = T.fmtDist(route.length, settings.units) + (T.isLoop(route) ? ' loop' : ' one way') + ' · ' + cues.length + ' cues' + (edited ? ' (edited)' : '');
    $('cueCount').textContent = cues.length;
    $('sens').disabled = !!edited;
    drawPreview();
    loadConditions();
  }
  ['dir', 'sens'].forEach(id => $(id).addEventListener('change', () => { LS.set('pref.' + routeId, { dir: $('dir').value, sens: $('sens').value }); rebuild(); }));
  $('delRoute').onclick = () => {
    if (!routeId || !confirm('Remove this trail and its cues from this phone?')) return;
    LS.del('trail.' + routeId); LS.del('cues.' + routeId + '.fwd'); LS.del('cues.' + routeId + '.rev'); LS.del('pref.' + routeId);
    LS.set('list', savedList().filter(x => x.id !== routeId)); LS.del('last');
    parsed = route = null; routeId = null; $('routeCard').hidden = true; renderSaved();
  };
  $('export').onclick = () => {
    const blob = new Blob([T.toGpx(route, cues)], { type: 'application/gpx+xml' });
    const name = (parsed.name || 'trail').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + ($('dir').value === 'rev' ? '-reversed' : '') + '.gpx';
    const file = new File([blob], name, { type: 'application/gpx+xml' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: name }).catch(() => {});
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
  };

  /* ---------------- settings ---------------- */
  ['voice', 'units', 'far', 'off', 'mapStyle'].forEach(k => {
    const el = $(k); el.value = String(settings[k]);
    el.addEventListener('change', () => { settings[k] = (k === 'far' || k === 'off') ? +el.value : el.value; LS.set('settings', settings); if (route) rebuild(); if (guide) guide.setOptions(gOpts()); $('saveMap').hidden = settings.mapStyle !== 'sat'; });
  });
  const gOpts = () => ({ units: settings.units, farM: settings.far, offRoute: settings.off });
  $('testVoice').onclick = () => { unlockSpeech(); say('Turn left onto Aqua in 250 feet.', 2, true); };

  /* ---------------- voice ---------------- */
  let voiceObj = null, speechOk = 'speechSynthesis' in window;
  function pickVoice() {
    if (!speechOk) return;
    const vs = speechSynthesis.getVoices();
    voiceObj = vs.find(v => /en-US/i.test(v.lang) && /Samantha|Ava|Allison|Google US/i.test(v.name)) || vs.find(v => /^en[-_]US/i.test(v.lang)) || vs.find(v => /^en/i.test(v.lang)) || null;
  }
  if (speechOk) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  function unlockSpeech() { if (speechOk) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } }
  let speakingPri = -1;
  function say(text, pri, force) {
    if (!speechOk || (!force && (settings.voice === 'off' || muted))) return;
    if (speechSynthesis.speaking && pri < speakingPri) return; // don't cut off something more important
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (voiceObj) u.voice = voiceObj;
    u.lang = (voiceObj && voiceObj.lang) || 'en-US';
    u.rate = 1.02; u.volume = 1;
    speakingPri = pri;
    u.onend = () => { speakingPri = -1; };
    speechSynthesis.speak(u);
  }

  /* ---------------- screens ---------------- */
  function show(id) { document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id)); window.scrollTo(0, 0); }
  let toastT;
  function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3200); }

  /* ---------------- ride ---------------- */
  async function keepAwake() {
    try { if ('wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); } } catch (e) { wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (watchId != null || sim) && !wakeLock) keepAwake();
    if (document.visibilityState === 'visible') wakeLock = wakeLock && !wakeLock.released ? wakeLock : null;
  });

  function beginRide(simulated) {
    if (!route) return;
    unlockSpeech();
    guide = new T.Guide(route, cues, gOpts());
    lastEv = null; lastFix = null; trail = [];
    $('simCtl').hidden = !simulated;
    $('banner').hidden = true;
    $('cueBox').classList.remove('now');
    setCue('•', simulated ? 'Preview' : 'Finding GPS…', simulated ? 'Riding the trail for you' : 'Allow location if asked', '');
    show('ride');
    sizeMap();
    keepAwake();
    if (simulated) startSim();
    else startGps();
    loadConditions();
    condTimer = setInterval(() => loadConditions(true), 15 * 60e3);
    sunsetSaid = false; alertsSaid = new Set();
  }
  $('start').onclick = () => beginRide(false);
  $('sim').onclick = () => beginRide(true);
  $('stop').onclick = () => endRide();
  $('mute').onclick = () => { muted = !muted; $('mute').textContent = muted ? 'Unmute' : 'Mute'; if (muted && speechOk) speechSynthesis.cancel(); };

  /* ---------------- weather and trail status ---------------- */
  // Weather: Open-Meteo (free, no key). Alerts: US National Weather Service. Trail status: links to each park's own source.
  const cond = { key: null, at: 0, data: null, alerts: null, err: null, loading: false };
  let condTimer = null, sunsetSaid = false, alertsSaid = new Set();
  const fmtTime = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function getJson(url, ms) {
    const ac = 'AbortController' in window ? new AbortController() : null;
    const t = setTimeout(() => ac && ac.abort(), ms);
    return fetch(url, ac ? { signal: ac.signal, headers: { Accept: 'application/json, application/geo+json' } } : {})
      .then(r => { clearTimeout(t); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  async function loadConditions(force) {
    if (!route) return;
    const base = home && home.orig ? home.orig.route : route;
    const s = base.at(0), key = routeId + '.' + settings.units;
    if (!force && cond.key === key && Date.now() - cond.at < 10 * 60e3) { renderCond(); return; }
    if (cond.key !== key) { cond.data = null; cond.alerts = null; cond.at = 0; }
    cond.key = key; cond.loading = true; renderCond();
    try {
      let w;
      try { w = await getJson(C.weatherUrl(s.lat, s.lon, settings.units), 12000); }
      catch (e) { if (navigator.onLine === false || !/HTTP 4/.test(e.message)) throw e; w = await getJson(C.weatherUrl(s.lat, s.lon, settings.units, true), 12000); }
      cond.data = C.summarize(w, Date.now(), settings.units); cond.at = Date.now(); cond.err = null;
      LS.set('wx.' + key, { w, at: cond.at });
    } catch (e) {
      cond.err = navigator.onLine === false ? 'offline' : 'failed';
      const old = LS.get('wx.' + key, null);
      if (old && !cond.data) { cond.data = C.summarize(old.w, Date.now(), settings.units); cond.at = old.at; }
    }
    try { cond.alerts = C.summarizeAlerts(await getJson(C.alertsUrl(s.lat, s.lon), 12000)); }
    catch (e) { if (!cond.alerts) cond.alerts = null; }
    cond.loading = false;
    renderCond();
  }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function renderCond() {
    const box = $('cond'); box.textContent = '';
    if (!route) return;
    const base = home && home.orig ? home.orig.route : route;
    const s = base.at(0), src = C.statusSource(s.lat, s.lon, parsed && parsed.name);
    box.append(el('h3', null, 'Conditions at the trailhead'));
    const d = cond.data;
    if (d) {
      const now = el('div');
      now.append(el('span', 'big', d.now.temp), document.createTextNode(d.now.text + (d.now.feels ? ' · feels like ' + d.now.feels : '') + ' · wind ' + d.now.wind + (d.now.gust ? ', gusts ' + d.now.gust : '')));
      box.append(now);
      if (d.next.length) {
        const r = el('div', 'row'); r.style.display = 'flex';
        d.next.forEach(x => r.append(el('span', 'hr', fmtTime(x.t) + ' ' + x.temp + (x.prob != null ? ' · ' + x.prob + '% rain' : ''))));
        box.append(r);
      }
      box.append(el('div', null, 'Rain in the last 48 hours: ' + d.rain48Text + (d.sunset ? ' · Sunset ' + fmtTime(d.sunset) : '')));
      d.warnings.forEach(w => box.append(el('div', 'warn', w)));
    } else if (cond.loading) box.append(el('div', null, 'Loading the weather…'));
    if (cond.alerts) cond.alerts.forEach(a => box.append(el('div', 'alert', 'National Weather Service: ' + a.event + (a.ends ? ' until ' + fmtTime(a.ends) : ''))));
    if (cond.err) box.append(el('div', 'warn', (cond.err === 'offline' ? 'No signal, so the weather could not load.' : 'The weather could not load right now.') +
      (d ? ' Showing what was checked at ' + fmtTime(cond.at) + '.' : '') + ' The cues, voice and Help still work.'));
    const st = el('div'); st.style.marginTop = '8px';
    if (src) {
      st.append(document.createTextNode('Trail status: '));
      const a = el('a', null, src.source); a.href = src.url; a.target = '_blank'; a.rel = 'noopener';
      st.append(a, document.createTextNode(src.official ? '' : ' (not official)'));
      if (src.note) st.append(el('small', null, src.note));
    } else st.textContent = 'No trail status source is known for this trail. Check the park or Trailforks before you ride.';
    box.append(st);
    box.append(el('small', null, 'Weather from Open-Meteo' + (cond.at ? ', checked ' + fmtTime(cond.at) : '') + '. Alerts from the National Weather Service.'));
    // ride screen chip
    const chip = $('wxChip');
    if (d) {
      chip.hidden = false;
      chip.textContent = d.now.temp + ' · ' + d.next.reduce((m, x) => Math.max(m, x.prob || 0), 0) + '% rain' + (d.sunset ? ' · sunset ' + fmtTime(d.sunset) : '') + (cond.err ? ' · offline' : '');
    } else chip.hidden = true;
  }
  $('wxChip').onclick = () => {
    const d = cond.data; if (!d) return;
    toast(d.now.text + ', ' + d.now.temp + ', wind ' + d.now.wind + '. ' + (d.warnings[0] || 'No weather warnings.') + (cond.err ? ' Checked at ' + fmtTime(cond.at) + '.' : ''));
  };
  // spoken heads-ups during a ride
  function rideTimeChecks() {
    const d = cond.data, now = Date.now();
    if (d && d.sunset && !sunsetSaid && d.sunset - now < 30 * 60e3 && d.sunset - now > 0) { sunsetSaid = true; say('Sunset in ' + Math.max(1, Math.round((d.sunset - now) / 60e3)) + ' minutes.', 2); }
    if (cond.alerts) cond.alerts.forEach(a => { if (!alertsSaid.has(a.event)) { alertsSaid.add(a.event); say('Weather alert: ' + a.event + '.', 2); } });
  }

  /* ---------------- help: way back, 911, location ---------------- */
  let home = null;
  $('helpBtn').onclick = () => { $('goHome').textContent = home ? 'Stop guiding back' : 'Guide me back to the trailhead'; if (lastFix) updateLocation(lastFix); $('help').hidden = false; };
  $('helpX').onclick = () => { $('help').hidden = true; };
  $('homeStop').onclick = () => stopHome();
  $('goHome').onclick = () => { $('help').hidden = true; if (home) stopHome(); else startHome(); };

  function updateLocation(fix) {
    if (!fix) return;
    const u = settings.units;
    $('locText').textContent = fix.lat.toFixed(5) + ', ' + fix.lon.toFixed(5);
    const base = home && home.orig ? home.orig.route : route;
    let more = 'Accurate to about ' + T.fmtDist(fix.accuracy || 0, u) + '.';
    if (base) { const th = T.toTrailhead(base, base.toXY(fix.lat, fix.lon)); more += ' ' + T.fmtDist(th.dist, u) + ' ' + T.compass(th.bearing + 180) + ' of the trailhead in a straight line.'; }
    $('locMore').textContent = more;
  }
  const locMessage = () => lastFix ? 'My location: ' + lastFix.lat.toFixed(5) + ', ' + lastFix.lon.toFixed(5) + ' (accurate to about ' + T.fmtDist(lastFix.accuracy || 0, settings.units) + '). ' + $('locMore').textContent.replace(/^Accurate[^.]*\.\s*/, '') : '';
  $('locCopy').onclick = () => {
    if (!lastFix) { toast('Waiting for GPS.'); return; }
    const t = locMessage();
    (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('Copied. Paste it in a text or read it out.')).catch(() => toast('Hold your finger on the numbers to copy them.'));
  };
  $('locShare').onclick = () => {
    if (!lastFix) { toast('Waiting for GPS.'); return; }
    if (navigator.share) navigator.share({ text: locMessage() }).catch(() => {});
    else toast('Sharing is not available here. Use Copy instead.');
  };

  function startHome() {
    if (!lastFix) { toast('Waiting for GPS. Try again in a moment.'); return; }
    const p = route.toXY(lastFix.lat, lastFix.lon);
    const near = route.project(p);
    home = { orig: { route, cues, guide, simD: sim ? sim.d : 0 } };
    if (near && near.dist <= settings.off) toTrail(p, true);
    else { toDirect(); directFix(lastFix); }
    $('homeBar').hidden = false;
  }
  // follow the trail back: swap in the way back as the route being guided
  function toTrail(p, announce) {
    const o = home.orig;
    const r = T.returnRoute(o.route, p, o.cues, o.guide.heading);
    if (!r) { toDirect(); return; }
    home.mode = 'trail'; home.offSince = null;
    route = r.route; cues = r.cues; trail = [];
    guide = new T.Guide(route, cues, gOpts());
    guide.heading = o.guide.heading;
    if (sim) { sim.d = 0; sim.wander = false; sim.wanderOff = 0; $('simWander').textContent = 'Wander off'; }
    $('homeText').textContent = 'Back to the trailhead: ' + T.fmtDist(r.length, settings.units) + ' on the trail';
    $('cArrow').style.transform = '';
    if (announce !== false) say('Guiding you back to the trailhead. ' + T.spokenDist(r.length, settings.units) + ' along the trail.' + (r.turnAround ? '' : r.ahead ? ' Keep going ahead, it is shorter.' : ''), 3);
    if (lastFix) { const ev = guide.update(lastFix); lastEv = ev; ev.say.filter(x => !/^On the route/.test(x.text)).forEach(x => say(x.text, x.pri)); render(ev, lastFix); }
  }
  function toDirect() {
    const o = home.orig;
    route = o.route; cues = o.cues; guide = o.guide; trail = [];
    home.mode = 'direct'; home.lastSay = 0;
    say('You are away from the trail. I will point you to the trailhead.', 3);
  }
  function directFix(fix) {
    const u = settings.units, R = home.orig.route;
    const p = R.toXY(fix.lat, fix.lon);
    if (home.prev && Math.hypot(p.x - home.prev.x, p.y - home.prev.y) >= 8) { home.heading = Math.atan2(p.x - home.prev.x, p.y - home.prev.y) * 180 / Math.PI; home.prev = p; }
    if (!home.prev) home.prev = p;
    const near = R.project(p);
    // close to the trail again: follow it back
    if (near && near.dist <= settings.off * 0.8 && (fix.accuracy == null || fix.accuracy <= 30)) { toTrail(p); return; }
    const th = T.toTrailhead(R, p);
    const hd = home.heading != null ? home.heading : (guide && guide.heading);
    const rel = hd != null ? T.norm180(th.bearing - hd) : null;
    const side = rel != null ? T.clockSide(rel) : null;
    $('cArrow').textContent = '↑';
    $('cArrow').style.transform = 'rotate(' + Math.round(rel != null ? rel : th.bearing) + 'deg)';
    $('cueBox').classList.remove('now');
    $('cDist').textContent = T.fmtDist(th.dist, u);
    $('cText').textContent = 'Trailhead to the ' + T.compass(th.bearing) + (side ? ', ' + side : '');
    $('cNote').textContent = (near ? 'Nearest trail: ' + T.fmtDist(near.dist, u) + (hd != null ? ' ' + T.clockSide(T.norm180(Math.atan2(near.x - p.x, near.y - p.y) * 180 / Math.PI - hd)) : '') + '. ' : '') + (rel == null ? 'Arrow points by compass until you start moving.' : 'Straight line. Use trails where you can.');
    $('homeText').textContent = 'Back to the trailhead: ' + T.fmtDist(th.dist, u) + ' straight line';
    if (th.dist < 25) { if (!home.arrived) { home.arrived = true; say('You are at the trailhead.', 3); } }
    else if (fix.t - (home.lastSay || 0) > 45000) {
      home.lastSay = fix.t;
      say('The trailhead is ' + T.spokenDist(th.dist, u) + ' to the ' + T.compass(th.bearing) + (side ? ', ' + side : '') + '.', 2);
    }
    banner(near ? 'Off the trail. The nearest trail is ' + T.fmtDist(near.dist, u) + ' away.' : '', 'warn');
    lastEv = { s: null, state: 'off' };
    $('sGps').textContent = fix.accuracy == null ? '–' : '±' + T.fmtDist(fix.accuracy, u).replace(' ', '');
    drawMap();
  }
  function stopHome() {
    if (!home) return;
    const o = home.orig;
    route = o.route; cues = o.cues; guide = o.guide; trail = [];
    if (sim) sim.d = o.simD;
    home = null;
    $('homeBar').hidden = true;
    $('cArrow').style.transform = '';
    say('Back to the planned ride.', 2);
    if (lastFix) onFix(lastFix);
  }

  function endRide() {
    if (home) { const o = home.orig; route = o.route; cues = o.cues; guide = o.guide; home = null; $('homeBar').hidden = true; $('cArrow').style.transform = ''; }
    $('help').hidden = true;
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    if (sim) { clearInterval(sim.timer); sim = null; }
    clearInterval(condTimer); condTimer = null;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    if (speechOk) speechSynthesis.cancel();
    show('setup');
  }

  function startGps() {
    if (!('geolocation' in navigator)) { banner('This browser has no GPS access.', 'bad'); return; }
    if (!window.isSecureContext) { banner('GPS needs the https:// address of this page.', 'bad'); return; }
    watchId = navigator.geolocation.watchPosition(pos => {
      onFix({ lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, speed: pos.coords.speed, t: pos.timestamp || Date.now() });
    }, err => {
      if (err.code === 1) banner('Location is blocked. On iPhone: Settings › Privacy & Security › Location Services › Safari Websites › While Using, with Precise Location on. Then reload.', 'bad');
      else banner('Waiting for GPS… (' + (err.message || 'no signal') + ')', 'warn');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  }

  /* preview ride: a fake rider moves along the trail with GPS-like wobble */
  const SIM_SPEEDS = [1, 4, 10];
  function startSim() {
    sim = { d: 0, k: 0, wander: false, wanderOff: 0, t: Date.now(), speed: 3.6 }; // 3.6 m/s, about 8 mph
    $('simSpeed').textContent = 'Speed ×' + SIM_SPEEDS[sim.k];
    $('simWander').textContent = 'Wander off';
    sim.timer = setInterval(simTick, 1000);
    simTick();
  }
  function simTick() {
    if (!sim) return;
    const mult = SIM_SPEEDS[sim.k];
    sim.d = Math.min(route.length, sim.d + sim.speed * mult);
    sim.t += 1000 * mult;
    sim.wanderOff = sim.wander ? Math.min(60, sim.wanderOff + 6 * mult) : Math.max(0, sim.wanderOff - 10 * mult);
    let p = route.xyAt(sim.d);
    if (sim.wanderOff) { const b = route.bearingAt(sim.d) * Math.PI / 180; p = { x: p.x + Math.cos(b) * sim.wanderOff, y: p.y - Math.sin(b) * sim.wanderOff }; }
    const ll = route.toLL(p.x + (Math.random() - .5) * 5, p.y + (Math.random() - .5) * 5);
    onFix({ lat: ll.lat, lon: ll.lon, accuracy: 5, speed: sim.speed, t: sim.t });
    if (sim.d >= route.length) { clearInterval(sim.timer); sim.timer = null; }
  }
  $('simSpeed').onclick = () => { if (!sim) return; sim.k = (sim.k + 1) % SIM_SPEEDS.length; $('simSpeed').textContent = 'Speed ×' + SIM_SPEEDS[sim.k]; };
  $('simWander').onclick = () => { if (!sim) return; sim.wander = !sim.wander; $('simWander').textContent = sim.wander ? 'Go back' : 'Wander off'; };

  function onFix(fix) {
    if (!guide) return;
    lastFix = fix;
    rideTimeChecks();
    updateLocation(fix);
    if (home && home.mode === 'direct') { directFix(fix); return; }
    const ev = guide.update(fix);
    if (home && home.mode === 'trail') {
      // lost the trail on the way back: point straight at the trailhead instead
      if (ev.state === 'off') { home.offSince = home.offSince || fix.t; if (fix.t - home.offSince > 20000) { toDirect(); directFix(fix); return; } }
      else home.offSince = null;
    }
    lastEv = ev;
    if (!fix.accuracy || fix.accuracy <= 50) { trail.push(route.toXY(fix.lat, fix.lon)); if (trail.length > 400) trail.shift(); }
    for (const s of ev.say) say(s.text, s.pri);
    render(ev, fix);
  }

  function setCue(arrow, dist, what, note) { $('cArrow').textContent = arrow; $('cDist').textContent = dist; $('cText').textContent = what; $('cNote').textContent = note || ''; }
  function banner(text, kind) { const b = $('banner'); b.textContent = text; b.className = 'banner' + (kind === 'warn' ? ' warn' : ''); b.hidden = !text; }

  function render(ev, fix) {
    const u = settings.units;
    if (ev.state === 'weak' && ev.s == null) { setCue('•', 'Weak GPS', 'Accuracy ' + T.fmtDist(fix.accuracy, u) + '. Wait in the open.', ''); }
    if (ev.state === 'off') banner('Off route. The trail is ' + T.fmtDist(ev.cross || 0, u) + ' ' + (ev.offDir || 'away') + '.', 'bad');
    else if (ev.state === 'wrong') banner('You are riding the route backward.', 'warn');
    else if (ev.state === 'weak') banner('Weak GPS signal (' + T.fmtDist(fix.accuracy, u) + ')', 'warn');
    else if (ev.s == null && ev.cross != null) banner('You are ' + T.fmtDist(ev.cross, u) + ' from the trail. Head to it to start.', 'warn');
    else banner('');

    if (ev.s != null) {
      const n = ev.next;
      if (ev.finished && (!n || n.kind === 'finish')) { setCue('✓', home ? 'Trailhead' : T.isLoop(route) ? 'Loop done' : 'Done', home ? 'You are back at the trailhead' : T.fmtDist(route.length, u) + ' ridden', ''); $('cueBox').classList.add('now'); }
      else if (n) {
        const K = T.KINDS[n.kind] || T.KINDS.note;
        const close = ev.nextDist <= settings.far * 0.34;
        setCue(K.arrow, close ? 'Now' : T.fmtDist(ev.nextDist, u), n.text, n.note);
        $('cueBox').classList.toggle('now', close);
      }
      $('sDone').textContent = T.fmtDist(ev.s, u);
      $('sLeft').textContent = T.fmtDist(ev.remaining, u);
    }
    const sp = fix.speed != null && fix.speed >= 0 ? fix.speed : null;
    $('sSpeed').textContent = sp == null ? '–' : u === 'metric' ? (sp * 3.6).toFixed(0) : (sp * 2.23694).toFixed(0);
    $('sSpeedU').textContent = u === 'metric' ? 'km/h' : 'mph';
    $('sGps').textContent = fix.accuracy == null ? '–' : '±' + T.fmtDist(fix.accuracy, u).replace(' ', '');
    drawMap();
  }

  /* ---------------- maps ---------------- */
  const CUE_COL = k => /caution/.test(k) ? '#f2c230' : /note/.test(k) ? '#7fb8ff' : k === 'finish' || k === 'start' ? '#2fb35a' : '#ff7a1a';
  function prep(cv) {
    const r = cv.getBoundingClientRect(), dpr = Math.min(3, window.devicePixelRatio || 1);
    cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w: r.width, h: r.height };
  }
  /* ---------------- satellite imagery ----------------
     USGS The National Map orthoimagery (USDA NAIP), a free public-domain US government service. */
  const TILE_HOST = 'https://basemap.nationalmap.gov';
  const TILE_URL = (z, x, y) => TILE_HOST + '/arcgis/rest/services/USGSImageryOnly/MapServer/tile/' + z + '/' + y + '/' + x;
  const ATTRIB = 'Imagery: USGS The National Map, USDA';
  const tileCache = new Map();
  let tileMaxZ = 18;
  const lon2tx = (lon, z) => (lon + 180) / 360 * 2 ** z;
  const lat2ty = (lat, z) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z; };
  const tx2lon = (x, z) => x / 2 ** z * 360 - 180;
  const ty2lat = (y, z) => { const n = Math.PI - 2 * Math.PI * y / 2 ** z; return Math.atan(Math.sinh(n)) * 180 / Math.PI; };
  function getTile(z, x, y, onload) {
    const k = z + '/' + x + '/' + y;
    let t = tileCache.get(k);
    if (!t) {
      t = { img: new Image(), ok: false };
      t.img.onload = () => { t.ok = true; onload(); };
      // the service may not have the sharpest levels everywhere; stop asking for them after a miss while online
      t.img.onerror = () => { if (z > 16 && navigator.onLine !== false && tileMaxZ >= z) { tileMaxZ = z - 1; onload(); } };
      t.img.src = TILE_URL(z, x, y);
      tileCache.set(k, t);
      if (tileCache.size > 500) tileCache.delete(tileCache.keys().next().value);
    }
    return t;
  }
  // box: visible area in route metres; mpp: metres per screen pixel
  function drawTiles(g, w, h, X, Y, box, mpp, redraw) {
    if (settings.mapStyle !== 'sat' || !route) return;
    const mid = route.toLL((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2);
    const want = Math.log2(156543.03 * Math.cos(mid.lat * Math.PI / 180) / (mpp / 1.5));
    const z0 = Math.max(3, Math.min(tileMaxZ, Math.ceil(want)));
    const nw = route.toLL(box.minX, box.maxY), se = route.toLL(box.maxX, box.minY);
    const levels = z0 > 13 ? [z0 - 2, z0] : [z0]; // a coarser layer first so gaps never show black
    for (const z of levels) {
      const x0 = Math.floor(lon2tx(nw.lon, z)), x1 = Math.floor(lon2tx(se.lon, z));
      const y0 = Math.floor(lat2ty(nw.lat, z)), y1 = Math.floor(lat2ty(se.lat, z));
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 120) continue;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const t = getTile(z, x, y, redraw);
        if (!t.ok) continue;
        const p0 = route.toXY(ty2lat(y, z), tx2lon(x, z)), p1 = route.toXY(ty2lat(y, z), tx2lon(x + 1, z)), p2 = route.toXY(ty2lat(y + 1, z), tx2lon(x, z));
        const ax = X(p0), ay = Y(p0);
        g.save();
        g.transform((X(p1) - ax) / 256, (Y(p1) - ay) / 256, (X(p2) - ax) / 256, (Y(p2) - ay) / 256, ax, ay);
        g.drawImage(t.img, -0.4, -0.4, 256.8, 256.8);
        g.restore();
      }
    }
    g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, 0, w, h); // a little darker so the trail line stands out
  }
  function drawAttrib(g, w, h, bottom) {
    if (settings.mapStyle !== 'sat') return;
    g.font = '10px -apple-system,sans-serif'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    const tw = g.measureText(ATTRIB).width;
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(w - tw - 10, h - bottom - 16, tw + 10, 16);
    g.fillStyle = '#e6ece7'; g.fillText(ATTRIB, w - 5, h - bottom - 3);
    g.textAlign = 'start'; g.textBaseline = 'alphabetic';
  }
  let previewQueued = false, mapQueued = false;
  const redrawPreview = () => { if (!previewQueued) { previewQueued = true; setTimeout(() => { previewQueued = false; drawPreview(); }, 120); } };
  const redrawMap = () => { if (!mapQueued) { mapQueued = true; setTimeout(() => { mapQueued = false; drawMap(); }, 120); } };

  // download the imagery around this trail so the map works without a signal
  async function saveMapOffline() {
    if (!route || !('caches' in window)) { toast('This browser cannot save the map.'); return; }
    const btn = $('saveMap');
    const xs = route.pts.map(p => p.x), ys = route.pts.map(p => p.y), m = 250;
    const nw = route.toLL(Math.min(...xs) - m, Math.max(...ys) + m), se = route.toLL(Math.max(...xs) + m, Math.min(...ys) - m);
    const urls = [];
    for (let z = 12; z <= Math.min(18, tileMaxZ); z++) {
      const x0 = Math.floor(lon2tx(nw.lon, z)), x1 = Math.floor(lon2tx(se.lon, z)), y0 = Math.floor(lat2ty(nw.lat, z)), y1 = Math.floor(lat2ty(se.lat, z));
      if ((x1 - x0 + 1) * (y1 - y0 + 1) + urls.length > 700) break;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) urls.push(TILE_URL(z, x, y));
    }
    const cache = await caches.open('trail-cue-tiles');
    let done = 0, saved = 0;
    btn.disabled = true;
    const one = async u => {
      try {
        if (!(await cache.match(u))) {
          let r;
          try { r = await fetch(u, { mode: 'cors' }); } catch (e) { r = await fetch(u, { mode: 'no-cors' }); }
          if (r.ok || r.type === 'opaque') { await cache.put(u, r); saved++; }
        } else saved++;
      } catch (e) { /* skip this piece */ }
      done++;
      btn.textContent = 'Saving map… ' + Math.round(done / urls.length * 100) + '%';
    };
    for (let i = 0; i < urls.length; i += 6) await Promise.all(urls.slice(i, i + 6).map(one));
    btn.disabled = false; btn.textContent = 'Save map for offline';
    toast(saved ? 'Map saved on this phone. It will show without a signal.' : 'No signal. Try again where you have one.');
  }

  function drawPreview() {
    const cv = $('preview'); if (!route || $('routeCard').hidden && !route) return;
    requestAnimationFrame(() => {
      const { g, w, h } = prep(cv);
      const xs = route.pts.map(p => p.x), ys = route.pts.map(p => p.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const sc = Math.min((w - 30) / ((maxX - minX) || 1), (h - 30) / ((maxY - minY) || 1));
      const ox = (w - (maxX - minX) * sc) / 2, oy = (h - (maxY - minY) * sc) / 2;
      const X = p => ox + (p.x - minX) * sc, Y = p => h - (oy + (p.y - minY) * sc);
      g.clearRect(0, 0, w, h);
      drawTiles(g, w, h, X, Y, { minX: minX - ox / sc, maxX: minX + (w - ox) / sc, minY: minY - oy / sc, maxY: minY + (h - oy) / sc }, 1 / sc, redrawPreview);
      g.lineJoin = g.lineCap = 'round';
      const path = () => { g.beginPath(); route.pts.forEach((p, i) => i ? g.lineTo(X(p), Y(p)) : g.moveTo(X(p), Y(p))); };
      g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 6; path(); g.stroke();
      g.strokeStyle = '#ff7a1a'; g.lineWidth = 3; path(); g.stroke();
      // direction arrows every ~15% of the length
      g.fillStyle = '#ffd2b0';
      for (let f = 0.08; f < 1; f += 0.16) arrowAt(g, route.xyAt(route.length * f), route.bearingAt(route.length * f, 15), X, Y, 7, 0);
      for (const c of cues) { const p = route.xyAt(c.d); dot(g, X(p), Y(p), 5, CUE_COL(c.kind)); }
      const s = route.pts[0]; dot(g, X(s), Y(s), 8, '#2fb35a');
      g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(4, 4, 34, 18);
      g.fillStyle = '#e6ece7'; g.font = '12px -apple-system,sans-serif'; g.fillText('N ↑', 8, 17);
      drawAttrib(g, w, h, 0);
    });
  }
  function dot(g, x, y, r, c) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = c; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#0b130e'; g.stroke(); }
  function arrowAt(g, p, bearing, X, Y, size, rot) {
    const a = (bearing - (rot || 0)) * Math.PI / 180, x = X(p), y = Y(p);
    g.save(); g.translate(x, y); g.rotate(a);
    g.beginPath(); g.moveTo(0, -size); g.lineTo(size * .75, size * .7); g.lineTo(0, size * .3); g.lineTo(-size * .75, size * .7); g.closePath(); g.fill();
    g.restore();
  }

  let mapCtx = null;
  function sizeMap() { mapCtx = prep($('map')); drawMap(); }
  window.addEventListener('resize', () => { if ($('ride').classList.contains('on')) sizeMap(); else drawPreview(); });
  $('mapMode').onclick = () => { mapMode = mapMode === 'track' ? 'whole' : 'track'; $('mapMode').textContent = mapMode === 'track' ? 'Track up' : 'Whole trail'; drawMap(); };

  function drawMap() {
    if (!mapCtx || !route) return;
    const { g, w, h } = mapCtx;
    g.clearRect(0, 0, w, h);
    const ev = lastEv, s = ev && ev.s != null ? ev.s : null;
    const me = lastFix ? route.toXY(lastFix.lat, lastFix.lon) : null;
    let X, Y, rot = 0, box, mpp;
    if (mapMode === 'track' && (me || s != null) && !(home && home.mode === 'direct')) {
      const c = me || route.xyAt(s);
      rot = s != null ? route.bearingAt(s, 20) : 0;
      const sc = Math.min(w, h) / 220; // about 220 m across
      const cx = w / 2, cy = h * 0.66, ra = -rot * Math.PI / 180;
      const cos = Math.cos(ra), sin = Math.sin(ra);
      X = p => cx + ((p.x - c.x) * cos - (p.y - c.y) * sin) * sc;
      Y = p => cy - ((p.x - c.x) * sin + (p.y - c.y) * cos) * sc;
      const r = Math.hypot(w, h) / sc;
      box = { minX: c.x - r, maxX: c.x + r, minY: c.y - r, maxY: c.y + r }; mpp = 1 / sc;
    } else {
      const xs = route.pts.map(p => p.x), ys = route.pts.map(p => p.y);
      if (me) { xs.push(me.x); ys.push(me.y); }
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const sc = Math.min((w - 40) / ((maxX - minX) || 1), (h - 40) / ((maxY - minY) || 1));
      const ox = (w - (maxX - minX) * sc) / 2, oy = (h - (maxY - minY) * sc) / 2;
      X = p => ox + (p.x - minX) * sc; Y = p => h - (oy + (p.y - minY) * sc);
      box = { minX: minX - ox / sc, maxX: minX + (w - ox) / sc, minY: minY - oy / sc, maxY: minY + (h - oy) / sc }; mpp = 1 / sc;
    }
    drawTiles(g, w, h, X, Y, box, mpp, redrawMap);
    g.lineJoin = g.lineCap = 'round';
    const line = (from, to, col, wd) => {
      g.strokeStyle = col; g.lineWidth = wd; g.beginPath();
      let first = true;
      for (const p of route.pts) { if (p.d < from || p.d > to) continue; first ? g.moveTo(X(p), Y(p)) : g.lineTo(X(p), Y(p)); first = false; }
      g.stroke();
    };
    line(0, route.length, 'rgba(0,0,0,0.55)', 10);
    line(0, route.length, settings.mapStyle === 'sat' ? '#d9e3dc' : '#3c5a47', 6);
    if (s != null) { line(0, s, '#7d8f83', 4); line(s, s + 400, '#ff7a1a', 7); }
    else line(0, route.length, '#c86a2a', 4);
    // your recent GPS trail
    if (trail.length > 1) { g.strokeStyle = '#7fb8ff88'; g.lineWidth = 2; g.beginPath(); trail.forEach((p, i) => i ? g.lineTo(X(p), Y(p)) : g.moveTo(X(p), Y(p))); g.stroke(); }
    for (const c of cues) {
      if (c.passed) continue;
      const p = route.xyAt(c.d); dot(g, X(p), Y(p), 9, CUE_COL(c.kind));
      g.fillStyle = '#0b130e'; g.font = 'bold 12px -apple-system,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText((T.KINDS[c.kind] || T.KINDS.note).arrow, X(p), Y(p) + 1);
    }
    if (ev && ev.state === 'off' && me && guide.nearest) {
      g.setLineDash([6, 6]); g.strokeStyle = '#e5483b'; g.lineWidth = 3; g.beginPath(); g.moveTo(X(me), Y(me)); g.lineTo(X(guide.nearest), Y(guide.nearest)); g.stroke(); g.setLineDash([]);
    }
    if (me) {
      if (lastFix.accuracy) { g.beginPath(); g.arc(X(me), Y(me), Math.max(6, lastFix.accuracy / mpp), 0, 7); g.fillStyle = 'rgba(127,184,255,0.22)'; g.fill(); }
      dot(g, X(me), Y(me), 15, '#1366d6');
      g.fillStyle = '#ffffff';
      const hd = guide && guide.heading != null ? guide.heading : rot;
      arrowAt(g, me, hd, X, Y, 10, mapMode === 'track' ? rot : 0);
    }
    const start = route.pts[0];
    dot(g, X(start), Y(start), home ? 11 : 7, '#2fb35a');
    if (home && home.mode === 'direct' && me) {
      g.setLineDash([8, 7]); g.strokeStyle = '#2fb35a'; g.lineWidth = 4; g.beginPath(); g.moveTo(X(me), Y(me)); g.lineTo(X(start), Y(start)); g.stroke(); g.setLineDash([]);
    }
    drawAttrib(g, w, h, 0);
  }

  /* ---------------- marking spots ---------------- */
  $('mark').onclick = () => { if (!guide || guide.s == null) { toast('Get on the trail first, then mark a spot.'); return; } $('sheet').hidden = false; };
  $('sheetX').onclick = () => { $('sheet').hidden = true; };
  document.querySelectorAll('#sheet .grid button').forEach(b => b.onclick = () => {
    let text = b.dataset.t;
    if (!text) { text = prompt('What should I say here?', ''); if (!text) return; }
    const d = Math.max(0, guide.s);
    const c = { d, kind: b.dataset.k, text, note: '', mine: true };
    cues.push(c); cues.sort((a, x) => a.d - x.d);
    guide.cues.push({ ...c, passed: true, saidFar: true, saidNear: true });
    guide.cues.sort((a, x) => a.d - x.d);
    LS.set(cueKey(), cues.map(stripCue));
    $('cueCount').textContent = cues.length;
    $('sheet').hidden = true;
    toast('Saved. You will hear "' + text + '" here next time.');
  });
  const stripCue = c => ({ d: Math.round(c.d * 10) / 10, kind: c.kind, text: c.text, note: c.note || '', auto: !!c.auto, junction: !!c.junction, fromFile: !!c.fromFile, mine: !!c.mine });

  /* ---------------- cue editor ---------------- */
  $('edit').onclick = () => { renderEditor(); show('editor'); };
  $('edBack').onclick = () => { rebuild(); show('setup'); };
  $('edReset').onclick = () => { if (!confirm('Throw away your cue changes for this trail and go back to the automatic cues?')) return; LS.del(cueKey()); rebuild(); renderEditor(); };
  $('edAdd').onclick = () => {
    const u = settings.units;
    const val = prompt('How far from the start? (' + (u === 'metric' ? 'meters' : 'miles, for example 0.75') + ')', '');
    if (val == null || val === '' || isNaN(+val)) return;
    const d = u === 'metric' ? +val : +val * 1609.344;
    if (d < 0 || d > route.length) { toast('That is past the end of the trail.'); return; }
    cues.push({ d, kind: 'note', text: 'Note', note: '', mine: true });
    saveEdits(); renderEditor();
  };
  function saveEdits() { cues.sort((a, b) => a.d - b.d); LS.set(cueKey(), cues.map(stripCue)); $('cueCount').textContent = cues.length; }
  function renderEditor() {
    const box = $('edList'); box.textContent = '';
    const u = settings.units;
    cues.forEach((c, i) => {
      const row = document.createElement('div'); row.className = 'ed' + (c.auto ? ' auto' : '');
      const at = document.createElement('small'); at.textContent = T.fmtDist(c.d, u) + (c.auto ? ' · auto' : c.fromFile ? ' · from file' : c.mine ? ' · yours' : '');
      const kind = document.createElement('select');
      Object.keys(T.KINDS).forEach(k => { const o = document.createElement('option'); o.value = k; o.textContent = T.KINDS[k].arrow + '  ' + T.KINDS[k].word; kind.append(o); });
      kind.value = c.kind;
      const text = document.createElement('input'); text.type = 'text'; text.value = c.text; text.className = 'full'; text.setAttribute('aria-label', 'What to say');
      const note = document.createElement('input'); note.type = 'text'; note.value = c.note || ''; note.placeholder = 'Note shown on screen (optional)'; note.className = 'full';
      const tools = document.createElement('div'); tools.className = 'tools';
      const mk = (label, fn) => { const b = document.createElement('button'); b.className = 'btn small ghost'; b.textContent = label; b.onclick = fn; tools.append(b); };
      const step = u === 'metric' ? 10 : 30 * T.FT;
      mk('◀ ' + (u === 'metric' ? '10 m' : '30 ft') + ' earlier', () => { c.d = Math.max(0, c.d - step); saveEdits(); renderEditor(); });
      mk('later ▶', () => { c.d = Math.min(route.length, c.d + step); saveEdits(); renderEditor(); });
      mk('Delete', () => { cues.splice(i, 1); saveEdits(); renderEditor(); });
      kind.onchange = () => { const oldDefault = T.KINDS[c.kind].word; c.kind = kind.value; if (!text.value || text.value === oldDefault || /^(Turn|Bear|Sharp|Keep|Make a)/.test(text.value) && c.auto) { c.text = T.KINDS[c.kind].word; text.value = c.text; } c.auto = false; saveEdits(); at.textContent = T.fmtDist(c.d, u); row.classList.remove('auto'); };
      text.onchange = () => { c.text = text.value.trim() || T.KINDS[c.kind].word; c.auto = false; saveEdits(); row.classList.remove('auto'); };
      note.onchange = () => { c.note = note.value.trim(); saveEdits(); };
      row.append(at, kind, text, note, tools);
      box.append(row);
    });
  }

  /* ---------------- start up ---------------- */
  renderSaved();
  const last = LS.get('last', null);
  if (last) { const p = LS.get('trail.' + last, null); if (p) openParsed(p, false, true); }
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded && !guide) { reloaded = true; location.reload(); } });
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  $('saveMap').hidden = settings.mapStyle !== 'sat';
  $('saveMap').onclick = saveMapOffline;
})();
