/* Skyradar — radar d'avions
   Sources publiques interrogées directement par le navigateur :
   ADSB.lol, ADSB.fi, Airplanes.live, OpenSky (repli). Chacune a ses limites,
   donc on les fait tourner et on garde les avions déjà affichés. */

(function () {
  'use strict';

  var CFG = window.SKYRADAR_CONFIG || {};
  var FAM = window.SKYRADAR_FAMILY || { name: 'Airbus A320', types: [] };
  var LS = 'skyradar.v2';
  var KT_KMH = 1.852;

  /* ---------------- utilitaires ---------------- */
  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function toRad(d) { return d * Math.PI / 180; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function distanceKm(a, b) {
    var dLat = toRad(b.lat - a.lat);
    var dLon = toRad(b.lon - a.lon);
    var la1 = toRad(a.lat), la2 = toRad(b.lat);
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  function fmtFt(ft) { return ft == null ? '—' : Math.round(ft / 100) * 100 + ' ft'; }
  function fmtKmh(kt) { return kt == null ? '—' : Math.round(kt * KT_KMH) + ' km/h'; }
  function fmtKm(km) { return km == null ? '—' : (km < 10 ? km.toFixed(1) : Math.round(km)) + ' km'; }
  function now() { return Date.now(); }

  /* ---------------- état ---------------- */
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { saved = {}; }

  var state = {
    center: saved.center || CFG.defaultCenter || { lat: 48.8566, lon: 2.3522, label: 'Paris' },
    radius: saved.radius || CFG.defaultRadius || 120,
    minAlt: saved.minAlt != null ? saved.minAlt : (CFG.minAltitudeFt || 0),
    hideGround: saved.hideGround != null ? saved.hideGround : !!CFG.hideOnGround,
    labels: saved.labels != null ? saved.labels : true,
    trails: saved.trails || 0,
    trailMinutes: CFG.trailMinutes || 4,
    maxTrails: CFG.maxTrails || 12,
    smooth: saved.smooth != null ? saved.smooth : !!CFG.smooth,
    smoothMs: saved.smoothMs || CFG.smoothMs || 4200,
    pollMs: saved.pollMs || CFG.pollVisibleMs || 15000,
    dimming: saved.dimming != null ? saved.dimming : true,
    dimOpacity: saved.dimOpacity || CFG.dimOpacity || 0.35,
    dimAfter: (CFG.dimAfterMinutes || 5) * 60000,
    focus: saved.focus != null ? saved.focus : !!CFG.focusNearest,
    focusZoom: saved.focusZoom || CFG.focusZoom || 11.2,
    demo: !!saved.demo,
    emergWatch: saved.emergWatch != null ? saved.emergWatch : true,
    emergScope: saved.emergScope || 'eu',
    emergClear: saved.emergClear || 60,
    clickToLocate: saved.clickToLocate != null ? saved.clickToLocate : true
  };

  function persist() {
    try { localStorage.setItem(LS, JSON.stringify(state)); } catch (e) {}
  }

  /* ---------------- carte ---------------- */
  var map = new maplibregl.Map({
    container: 'map',
    style: CFG.mapStyle || 'https://tiles.openfreemap.org/styles/dark',
    center: [state.center.lon, state.center.lat],
    zoom: 8,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false
  });
  map.touchZoomRotate.disableRotation();

  var planes = new Map();     // id -> { data, from, to, t0, dur, seen, trail: [] }
  var selectedId = null;
  var focusId = null;
  var manualUntil = 0;
  var camSmooth = { lat: null, lon: null };
  var lastList = [];
  var ready = false;

  /* ---------------- icônes d'avion ---------------- */
  var SHAPES = {
    jet: 'M15 1.6c1.5 0 2.3 1.6 2.3 3.6v5l8.6 5.1v2.6l-8.6-2.6v5l3 2.3v1.8L15 23.9l-5.3 1.5v-1.8l3-2.3v-5l-8.6 2.6v-2.6l8.6-5.1V5.2c0-2 .8-3.6 2.3-3.6z',
    heavy: 'M15 1.2c1.7 0 2.6 1.8 2.6 4v4.6l9.4 5.6v2.9l-9.4-2.9v5.4l3.2 2.5v2L15 24.2l-5.8 1.1v-2l3.2-2.5v-5.4L3 18.3v-2.9l9.4-5.6V5.2c0-2.2.9-4 2.6-4z',
    prop: 'M15 4.2c1.1 0 1.7 1.1 1.7 2.6v6.5l8.2 4.4v2.2l-8.2-2.2v4.6l2.6 2v1.6L15 25l-4.3.9v-1.6l2.6-2v-4.6l-8.2 2.2v-2.2l8.2-4.4V6.8c0-1.5.6-2.6 1.7-2.6z',
    light: 'M15 5.5c.9 0 1.4.9 1.4 2.2v6.8l7.4 4v2l-7.4-2v4.3l2.3 1.8v1.4L15 25.2l-3.7.8v-1.4l2.3-1.8v-4.3l-7.4 2v-2l7.4-4V7.7c0-1.3.5-2.2 1.4-2.2z'
  };
  function shapeFor(p) {
    var t = String(p.type || '').toUpperCase();
    if (/^(B74|B77|B78|A33|A34|A35|A38|B76|A30)/.test(t)) return 'heavy';
    if (/^(AT|DH|SF|SB|PC|BE|C2|TBM|E1|E2)/.test(t) && !/^E19|^E29/.test(t)) return 'prop';
    if (/^(C1|C2|P2|SR|DA|M2|GLF|C25|C56|C68|C7)/.test(t)) return 'light';
    return 'jet';
  }
  function planeImage(kind, shape) {
    var id = 'plane-' + kind + '-' + shape;
    if (map.hasImage(id)) return id;
    var size = 60;
    var cv = document.createElement('canvas');
    cv.width = cv.height = size;
    var c = cv.getContext('2d');
    var col = kind === 'fam' ? (CFG.colorFamily || '#fff') : kind === 'sel' ? '#ffffff' : (CFG.colorOther || '#aab4bf');
    c.translate(size / 2, size / 2);
    c.scale(1.5, 1.5);
    c.translate(-15, -15);
    var path = new Path2D(SHAPES[shape] || SHAPES.jet);
    c.shadowColor = 'rgba(0,0,0,.65)';
    c.shadowBlur = 4;
    c.fillStyle = col;
    c.fill(path);
    c.shadowBlur = 0;
    c.lineWidth = 0.5;
    c.strokeStyle = kind === 'fam' ? 'rgba(0,0,0,.35)' : 'rgba(0,0,0,.5)';
    c.stroke(path);
    map.addImage(id, { width: size, height: size, data: c.getImageData(0, 0, size, size).data });
    return id;
  }

  /* ---------------- sources de données ---------------- */
  // Le relais peut venir de config.js, d'un réglage mémorisé, ou du fichier
  // relay.js posé à côté du site (utile pour l'hébergement).
  var RELAY = (function () {
    if (CFG.relay) return CFG.relay;
    var r = localStorage.getItem('skyradar.relay');
    if (r) return r;
    if (window.SKYRADAR_RELAY) return ''; // décidé par la sonde (relayCandidates)
    // servi par notre propre serveur (ou par Netlify) : le relais est sur la même adresse
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      if (/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return '';
      return '';
    }
    return '';
  })();
  var RELAY_CHECKED = false;
  var RELAY_HAS_API = null; // le relais attend-il /api/... ? (Cloudflare oui, Netlify non)
  function relayUrl(route, qs) {
    var t = (RELAY_BASES && RELAY_BASES[0]) || null;
    if (!t) return null;
    return t.base + t.pre + '/' + route + (qs || '');
  }
  var RELAY_OFF = false;

  function q(url, ms) {
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, ms || 12000);
    return fetch(url, { signal: ctrl.signal, cache: 'no-store' }).then(function (res) {
      if (!res.ok) {
        var err = new Error('HTTP ' + res.status);
        err.status = res.status;
        if (res.status === 429) err.quota = true;
        throw err;
      }
      return res.json();
    }).finally(function () { clearTimeout(t); });
  }

  function apiPoint(lat, lon, nm) {
    var ru = relayUrl('point/' + lat + '/' + lon + '/' + nm);
    if (ru) return ru;
    return 'https://api.adsb.lol/v2/point/' + lat + '/' + lon + '/' + nm;
  }

  function readAdsbAc(list, center) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (a.lat == null || a.lon == null) continue;
      out.push({
        id: a.hex, callsign: (a.flight || '').trim(), lat: a.lat, lon: a.lon,
        altitude: typeof a.alt_baro === 'number' ? a.alt_baro : null,
        onGround: a.alt_baro === 'ground', speed: a.gs, heading: a.track,
        verticalRate: a.baro_rate, squawk: a.squawk, type: a.t || null,
        reg: a.r || null, distance: distanceKm(center, { lat: a.lat, lon: a.lon })
      });
    }
    return out;
  }

  // ADSB.lol
  function srcAdsbLol(center, nm) {
    return q(apiPoint(center.lat.toFixed(4), center.lon.toFixed(4), nm)).then(function (j) {
      return readAdsbAc(j.ac || [], center);
    });
  }
  // ADSB.fi (même format)
  function srcAdsbFi(center, nm) {
    var u = relayUrl('fi/' + center.lat.toFixed(4) + '/' + center.lon.toFixed(4) + '/' + nm) ||
      ('https://opendata.adsb.fi/api/v2/lat/' + center.lat.toFixed(4) + '/lon/' + center.lon.toFixed(4) + '/dist/' + nm);
    return q(u).then(function (j) { return readAdsbAc(j.aircraft || j.ac || [], center); });
  }
  // ADSB.fi via un proxy CORS public (l'API directe n'envoie pas d'en-tête CORS)
  function srcAdsbFiProxy(center, nm) {
    var u = relayUrl('fi/' + center.lat.toFixed(4) + '/' + center.lon.toFixed(4) + '/' + nm) ||
      ('https://opendata.adsb.fi/api/v2/lat/' + center.lat.toFixed(4) + '/lon/' + center.lon.toFixed(4) + '/dist/' + nm);
    return q(u, 14000).then(function (j) { return readAdsbAc(j.aircraft || j.ac || [], center); });
  }
  // Airplanes.live (même format que ADSB.lol)
  function srcAirplanes(center, nm) {
    var u = relayUrl('alive/' + center.lat.toFixed(4) + '/' + center.lon.toFixed(4) + '/' + nm) ||
      ('https://api.airplanes.live/v2/point/' + center.lat.toFixed(4) + '/' + center.lon.toFixed(4) + '/' + nm);
    return q(u).then(function (j) { return readAdsbAc(j.ac || [], center); });
  }
  // OpenSky
  function srcOpenSky(center, radiusKm) {
    var dLat = radiusKm / 111;
    var dLon = radiusKm / (111 * Math.max(0.2, Math.cos(toRad(center.lat))));
    var qs = '?lamin=' + (center.lat - dLat).toFixed(3) + '&lomin=' + (center.lon - dLon).toFixed(3) +
      '&lamax=' + (center.lat + dLat).toFixed(3) + '&lomax=' + (center.lon + dLon).toFixed(3);
    var u = relayUrl('states', qs) || ('https://opensky-network.org/api/states/all' + qs);
    return q(u, 14000).then(function (j) {
      var out = [];
      (j.states || []).forEach(function (s) {
        if (s[5] == null || s[6] == null) return;
        out.push({
          id: s[0], callsign: (s[1] || '').trim(), lat: s[6], lon: s[5],
          altitude: s[13] != null ? s[13] : s[7], onGround: !!s[8], speed: s[9],
          heading: s[10], verticalRate: s[11], squawk: s[14], type: null, reg: null,
          distance: distanceKm(center, { lat: s[6], lon: s[5] })
        });
      });
      return out;
    });
  }

  // Chaque source a un état : repos jusqu'à telle heure si quota atteint
  var SOURCES = [
    { key: 'adsb.lol', label: 'ADSB.lol', fn: srcAdsbLol, rest: 0, restMs: 60000, ok: 0, fail: 0 },
    { key: 'airplanes', label: 'Airplanes.live', fn: srcAirplanes, rest: 0, restMs: 60000, ok: 0, fail: 0 },
    { key: 'adsb.fi', label: 'ADSB.fi', fn: srcAdsbFiProxy, rest: 0, restMs: 45000, ok: 0, fail: 0 },
    { key: 'opensky', label: 'OpenSky', fn: srcOpenSky, rest: 0, restMs: 180000, ok: 0, fail: 0 }
  ];

  function orderSources() {
    // la dernière qui a marché d'abord, puis celles qui ne sont pas au repos
    return SOURCES.slice().sort(function (a, b) {
      var ra = (a.dead || a.rest > now()) ? 1 : 0, rb = (b.dead || b.rest > now()) ? 1 : 0;
      if (ra !== rb) return ra - rb;
      return (b.ok - a.ok) || (a.fail - b.fail);
    });
  }

  function withSpots(center, radiusKm) {
    var nm = clamp(Math.round(radiusKm / KT_KMH), 10, 250);
    var spots = [[0, 0]];
    if (radiusKm > 350) {
      var d = radiusKm / 111 / 1.6;
      spots = [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d]];
    }
    return { nm: nm, spots: spots };
  }

  function fetchPlanes() {
    if (state.demo) return Promise.resolve({ planes: demoPlanes(), source: 'Démo' });
    var cfg = withSpots(state.center, state.radius);
    var list = orderSources();
    var errors = [];

    function tryNext(i) {
      if (i >= list.length) {
        var e = errors[0] || new Error('aucune source');
        e.allFailed = true;
        return Promise.reject(e);
      }
      var s = list[i];
      var jobs = cfg.spots.map(function (sp) {
        var c = { lat: state.center.lat + sp[0], lon: state.center.lon + sp[1] };
        return s.fn(c, cfg.nm).catch(function (err) { return { __err: err }; });
      });
      return Promise.all(jobs).then(function (res) {
        var all = [];
        var okCount = 0;
        var lastErr = null;
        res.forEach(function (r) {
          if (r && r.__err) { lastErr = r.__err; return; }
          okCount++;
          all = all.concat(r);
        });
        if (!okCount) {
          s.fail++;
          var code = lastErr && lastErr.status;
          // cette source n'existe pas dans le relais (404) : on l'écarte pour de bon
          if (code === 404) { s.dead = true; s.rest = now() + 3600000; }
          // le relais ne répond pas du tout : on repasse en direct pour les autres sources
          if (lastErr && lastErr.name === 'TypeError' && !okCount) { /* le relais ne répond pas : source suivante */ }
          var quota = lastErr && (lastErr.quota || code === 429);
          if (quota) s.rest = now() + s.restMs;
          errors.push(lastErr || new Error(s.label + ' injoignable'));
          return tryNext(i + 1);
        }
        s.ok++;
        s.fail = 0;
        var seen = {};
        var uniq = all.filter(function (p) {
          if (seen[p.id]) return false;
          seen[p.id] = 1;
          return true;
        });
        return { planes: uniq, source: s.label };
      });
    }
    return tryNext(0);
  }

  /* ---------------- démo ---------------- */
  var demoCache = { planes: [], t0: 0 };
  var DEMO_CS = ['AFR12QT', 'TVF77HD', 'VLG23AX', 'EZY41KB', 'RYR8LN', 'DLH9PM', 'BAW55X', 'IBE31RW', 'SWR12A', 'NSZ77B'];
  var DEMO_TYPES = ['A20N', 'A321', 'A320', 'A319', 'B738', 'B38M', 'A21N', 'E190', 'CRJ9', 'B77W'];
  function demoPlanes() {
    if (!demoCache.planes.length) {
      demoCache.t0 = now();
      for (var i = 0; i < 40; i++) {
        demoCache.planes.push({
          id: 'demo' + i,
          callsign: DEMO_CS[i % DEMO_CS.length] + (i >= DEMO_CS.length ? (i % 9) + 1 : ''),
          type: DEMO_TYPES[Math.floor(Math.random() * DEMO_TYPES.length)],
          reg: 'F-DEMO' + i,
          d0: 8 + Math.random() * Math.max(20, state.radius - 10),
          b0: Math.random() * 360, brg: Math.random() * 360,
          spd: 360 + Math.random() * 220, alt: 18000 + Math.random() * 22000,
          vr: Math.random() < 0.3 ? (Math.random() - 0.5) * 1600 : 0,
          ph: Math.random() * 6.28
        });
      }
    }
    var dt = (now() - demoCache.t0) / 3600000;
    return demoCache.planes.map(function (d) {
      var brg = (d.b0 + dt * d.spd * KT_KMH * 0.04) % 360;
      var dist = Math.max(1, d.d0 + Math.sin(dt * 40 + d.ph) * 6);
      var la1 = toRad(state.center.lat), lo1 = toRad(state.center.lon), ang = toRad(brg), dr = dist / 6371;
      var la2 = Math.asin(Math.sin(la1) * Math.cos(dr) + Math.cos(la1) * Math.sin(dr) * Math.cos(ang));
      var lo2 = lo1 + Math.atan2(Math.sin(ang) * Math.sin(dr) * Math.cos(la1), Math.cos(dr) - Math.sin(la1) * Math.sin(la2));
      return {
        id: d.id, callsign: d.callsign, type: d.type, reg: d.reg,
        lat: la2 * 180 / Math.PI, lon: lo2 * 180 / Math.PI,
        altitude: d.alt, onGround: false, speed: d.spd, heading: d.brg, verticalRate: d.vr,
        distance: dist
      };
    });
  }

  /* ---------------- cache local (écran jamais vide) ---------------- */
  var CACHE = 'skyradar.cache.v2';
  function saveCache() {
    try {
      var list = [];
      planes.forEach(function (rec) {
        if (list.length >= 350) return;
        var p = rec.data;
        list.push([p.id, p.callsign, p.lat, p.lon, p.altitude, p.heading, p.speed, p.onGround ? 1 : 0, p.reg, p.type, p.squawk]);
      });
      localStorage.setItem(CACHE, JSON.stringify({ t: now(), c: state.center, list: list }));
    } catch (e) {}
  }
  function loadCache() {
    try {
      var j = JSON.parse(localStorage.getItem(CACHE) || 'null');
      if (!j || !j.list || !j.list.length) return [];
      if (now() - j.t > 30 * 60000) return [];   // trop vieux
      return j.list.map(function (a) {
        return {
          id: a[0], callsign: a[1] || '', lat: a[2], lon: a[3], altitude: a[4],
          heading: a[5], speed: a[6], onGround: !!a[7], reg: a[8] || null,
          type: a[9] || null, squawk: a[10] || null
        };
      }).filter(function (p) { return p.lat != null && p.lon != null; });
    } catch (e) { return []; }
  }

  /* ---------------- ingestion + interpolation ---------------- */
  function ingest(raw) {
    var t = now();
    var seen = {};
    raw.forEach(function (p) {
      if (p.lat == null || p.lon == null) return;
      seen[p.id] = 1;
      var rec = planes.get(p.id);
      if (rec) {
        rec.from = { lat: rec.data.lat, lon: rec.data.lon };
        rec.to = { lat: p.lat, lon: p.lon };
        rec.t0 = t;
        rec.dur = state.smoothMs;
        rec.data = p;
        rec.seen = t;
      } else {
        planes.set(p.id, {
          data: p, from: { lat: p.lat, lon: p.lon }, to: { lat: p.lat, lon: p.lon },
          t0: t, dur: 1, seen: t, trail: []
        });
      }
      var r2 = planes.get(p.id);
      var last = r2.trail[r2.trail.length - 1];
      if (!last || distanceKm(last, p) > 0.15) {
        r2.trail.push({ lat: p.lat, lon: p.lon, t: t });
        if (r2.trail.length > 90) r2.trail.shift();
      }
    });
    // les avions disparus depuis 90 s sont retirés
    planes.forEach(function (rec, id) {
      if (!seen[id] && t - rec.seen > 90000) planes.delete(id);
    });
  }

  function interpPos(rec, t) {
    if (!rec.from || !rec.to || rec.dur <= 1) return rec.to;
    var k = clamp((t - rec.t0) / rec.dur, 0, 1);
    var e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    return {
      lat: rec.from.lat + (rec.to.lat - rec.from.lat) * e,
      lon: rec.from.lon + (rec.to.lon - rec.from.lon) * e
    };
  }

  /* ---------------- filtre + rendu carte ---------------- */
  function isFamily(p) {
    var t = String(p.type || '').toUpperCase();
    if (t && FAM.types && FAM.types.indexOf(t) >= 0) return true;
    var cs = String(p.callsign || '').toUpperCase();
    return FAM.types.some(function (ty) { return cs.indexOf(ty.slice(0, 3)) === 0; });
  }

  function visibleList() {
    var out = [];
    var t = now();
    planes.forEach(function (rec) {
      var p = rec.data;
      var pos = state.smooth ? interpPos(rec, t) : rec.to;
      var d = distanceKm(state.center, pos);
      if (d > state.radius) return;
      if (state.hideGround && p.onGround) return;
      if (p.altitude != null && p.altitude < state.minAlt) return;
      out.push({ id: p.id, p: p, pos: pos, d: d, fam: isFamily(p) });
    });
    out.sort(function (a, b) { return a.d - b.d; });
    return out;
  }

  function addLayers() {
    map.addSource('circle', { type: 'geojson', data: circleGeo() });
    // le style demande « circle-11 » alors que le sprite contient « circle_11 » :
    // on dessine un petit point gris à la place (sinon MapLibre avertit à chaque tuile)
    map.on('styleimagemissing', function (e) {
      if (map.hasImage(e.id)) return;
      var size = 22;
      var c = document.createElement('canvas');
      c.width = c.height = size;
      var g = c.getContext('2d');
      g.fillStyle = '#8d959d';
      g.beginPath();
      g.arc(size / 2, size / 2, size / 2 - 3, 0, Math.PI * 2);
      g.fill();
      map.addImage(e.id, { width: size, height: size, data: g.getImageData(0, 0, size, size).data }, { pixelRatio: 1 });
    });
    map.addLayer({
      id: 'circle-line', type: 'line', source: 'circle',
      paint: { 'line-color': 'rgba(255,255,255,.20)', 'line-width': 1, 'line-dasharray': [2, 3] }
    });
    map.addSource('trails', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: 'trails-line', type: 'line', source: 'trails',
      paint: { 'line-color': 'rgba(255,255,255,.35)', 'line-width': 1 }
    });
    map.addSource('planes', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });
    map.addLayer({
      id: 'planes-sym', type: 'symbol', source: 'planes',
      layout: {
        'icon-image': ['get', 'img'],
        'icon-size': ['get', 'size'],
        'icon-rotate': ['get', 'hdg'],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'text-field': ['get', 'label'],
        'text-size': 11,
        'text-font': ['Noto Sans Regular'],
        'text-offset': [0, 1.6],
        'text-anchor': 'top',
        'text-allow-overlap': true,
        'text-optional': true
      },
      paint: {
        'text-color': 'rgba(255,255,255,.85)',
        'text-halo-color': 'rgba(0,0,0,.8)',
        'text-halo-width': 1.2
      }
    });
  }

  function circleGeo() {
    var pts = [];
    var steps = 128;
    for (var i = 0; i <= steps; i++) {
      var brg = i * 360 / steps;
      var la1 = toRad(state.center.lat), lo1 = toRad(state.center.lon);
      var ang = toRad(brg), dr = state.radius / 6371;
      var la2 = Math.asin(Math.sin(la1) * Math.cos(dr) + Math.cos(la1) * Math.sin(dr) * Math.cos(ang));
      var lo2 = lo1 + Math.atan2(Math.sin(ang) * Math.sin(dr) * Math.cos(la1), Math.cos(dr) - Math.sin(la1) * Math.sin(la2));
      pts.push([lo2 * 180 / Math.PI, la2 * 180 / Math.PI]);
    }
    return {
      type: 'Feature', geometry: { type: 'LineString', coordinates: pts },
      properties: {}
    };
  }

  function updateCircle() {
    if (map.getSource('circle')) map.getSource('circle').setData(circleGeo());
  }

  var renderTimer = 0;
  function renderMap() {
    if (!ready) return;
    var list = lastList;
    var feats = [];
    var trails = [];
    list.forEach(function (it) {
      var p = it.p;
      var shape = shapeFor(p);
      var kind = it.id === selectedId ? 'sel' : it.fam ? 'fam' : 'other';
      feats.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [it.pos.lon, it.pos.lat] },
        properties: {
          id: it.id,
          img: planeImage(kind, shape),
          size: it.id === selectedId ? 0.75 : 0.6,
          hdg: p.heading == null ? 0 : p.heading,
          label: state.labels ? (p.callsign || p.reg || '') : ''
        }
      });
      if (state.trails) {
        var rec = planes.get(it.id);
        if (rec && rec.trail.length > 1) {
          var cut = now() - state.trails * 60000;
          var coords = rec.trail.filter(function (x) { return x.t >= cut; })
            .map(function (x) { return [x.lon, x.lat]; });
          if (coords.length > 1) {
            trails.push({
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: coords },
              properties: {}
            });
          }
        }
      }
    });
    map.getSource('planes').setData({ type: 'FeatureCollection', features: feats });
    map.getSource('trails').setData({ type: 'FeatureCollection', features: trails });
  }

  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = 0;
      lastList = visibleList();
      renderMap();
      renderReadout();
      renderList();
      updateFocus();
      followCamera();
      if (selectedId) refreshDetail();
      refreshFocusCard();
    }, 60);
  }

  /* ---------------- panneaux ---------------- */
  function renderReadout() {
    var list = lastList;
    $('count').textContent = list.length;
    $('count-sub').textContent = 'avions dans un rayon de ' + Math.round(state.radius) + ' km';
    var fam = list.filter(function (x) { return x.fam; }).length;
    $('stat-family').textContent = fam;
    $('stat-family-label').textContent = FAM.name;
    $('stat-nearest').textContent = list.length ? fmtKm(list[0].d) : '—';
    var maxAlt = null;
    list.forEach(function (x) { if (x.p.altitude != null && (maxAlt == null || x.p.altitude > maxAlt)) maxAlt = x.p.altitude; });
    $('stat-maxalt').textContent = maxAlt == null ? '—' : (Math.round(maxAlt / 100) / 10) + 'k ft';
    $('list-title').textContent = 'À portée · ' + list.length;
  }

  function renderList() {
    var ol = $('list-items');
    var html = '';
    lastList.slice(0, 40).forEach(function (it) {
      var p = it.p;
      html += '<li data-id="' + esc(it.id) + '"' + (it.id === selectedId ? ' class="sel"' : '') + '>' +
        '<span class="li-cs">' + esc(p.callsign || p.reg || it.id.toUpperCase()) + '</span>' +
        '<span class="li-meta">' + fmtKm(it.d) + ' · ' + fmtFt(p.altitude) + (p.heading == null ? '' : ' · ' + Math.round(p.heading) + '°') + '</span>' +
        '<span class="li-type">' + esc(p.type || '') + '</span></li>';
    });
    if (!html) html = '<li class="empty">aucun avion pour le moment</li>';
    ol.innerHTML = html;
  }

  /* ---------------- radar ---------------- */
  var radarCv = $('radar-canvas');
  function sizeRadar() {
    var box = $('radar');
    var s = Math.min(box.clientWidth, box.clientHeight) || 360;
    var dpr = window.devicePixelRatio || 1;
    radarCv.width = s * dpr;
    radarCv.height = s * dpr;
    radarCv.style.width = s + 'px';
    radarCv.style.height = s + 'px';
  }
  function drawRadar() {
    var c = radarCv.getContext('2d');
    var W = radarCv.width, H = radarCv.height;
    var cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 4;
    c.clearRect(0, 0, W, H);
    var dpr = window.devicePixelRatio || 1;
    c.strokeStyle = 'rgba(255,255,255,.14)';
    c.lineWidth = 1 * dpr;
    [0.33, 0.66, 1].forEach(function (k) {
      c.beginPath(); c.arc(cx, cy, R * k, 0, 6.2832); c.stroke();
    });
    c.beginPath();
    c.moveTo(cx, cy - R); c.lineTo(cx, cy + R);
    c.moveTo(cx - R, cy); c.lineTo(cx + R, cy);
    c.stroke();
    lastList.forEach(function (it) {
      var d = Math.min(1, it.d / state.radius);
      var brg = Math.atan2(
        Math.sin(toRad(it.pos.lon - state.center.lon)) * Math.cos(toRad(it.pos.lat)),
        Math.cos(toRad(state.center.lat)) * Math.sin(toRad(it.pos.lat)) -
        Math.sin(toRad(state.center.lat)) * Math.cos(toRad(it.pos.lat)) * Math.cos(toRad(it.pos.lon - state.center.lon))
      );
      var x = cx + Math.sin(brg) * d * R;
      var y = cy - Math.cos(brg) * d * R;
      c.beginPath();
      c.arc(x, y, (it.id === selectedId ? 3.4 : it.fam ? 2.6 : 1.8) * dpr, 0, 6.2832);
      c.fillStyle = it.id === selectedId ? '#fff' : it.fam ? 'rgba(255,255,255,.92)' : 'rgba(170,180,191,.75)';
      c.fill();
    });
  }

  /* ---------------- caméra ---------------- */
  function resetCamSmooth() { camSmooth.lat = null; camSmooth.lon = null; }

  function followCamera() {
    if (!state.focus || now() < manualUntil || map.isMoving()) return;
    var target = null;
    if (emergency) {
      var rec = planes.get(emergency.id);
      if (rec) target = interpPos(rec, now());
    } else if (focusId) {
      var r2 = planes.get(focusId);
      if (r2) target = interpPos(r2, now());
    }
    if (!target) return;
    var c = map.getCenter();
    if (camSmooth.lat == null) { camSmooth.lat = c.lat; camSmooth.lon = c.lng; }
    camSmooth.lat += (target.lat - camSmooth.lat) * 0.055;
    camSmooth.lon += (target.lon - camSmooth.lon) * 0.055;
    if (Math.abs(c.lat - camSmooth.lat) < 0.00002 && Math.abs(c.lng - camSmooth.lon) < 0.00002) return;
    map.jumpTo({ center: [camSmooth.lon, camSmooth.lat] });
  }

  function updateFocus(list) {
    if (!list) list = lastList;
    if (!state.focus) {
      focusId = null;
      $('focus').classList.add('hidden');
      document.body.classList.remove('has-focus');
      return;
    }
    var pick = list.length ? list[0] : null;
    focusId = pick ? pick.id : null;
    if (pick) {
      $('focus').classList.remove('hidden');
      document.body.classList.add('has-focus');
      showFocusCard(pick);
    } else {
      $('focus').classList.add('hidden');
      document.body.classList.remove('has-focus');
    }
  }

  function showFocusCard(it) {
    var p = it.p;
    $('f-callsign').textContent = p.callsign || p.reg || it.id.toUpperCase();
    $('f-meta').textContent = [p.type, p.reg].filter(Boolean).join(' · ') || 'appareil';
    $('f-dist').textContent = fmtKm(it.d);
    $('f-alt').textContent = fmtFt(p.altitude);
    $('f-speed').textContent = fmtKmh(p.speed);
    loadPhoto(p, 'f-photo');
  }
  function refreshFocusCard() {
    if (!focusId) return;
    var rec = planes.get(focusId);
    if (!rec) return;
    var pos = interpPos(rec, now());
    var d = distanceKm(state.center, pos);
    $('f-dist').textContent = fmtKm(d);
    $('f-alt').textContent = fmtFt(rec.data.altitude);
    $('f-speed').textContent = fmtKmh(rec.data.speed);
  }

  /* ---------------- photos ---------------- */
  var photoCache = {};
  var photoShown = {};
  function loadPhoto(p, boxId) {
    var box = $(boxId);
    if (!box) return;
    var key = (p.reg || '') + '|' + (p.type || '') + '|' + (p.callsign || '');
    if (photoShown[boxId] === key) return;
    photoShown[boxId] = key;
    var cached = photoCache[key];
    if (cached !== undefined) { paintPhoto(box, cached, p); return; }
    box.innerHTML = '<span class="ph-txt">Recherche d\'une photo…</span>';
    var path = p.reg ? 'reg/' + p.reg : (p.id ? 'hex/' + p.id : '');
    if (!path) { photoCache[key] = null; paintPhoto(box, null, p); return; }
    var url = relayUrl('photo/' + path) || ('https://api.planespotters.net/pub/photos/' + path);
    q(url, 9000).then(function (j) {
      var ph = (j.photos || [])[0];
      var out = ph && ph.thumbnail_large ? {
        url: relayUrl('photoimg', '?u=' + encodeURIComponent(ph.thumbnail_large.src)) || ph.thumbnail_large.src,
        credit: ph.photographer || ''
      } : null;
      photoCache[key] = out;
      paintPhoto(box, out, p);
    }).catch(function () {
      photoCache[key] = null;
      paintPhoto(box, null, p);
    });
  }
  function paintPhoto(box, ph, p) {
    if (ph) {
      box.innerHTML = '<img alt="Photo de l\'appareil" src="' + esc(ph.url) + '">' +
        '<span class="ph-tag">' + esc(p.reg || p.type || 'photo') + '</span>' +
        (ph.credit ? '<span class="ph-txt">photo © ' + esc(ph.credit) + '</span>' : '');
    } else {
      box.innerHTML = '<svg class="ph-ic" viewBox="0 0 30 30"><path fill="rgba(255,255,255,.45)" d="M15 2.1c1.55 0 2.35 1.7 2.35 3.7v5.1l8.9 5.3v2.7l-8.9-2.7v5.2l3.1 2.4v1.9L15 24l-5.45 1.4v-1.9l3.1-2.4v-5.2L3.75 18.6v-2.7l8.9-5.3V5.8c0-2 .8-3.7 2.35-3.7z"/></svg>' +
        '<span class="ph-txt">' + esc(p.type || 'appareil') + '</span>';
    }
  }

  /* ---------------- fiche détail ---------------- */
  function selectPlane(id) {
    selectedId = id;
    var rec = planes.get(id);
    if (!rec) return;
    $('detail').classList.remove('hidden');
    document.body.classList.add('has-detail');
    $('d-callsign').textContent = rec.data.callsign || rec.data.reg || id.toUpperCase();
    $('d-type-line').textContent = [rec.data.type, rec.data.reg].filter(Boolean).join(' · ');
    $('d-type').textContent = rec.data.type || '—';
    $('d-reg').textContent = rec.data.reg || '—';
    $('d-alt').textContent = fmtFt(rec.data.altitude);
    $('d-speed').textContent = fmtKmh(rec.data.speed);
    $('d-hdg').textContent = rec.data.heading == null ? '—' : Math.round(rec.data.heading) + '°';
    $('d-dist').textContent = fmtKm(distanceKm(state.center, rec.data));
    $('d-rate').textContent = rec.data.verticalRate == null ? '—' : (rec.data.verticalRate > 0 ? '+' : '') + Math.round(rec.data.verticalRate * 0.3048) + ' m/min';
    $('d-squawk').textContent = rec.data.squawk || '—';
    loadPhoto(rec.data, 'd-photo');
    scheduleRender();
  }
  function refreshDetail() {
    var rec = planes.get(selectedId);
    if (!rec) { closeDetail(); return; }
    var pos = interpPos(rec, now());
    $('d-dist').textContent = fmtKm(distanceKm(state.center, pos));
    $('d-alt').textContent = fmtFt(rec.data.altitude);
    $('d-speed').textContent = fmtKmh(rec.data.speed);
  }
  function closeDetail() {
    selectedId = null;
    $('detail').classList.add('hidden');
    document.body.classList.remove('has-detail');
    scheduleRender();
  }

  /* ---------------- alertes transpondeur ---------------- */
  var emergency = null;
  var emergTimer = 0;
  var SQUAWK = { 7700: 'urgence générale', 7600: 'panne radio', 7500: 'détournement' };

  function scanEmergencies() {
    clearTimeout(emergTimer);
    if (!state.emergWatch || state.demo) {
      if (!state.emergWatch) clearEmergency(false);
      return;
    }
    var spots = state.emergScope === 'world'
      ? [[50, 8], [40, -74], [34, -118], [1.35, 103.8], [35.7, 139.7], [-23.5, -46.6], [25.2, 55.3], [-33.9, 151.2]]
      : [[48.85, 2.35], [51.5, -0.12], [52.5, 13.4], [41.9, 12.5], [40.4, -3.7], [59.3, 18.1], [50.1, 8.7]];
    var found = [];
    var i = 0;
    function step() {
      if (i >= spots.length) return Promise.resolve();
      var s = spots[i++];
      return q(apiPoint(s[0], s[1], 250), 14000).then(function (j) {
        (j.ac || []).forEach(function (x) {
          if (['7700', '7600', '7500'].indexOf(x.squawk) < 0) return;
          if (x.lat == null) return;
          found.push({
            id: x.hex, callsign: (x.flight || '').trim(), lat: x.lat, lon: x.lon,
            altitude: typeof x.alt_baro === 'number' ? x.alt_baro : null,
            speed: x.gs, heading: x.track, squawk: x.squawk, type: x.t || null, reg: x.r || null,
            distance: distanceKm(state.center, { lat: x.lat, lon: x.lon })
          });
        });
      }).catch(function () {}).then(step);
    }
    step().then(function () {
      if (found.length) {
        found.sort(function (a, b) { return a.distance - b.distance; });
        raiseEmergency(found[0]);
      } else if (emergency) {
        if (!emergency.goneSince) emergency.goneSince = now();
        else if (now() - emergency.goneSince > state.emergClear * 1000) clearEmergency(true);
      }
      emergTimer = setTimeout(scanEmergencies, document.hidden ? 120000 : 60000);
    });
  }

  function raiseEmergency(p) {
    if (!p || p.lat == null) return;
    var isNew = !emergency || emergency.id !== p.id;
    emergency = { id: p.id, squawk: p.squawk, p: p, since: isNew ? now() : (emergency.since || now()), goneSince: 0 };
    $('a-code').textContent = p.squawk || '7700';
    $('a-label').textContent = (SQUAWK[p.squawk] || 'alerte') + ' · ' + (p.callsign || p.id.toUpperCase());
    $('alert').classList.add('show');
    if (isNew) {
      resetCamSmooth();
      manualUntil = 0;
      map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(state.focusZoom, 9), duration: 2400, essential: true });
    }
  }
  function clearEmergency(animate) {
    var had = !!emergency;
    emergency = null;
    $('alert').classList.remove('show');
    if (had && animate) {
      resetCamSmooth();
      map.flyTo({ center: [state.center.lon, state.center.lat], zoom: state.focusZoom, duration: 2400, essential: true });
      banner('Alerte terminée — retour à ta position', 3200);
    }
  }

  /* ---------------- boucle de mise à jour ---------------- */
  var pollTimer = 0;
  var failures = 0;
  var polls = 0;
  var currentSource = '—';

  function banner(text, ms) {
    var b = $('banner');
    b.textContent = text;
    b.classList.remove('hidden');
    clearTimeout(banner.t);
    if (ms) banner.t = setTimeout(hideBanner, ms);
  }
  function hideBanner() { $('banner').classList.add('hidden'); }

  function setStatus(kind, text) {
    $('status-text').textContent = text;
    $('status-dot').className = 'dot-status ' + kind;
  }

  function schedule(ms) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(update, ms);
  }

  function update() {
    polls++;
    return fetchPlanes().then(function (r) {
      currentSource = r.source;
      ingest(r.planes);
      saveCache();
      failures = 0;
      $('source-text').textContent = r.source;
      setStatus('ok', r.source === 'Démo' ? 'mode démo' : 'en direct');
      hideBanner();
    }).catch(function (e) {
      failures++;
      console.warn('[skyradar] aucune source n\'a répondu :', e && e.message);
      if (!planes.size) {
        setStatus('warn', 'chargement des avions…');
        return;
      }
      // on garde ce qui est affiché
      setStatus('warn', 'relevé en retard — avions affichés conservés');
    });
  }

  /* ---------------- réglages ---------------- */
  function syncConfigUI() {
    $('radius-value').textContent = Math.round(state.radius) + ' km';
    $('radius-input').value = state.radius;
    $('minalt-value').textContent = state.minAlt ? state.minAlt + ' ft' : 'toutes';
    $('minalt-input').value = state.minAlt;
    $('chk-click').checked = state.clickToLocate;
    $('chk-ground').checked = state.hideGround;
    $('chk-dimming').checked = state.dimming;
    $('chk-focus').checked = state.focus;
    $('focus-zoom-value').textContent = state.focusZoom.toFixed(1);
    $('focus-zoom').value = state.focusZoom;
    $('chk-labels').checked = state.labels;
    $('dim-value').textContent = Math.round(state.dimOpacity * 100) + ' %';
    $('dim-input').value = Math.round(state.dimOpacity * 100);
    $('chk-smooth').checked = state.smooth;
    $('smooth-value').textContent = (state.smoothMs / 1000).toFixed(1) + ' s';
    $('smooth-input').value = state.smoothMs;
    $('poll-value').textContent = Math.round(state.pollMs / 1000) + ' s';
    $('poll-input').value = state.pollMs / 1000;
    $('chk-emerg').checked = state.emergWatch;
    $('emerg-clear-value').textContent = state.emergClear + ' s';
    $('emerg-clear').value = state.emergClear;
    document.querySelectorAll('#seg-trail button').forEach(function (b) {
      b.classList.toggle('on', Number(b.dataset.trail) === state.trails);
    });
    document.querySelectorAll('#seg-demo button').forEach(function (b) {
      b.classList.toggle('on', (b.dataset.demo === 'on') === state.demo);
    });
    document.querySelectorAll('#seg-emerg button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.emerg === state.emergScope);
    });
    $('loc-label').textContent = state.center.label || (state.center.lat.toFixed(2) + ', ' + state.center.lon.toFixed(2));
  }

  function openConfig() { $('config').classList.remove('hidden'); syncConfigUI(); }
  function closeConfig() { $('config').classList.add('hidden'); }

  function setCenter(lat, lon, label) {
    state.center = { lat: lat, lon: lon, label: label || (lat.toFixed(2) + ', ' + lon.toFixed(2)) };
    persist();
    applyCenter(true);
    update();
  }
  function applyCenter(animate) {
    updateCircle();
    resetCamSmooth();
    if (animate) map.flyTo({ center: [state.center.lon, state.center.lat], zoom: state.focusZoom, duration: 1400 });
    else map.jumpTo({ center: [state.center.lon, state.center.lat] });
    syncConfigUI();
  }

  function toggleFull() {
    var d = document;
    if (!d.fullscreenElement && !d.webkitFullscreenElement) {
      var el = d.documentElement;
      (el.requestFullscreen || el.webkitRequestFullscreen || function () {}).call(el);
    } else {
      (d.exitFullscreen || d.webkitExitFullscreen || function () {}).call(d);
    }
  }

  /* ---------------- recherche de ville ---------------- */
  function searchPlace(text) {
    var box = $('search-results');
    box.innerHTML = '<div class="res-item">recherche…</div>';
    var u = 'https://nominatim.openstreetmap.org/search?format=json&limit=5&q=' + encodeURIComponent(text);
    q(u, 12000).then(function (arr) {
      if (!arr.length) { box.innerHTML = '<div class="res-item">rien trouvé</div>'; return; }
      box.innerHTML = arr.map(function (r, i) {
        return '<button class="res-item" data-lat="' + r.lat + '" data-lon="' + r.lon + '" data-name="' + esc(r.display_name.split(',')[0]) + '">' + esc(r.display_name) + '</button>';
      }).join('');
    }).catch(function () {
      box.innerHTML = '<div class="res-item">recherche impossible</div>';
    });
  }

  /* ---------------- plein écran / atténuation ---------------- */
  var lastAction = now();
  function wake() {
    lastAction = now();
    document.body.classList.remove('dim');
  }
  setInterval(function () {
    if (state.dimming && now() - lastAction > state.dimAfter) document.body.classList.add('dim');
    $('clock').textContent = new Date().toLocaleTimeString('fr-FR');
  }, 1000);

  /* ---------------- démarrage ---------------- */
  // si le site est servi avec ses routes /api, on passe par elles (pas de CORS)
  // Le relais, c'est le site lui-même. Netlify : /.netlify/functions/relay/<route>
  // (pas de /api). Cloudflare : /api/<route>. Ailleurs : appels directs.
  var RELAY_BASES = null; // null = pas encore déterminé
  function relayCandidates() {
    var base = location.href.split('?')[0].split('#')[0].replace(/[^/]*$/, '').replace(/\/$/, '');
    var list = [];
    if (window.SKYRADAR_RELAY) list.push({ base: window.SKYRADAR_RELAY, pre: '' });
    list.push({ base: base + '/.netlify/functions/relay', pre: '' });
    list.push({ base: base, pre: '' });
    list.push({ base: base, pre: '/api' });
    return list;
  }
  // on essaie une route réelle ; le premier qui répond 200/429 gagne
  function pickRelay() {
    if (RELAY_BASES) return Promise.resolve(RELAY_BASES);
    var p = '/point/' + state.center.lat.toFixed(2) + '/' + state.center.lon.toFixed(2) + '/10';
    var list = relayCandidates();
    var i = 0;
    function step() {
      if (i >= list.length) { RELAY_BASES = []; RELAY_OFF = true; return []; }
      var t = list[i++];
      return fetch(t.base + t.pre + p).then(function (r) {
        if (r.ok || r.status === 429) { RELAY_BASES = [t]; return [t]; }
        return step();
      }).catch(function () { return step(); });
    }
    return step();
  }
  function detectRelay() { return pickRelay(); }

  map.on('load', function () {
    addLayers();
    ready = true;
    sizeRadar();
    // les avions de la dernière session s'affichent tout de suite
    var cached = loadCache();
    if (cached.length) {
      ingest(cached);
      setStatus('warn', 'avions mémorisés — mise à jour…');
    }
    syncConfigUI();
    detectRelay().then(function () { return update(); });
    scanEmergencies();
  });

  // déplacements manuels : la caméra se tait 45 s
  map.on('dragstart', function () { manualUntil = now() + 45000; });
  map.on('zoomstart', function () { if (!map.isMoving()) manualUntil = now() + 45000; });
  map.on('moveend', function () { resetCamSmooth(); });
  map.on('click', function (e) {
    if (state.clickToLocate && pickMode) {
      setCenter(e.lngLat.lat, e.lngLat.lng);
      setPickMode(false);
      return;
    }
    var pt = e.point;
    var hit = null;
    var bestD = 18;
    lastList.forEach(function (it) {
      var sp = map.project([it.pos.lon, it.pos.lat]);
      var d = Math.hypot(sp.x - pt.x, sp.y - pt.y);
      if (d < bestD) { bestD = d; hit = it.id; }
    });
    if (hit) selectPlane(hit);
  });

  var pickMode = false;
  function setPickMode(on) {
    pickMode = on;
    document.body.classList.toggle('pick', on);
    banner(on ? 'Clique sur la carte pour déplacer le radar' : '', on ? 0 : 0);
    if (!on) hideBanner();
  }

  document.addEventListener('mousemove', wake);
  document.addEventListener('keydown', wake);

  document.addEventListener('keydown', function (e) {
    var k = e.key.toLowerCase();
    if (e.target && /input|textarea/i.test(e.target.tagName)) return;
    if (k === 'c') { $('config').classList.contains('hidden') ? openConfig() : closeConfig(); }
    else if (k === 'f') toggleFull();
    else if (k === 'k') { state.focus = !state.focus; persist(); syncConfigUI(); updateFocus(); }
    else if (k === 'l') { $('list').classList.toggle('hidden'); }
    else if (k === 'm') setPickMode(!pickMode);
    else if (k === 'g') locate();
    else if (k === 'escape') { closeConfig(); closeDetail(); setPickMode(false); }
  });

  function locate() {
    if (!navigator.geolocation) return;
    banner('Recherche de ta position…', 0);
    navigator.geolocation.getCurrentPosition(function (pos) {
      setCenter(pos.coords.latitude, pos.coords.longitude, 'Ma position');
      hideBanner();
    }, function () {
      banner('Position indisponible — clic droit sur la carte', 4000);
    }, { timeout: 10000 });
  }

  /* ---------------- boutons ---------------- */
  $('btn-config').onclick = openConfig;
  $('config-close').onclick = closeConfig;
  $('btn-full').onclick = toggleFull;
  $('btn-locate').onclick = locate;
  $('btn-focus').onclick = function () {
    state.focus = !state.focus;
    this.classList.toggle('on', state.focus);
    persist(); syncConfigUI(); updateFocus();
  };
  $('btn-focus').classList.toggle('on', state.focus);
  $('list-close').onclick = function () { $('list').classList.add('hidden'); };
  $('detail-close').onclick = closeDetail;
  $('a-close').onclick = function () { clearEmergency(true); };
  $('d-follow').onclick = function () {
    if (!selectedId) return;
    state.focus = false;
    persist();
    resetCamSmooth();
    manualUntil = 0;
    var rec = planes.get(selectedId);
    if (rec) map.flyTo({ center: [rec.data.lon, rec.data.lat], zoom: 11, duration: 1600 });
  };
  $('d-photo-btn').onclick = function () {
    var rec = planes.get(selectedId);
    if (rec) { photoShown['d-photo'] = null; loadPhoto(rec.data, 'd-photo'); }
  };
  $('list-items').onclick = function (e) {
    var li = e.target.closest('li[data-id]');
    if (li) selectPlane(li.dataset.id);
  };

  $('radius-input').oninput = function () {
    state.radius = Number(this.value);
    $('radius-value').textContent = Math.round(state.radius) + ' km';
    persist(); updateCircle(); scheduleRender();
  };
  $('radius-input').onchange = function () { update(); };
  $('minalt-input').oninput = function () {
    state.minAlt = Number(this.value);
    $('minalt-value').textContent = state.minAlt ? state.minAlt + ' ft' : 'toutes';
    persist(); scheduleRender();
  };
  $('chk-click').onchange = function () { state.clickToLocate = this.checked; persist(); };
  $('chk-ground').onchange = function () { state.hideGround = this.checked; persist(); scheduleRender(); };
  $('chk-dimming').onchange = function () { state.dimming = this.checked; persist(); };
  $('chk-focus').onchange = function () { state.focus = this.checked; $('btn-focus').classList.toggle('on', state.focus); persist(); updateFocus(); };
  $('focus-zoom').oninput = function () {
    state.focusZoom = Number(this.value);
    $('focus-zoom-value').textContent = state.focusZoom.toFixed(1);
    persist();
  };
  $('chk-labels').onchange = function () { state.labels = this.checked; persist(); scheduleRender(); };
  $('dim-input').oninput = function () {
    state.dimOpacity = Number(this.value) / 100;
    $('dim-value').textContent = this.value + ' %';
    document.documentElement.style.setProperty('--dim-opacity', state.dimOpacity);
    persist();
  };
  $('chk-smooth').onchange = function () { state.smooth = this.checked; persist(); };
  $('smooth-input').oninput = function () {
    state.smoothMs = Number(this.value);
    $('smooth-value').textContent = (state.smoothMs / 1000).toFixed(1) + ' s';
    persist();
  };
  $('poll-input').oninput = function () {
    state.pollMs = Number(this.value) * 1000;
    $('poll-value').textContent = this.value + ' s';
    persist();
    schedule(state.pollMs);
  };
  $('chk-emerg').onchange = function () {
    state.emergWatch = this.checked;
    persist();
    if (state.emergWatch) scanEmergencies(); else clearEmergency(false);
  };
  $('emerg-clear').oninput = function () {
    state.emergClear = Number(this.value);
    $('emerg-clear-value').textContent = state.emergClear + ' s';
    persist();
  };
  $('seg-trail').onclick = function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    state.trails = Number(b.dataset.trail);
    persist(); syncConfigUI(); scheduleRender();
  };
  $('seg-demo').onclick = function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    state.demo = b.dataset.demo === 'on';
    persist(); syncConfigUI();
    planes.clear();
    update();
  };
  $('seg-emerg').onclick = function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    state.emergScope = b.dataset.emerg;
    persist(); syncConfigUI(); scanEmergencies();
  };
  $('btn-search').onclick = function () {
    var v = $('search-input').value.trim();
    if (v) searchPlace(v);
  };
  $('search-input').onkeydown = function (e) { if (e.key === 'Enter') $('btn-search').click(); };
  $('search-results').onclick = function (e) {
    var b = e.target.closest('.res-item[data-lat]');
    if (!b) return;
    setCenter(Number(b.dataset.lat), Number(b.dataset.lon), b.dataset.name);
    $('search-results').innerHTML = '';
    closeConfig();
  };

  document.addEventListener('fullscreenchange', function () {
    $('btn-full').classList.toggle('on', !!document.fullscreenElement);
  });
  window.addEventListener('resize', function () { sizeRadar(); scheduleRender(); });
  window.addEventListener('beforeunload', saveCache);

  // boucle d'animation : glissement des avions + radar
  (function loop() {
    scheduleRender();
    drawRadar();
    requestAnimationFrame(loop);
  })();

  // horloge fixe : un relevé toutes les state.pollMs, sans attendre la réponse
  setInterval(function () {
    if (document.hidden) return;
    if (!state.demo) update();
  }, Math.max(5000, state.pollMs));

  // exposition pour les tests
  window.skyradar = {
    state: state, planes: planes, map: map, update: update, setCenter: setCenter,
    setPickMode: setPickMode, selectPlane: selectPlane,
    get focusId() { return focusId; },
    get sources() { return SOURCES.map(function (s) { return { key: s.key, rest: s.rest, ok: s.ok }; }); },
    get polls() { return polls; },
    get relay() { return RELAY; }
  };
})();
