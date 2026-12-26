// Node test: parse the sample, make cues, simulate a ride with GPS noise.
const fs = require('fs'), path = require('path');
const T = require('../core.js');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

const xml = fs.readFileSync(path.join(__dirname, '../samples/memorial-park-easy-loop.gpx'), 'utf8');
const parsed = T.parseGpx(xml);
const route = T.buildRoute(parsed);
ok(Math.abs(route.length / 1609.344 - 2.3) < 0.05, 'loop is about 2.3 mi (' + (route.length / 1609.344).toFixed(2) + ')');
ok(parsed.waypoints.length === 11, '11 waypoints');
const cues = T.makeCues(route, parsed.waypoints, process.argv[2] || 'medium');
console.log(cues.map(c => (c.d.toFixed(0).padStart(5) + ' ' + c.kind.padEnd(11) + (c.auto ? '[auto] ' : '') + c.text)).join('\n'));
const fileCues = cues.filter(c => c.fromFile);
ok(fileCues.length === 11, 'all 11 waypoints placed on the route');
ok(fileCues.every((c, i) => i === 0 || c.d > fileCues[i - 1].d), 'waypoints placed in order');
const ut = fileCues.find(c => c.kind === 'uturn');
ok(Math.abs(ut.d - 1715) < 25, 'U-turn near 1715 m (' + ut.d.toFixed(0) + ')');

function rnd(seed) { return () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }; }
function ride(route, cues, opts) {
  opts = opts || {};
  const g = new T.Guide(route, cues, {});
  const r = rnd(opts.seed || 7);
  const said = [], states = [];
  let t = 0;
  const speed = opts.speed || 3.5;
  for (let d = opts.from || 0; d <= route.length; d += speed) {
    let p = route.xyAt(d);
    let off = 0;
    if (opts.detour && d > opts.detour[0] && d < opts.detour[1]) off = opts.detour[2];
    if (off) { const b = route.bearingAt(d) * Math.PI / 180; p = { x: p.x + Math.cos(b) * off, y: p.y - Math.sin(b) * off }; }
    const nx = (r() - 0.5) * 2 * (opts.noise || 4), ny = (r() - 0.5) * 2 * (opts.noise || 4);
    const ll = route.toLL(p.x + nx, p.y + ny);
    const ev = g.update({ lat: ll.lat, lon: ll.lon, accuracy: 6, t, speed });
    ev.say.forEach(s => said.push({ d: Math.round(d), text: s.text }));
    states.push(ev.state);
    t += 1000;
  }
  return { said, states, g };
}

const a = ride(route, cues, { noise: +(process.env.NOISE || 4), speed: +(process.env.SPEED || 3.5) });
console.log('\nSpoken during a clean ride:'); a.said.forEach(s => console.log('  ' + String(s.d).padStart(5) + ' m  ' + s.text));
for (const c of cues) {
  const n = a.said.filter(s => s.text.toLowerCase().includes(c.text.toLowerCase().slice(0, 12))).length;
  ok(n >= 1, 'cue spoken: ' + c.text);
}
ok(!a.states.includes('off'), 'never off route on a clean ride');
ok(!a.states.includes('wrong'), 'never wrong-way on a clean ride');
ok(a.g.finished, 'finish reached');

const b = ride(route, cues, { detour: [600, 700, 55] });
ok(b.said.some(s => /Off route/.test(s.text) && s.d > 600 && s.d < 700), 'off-route warning during a 55 m detour');
ok(b.said.some(s => /Back on route/.test(s.text) && s.d >= 700), 'back-on-route after the detour');
console.log('  detour lines:', b.said.filter(s => /route/i.test(s.text)).map(s => s.d + ': ' + s.text).join(' | '));

// riding the loop backward
const back = (() => {
  const g = new T.Guide(route, cues, {}); const said = []; let t = 0;
  for (let d = 900; d >= 600; d -= 3.5) { const ll = route.at(d); const ev = g.update({ lat: ll.lat, lon: ll.lon, accuracy: 5, t }); ev.say.forEach(s => said.push(s.text)); t += 1000; }
  return said;
})();
ok(back.some(s => /backward/.test(s)), 'warns when riding the route backward');

// reversed route
const routeR = T.buildRoute(parsed, { reverse: true });
const cuesR = T.makeCues(routeR, parsed.waypoints, 'medium');
const cR = ride(routeR, cuesR);
ok(!cR.states.includes('off') && cR.g.finished, 'reversed route rides clean (' + cuesR.length + ' cues)');

// GPX round trip
const gx = T.toGpx(route, cues);
const again = T.parseGpx(gx);
ok(again.waypoints.length === cues.length && again.track.length === parsed.track.length, 'exported GPX round-trips');

// a GPX with only a route (rtept) and no waypoints
const rte = '<gpx><rte>' + parsed.track.slice(0, 60).map(p => `<rtept lat="${p.lat}" lon="${p.lon}"/>`).join('') + '</rte></gpx>';
const rr = T.buildRoute(T.parseGpx(rte));
ok(rr.length > 500, 'rtept-only GPX parses');

// way back to the trailhead
const at = d => route.xyAt(d);
const r600 = T.returnRoute(route, at(600), cues, route.bearingAt(600));
ok(Math.abs(r600.length - 600) < 30 && !r600.ahead && r600.turnAround, 'from 600 m: ride back 600 m, turn around (' + r600.length.toFixed(0) + ')');
const r2000 = T.returnRoute(route, at(2000), cues, route.bearingAt(2000));
ok(r2000.length < 1500, 'from 2000 m on the out-and-back: uses the shorter overlapping way (' + r2000.length.toFixed(0) + ' m)');
const r3300 = T.returnRoute(route, at(3300), cues, route.bearingAt(3300));
ok(r3300.ahead && Math.abs(r3300.length - (route.length - 3300)) < 30 && !r3300.turnAround, 'from 3300 m: keep going ahead to finish the loop (' + r3300.length.toFixed(0) + ')');
const home = ride(r2000.route, r2000.cues);
ok(home.g.finished && !home.states.includes('off'), 'riding the way back reaches the trailhead');
console.log('  way back from 2000 m:', r2000.cues.map(c => Math.round(c.d) + ' ' + c.text).join(' | '));
const th = T.toTrailhead(route, { x: route.pts[0].x + 300, y: route.pts[0].y });
ok(Math.abs(th.dist - 300) < 1 && T.compass(th.bearing) === 'west', 'straight-line trailhead: 300 m west');

// weather summary from an Open-Meteo style answer
const W = require('../conditions.js');
const now = Date.UTC(2026, 11, 25, 16, 30) ; // 10:30 AM Houston
const hrs = [], base = Date.UTC(2026, 11, 23, 0, 0) / 1000;
for (let i = 0; i < 96; i++) hrs.push(base + i * 3600);
const pick = (f) => hrs.map(f);
const wx = { current: { time: now / 1000, temperature_2m: 58.6, apparent_temperature: 56.1, weather_code: 2, wind_speed_10m: 6.2, wind_gusts_10m: 13 },
  hourly: { time: hrs, temperature_2m: pick(() => 60), apparent_temperature: pick(() => 58), precipitation: pick((t) => t * 1000 > now - 30 * 3600e3 && t * 1000 < now - 20 * 3600e3 ? 0.05 : 0),
    precipitation_probability: pick((t) => t * 1000 > now ? 20 : 0), weather_code: pick(() => 2), wind_speed_10m: pick(() => 6), wind_gusts_10m: pick(() => 14) },
  daily: { sunrise: [base, base + 86400, base + 2 * 86400, base + 3 * 86400].map(x => x + 13 * 3600), sunset: [base, base + 86400, base + 2 * 86400, base + 3 * 86400].map(x => x + 23.5 * 3600) } };
const sm = W.summarize(wx, now, 'imperial');
ok(sm.now.temp === '59°F' && sm.next.length === 3 && sm.rainChance === 20, 'weather now and next 3 hours: ' + sm.now.temp + ', ' + sm.rainChance + '% rain');
ok(Math.abs(sm.rain48 - 0.45) < 0.06 && sm.warnings.some(w => /muddy/.test(w)), 'rain in last 48 h flagged: ' + sm.rain48Text);
ok(sm.sunset === (base + 2 * 86400 + 23.5 * 3600) * 1000, 'sunset today');
ok(W.statusSource(29.763, -95.4415, 'x').source.includes('Memorial Park Conservancy'), 'Memorial Park status source');
ok(W.statusSource(29.568, -95.6668, 'x').official === false, 'Brazos River Park uses rider reports, marked not official');
ok(W.statusSource(30.0, -97.0, 'Rocky Hill Ranch Loop').url.includes('rockyhillranch'), 'Rocky Hill by name');
ok(/Cypresswood/.test(W.statusSource(30.0115, -95.5067, 'x').source), 'Cypresswood status source at Collins Park');
ok(/Cypress Creek/.test(W.statusSource(29.9863, -95.5768, 'x').source), 'Cypress Creek status source');
ok(W.statusSource(30.551, -95.128, 'x').official === true, 'Double Lake uses the Forest Service alerts');
ok(W.statusSource(35, -100, 'Somewhere') === null, 'unknown trail: no status made up');
ok(W.summarizeAlerts({ features: [{ properties: { event: 'Flood Watch', ends: '2026-12-25T18:00:00-06:00' } }] })[0].event === 'Flood Watch', 'alerts parsed');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
