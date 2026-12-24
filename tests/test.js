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

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
