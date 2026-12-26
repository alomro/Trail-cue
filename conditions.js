/* Trail Cue conditions: weather from Open-Meteo, alerts from the National Weather Service,
   and where each park posts its trail status. No DOM here, so it can be tested in Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrailConditions = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Where each place posts trail status. Only sources that exist are listed; no status is ever made up.
  const STATUS_SOURCES = [
    { name: 'Memorial Park', lat: 29.762, lon: -95.443, km: 3,
      source: 'Memorial Park Conservancy trail status', url: 'https://www.memorialparkconservancy.org/trail-status/', official: true,
      note: 'The natural-surface trails can close after heavy rain.' },
    { name: 'Brazos River Park', lat: 29.566, lon: -95.66, km: 3,
      source: 'Rider reports on Trailforks (Tower Loop)', url: 'https://www.trailforks.com/trails/tower-loop-85115/', official: false,
      note: 'The City of Sugar Land does not post a trail status. Sugar Land Parks: 281-275-2825.' },
    { name: 'Cypresswood Trails (Collins Park, Spring)', lat: 30.0104, lon: -95.5081, km: 2.5,
      source: 'Trailforks status for Cypresswood', url: 'https://www.trailforks.com/region/cypress-wood/status/', official: false,
      note: 'Mostly rider reports; GHORBA, the trail volunteers, posts closures there. Swamp Loop and Dry Creek are closed, and flood-control construction near T.C. Jester closes part of the trail (Nov 2026).' },
    { name: 'Cypress Creek trails (Spring)', lat: 29.9863, lon: -95.5768, km: 2.5,
      source: 'Trailforks reports for Cypress Creek', url: 'https://www.trailforks.com/region/cypress-creek-19554/', official: false,
      note: 'Rider reports. Harris County owns the land, and GHORBA, the trail volunteers, look after the trails (ghorba.org has the trail page). Bridges and boardwalks get slick, and low spots stay muddy after rain.' },
    { name: 'Double Lake (Sam Houston National Forest)', lat: 30.552, lon: -95.131, km: 6,
      source: 'Forest Service alerts for the Texas national forests', url: 'https://www.fs.usda.gov/r08/texas/alerts', official: true,
      note: 'Hunting land: deer season runs into early January, so wear bright orange. Trails can close after storms; the forest office is at 936-639-8501.' },
    { name: 'Rocky Hill Ranch', match: /rocky\s*hill/i,
      source: 'Rocky Hill Ranch website', url: 'https://www.rockyhillranch.com/', official: true,
      note: 'Privately run; check the ranch before driving out.' }
  ];

  function distKm(a, b) {
    const R = 6371, d = Math.PI / 180;
    const x = (b.lon - a.lon) * d * Math.cos((a.lat + b.lat) / 2 * d), y = (b.lat - a.lat) * d;
    return Math.hypot(x, y) * R;
  }
  function statusSource(lat, lon, name) {
    for (const s of STATUS_SOURCES) {
      if (s.match && s.match.test(name || '')) return s;
      if (s.lat != null && distKm({ lat, lon }, s) <= s.km) return s;
    }
    return null;
  }

  // minimal: a smaller request to fall back on if the service refuses the full one
  function weatherUrl(lat, lon, units, minimal) {
    const imp = units !== 'metric';
    const cur = minimal ? 'temperature_2m,weather_code,wind_speed_10m' : 'temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_gusts_10m';
    const hr = minimal ? 'temperature_2m,precipitation,weather_code' : 'temperature_2m,precipitation,precipitation_probability,weather_code,wind_gusts_10m';
    return 'https://api.open-meteo.com/v1/forecast?latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4) +
      '&current=' + cur + '&hourly=' + hr + '&daily=sunrise,sunset' +
      '&past_days=2&forecast_days=2&timezone=auto&timeformat=unixtime' +
      (imp ? '&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch' : '&wind_speed_unit=kmh');
  }
  const alertsUrl = (lat, lon) => 'https://api.weather.gov/alerts/active?point=' + lat.toFixed(4) + ',' + lon.toFixed(4);

  const WMO = {
    0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Freezing fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers', 82: 'Heavy showers',
    85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorms', 96: 'Thunderstorms with hail', 99: 'Thunderstorms with hail'
  };

  // Turn the Open-Meteo answer into what the app shows. now: ms since 1970.
  function summarize(w, now, units) {
    const imp = units !== 'metric';
    const T = imp ? '°F' : '°C', S = imp ? ' mph' : ' km/h', P = imp ? ' in' : ' mm';
    const c = w.current || {};
    const h = w.hourly || {}, times = (h.time || []).map(t => t * 1000);
    let rain48 = 0, rainNext = 0, maxProb = 0, storm = false, maxGust = 0;
    const next = [];
    for (let i = 0; i < times.length; i++) {
      const t = times[i];
      if (t <= now && t > now - 48 * 3600e3) rain48 += (h.precipitation && h.precipitation[i]) || 0;
      if (t > now && t <= now + 3 * 3600e3) {
        rainNext += (h.precipitation && h.precipitation[i]) || 0;
        maxProb = Math.max(maxProb, h.precipitation_probability ? h.precipitation_probability[i] || 0 : 0);
        maxGust = Math.max(maxGust, h.wind_gusts_10m ? h.wind_gusts_10m[i] || 0 : 0);
        if (h.weather_code && (h.weather_code[i] || 0) >= 95) storm = true;
        next.push({ t, temp: h.temperature_2m ? h.temperature_2m[i] : null, prob: h.precipitation_probability ? h.precipitation_probability[i] : null, code: h.weather_code ? h.weather_code[i] : null });
      }
    }
    const d = w.daily || {};
    let sunset = null, sunrise = null;
    for (let i = 0; i < (d.sunset || []).length; i++) {
      const ss = d.sunset[i] * 1000;
      if (ss > now - 3600e3 && !sunset) { sunset = ss; sunrise = d.sunrise ? d.sunrise[i] * 1000 : null; }
    }
    const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;
    const out = {
      at: (c.time || 0) * 1000,
      now: { text: WMO[c.weather_code] || 'Weather', temp: Math.round(c.temperature_2m) + T,
        feels: c.apparent_temperature != null ? Math.round(c.apparent_temperature) + T : null,
        wind: Math.round(c.wind_speed_10m || 0) + S, gust: c.wind_gusts_10m != null ? Math.round(c.wind_gusts_10m) + S : null },
      next: next.slice(0, 3).filter(x => x.temp != null).map(x => ({ t: x.t, temp: Math.round(x.temp) + T, prob: x.prob, text: WMO[x.code] || '' })),
      rainChance: maxProb, rainNext: round(rainNext, imp ? 2 : 1), storm, gust: Math.round(maxGust),
      rain48: round(rain48, imp ? 2 : 1), rain48Text: round(rain48, imp ? 2 : 1) + P,
      sunset, sunrise, warnings: []
    };
    const wet = imp ? 0.25 : 6;
    if (rain48 >= wet) out.warnings.push(out.rain48Text + ' of rain in the last 48 hours. Trails may be muddy or closed.');
    if (storm) out.warnings.push('Thunderstorms are forecast in the next 3 hours.');
    else if (maxProb >= 60) out.warnings.push(maxProb + '% chance of rain in the next 3 hours.');
    if (maxGust >= (imp ? 30 : 48)) out.warnings.push('Gusts up to ' + Math.round(maxGust) + S + '. Watch for falling branches.');
    return out;
  }

  function summarizeAlerts(j) {
    return ((j && j.features) || []).map(f => f.properties || {}).filter(p => p.event).map(p => ({
      event: p.event, headline: p.headline || '', severity: p.severity || '', ends: Date.parse(p.ends || p.expires || '') || null
    }));
  }

  return { STATUS_SOURCES, statusSource, weatherUrl, alertsUrl, summarize, summarizeAlerts, WMO };
});
