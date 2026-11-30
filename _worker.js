// Relais /api/* pour un Worker Cloudflare avec fichiers statiques.
// (L'écran « Upload assets » refuse un dossier functions/ : tout est ici.)
const UA = 'Skyradar/2.0 (radar personnel; contact skyradar@example.com)';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS'
};
const json = (code, obj) => new Response(JSON.stringify(obj), {
  status: code,
  headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, CORS)
});

async function relay(request) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const u = new URL(request.url);
  const p = u.pathname.replace(/^\/api\/?/, '');
  let target = null, m;
  if ((m = p.match(/^point\/([-\d.]+)\/([-\d.]+)\/(\d+)$/))) {
    target = `https://api.adsb.lol/v2/point/${m[1]}/${m[2]}/${m[3]}`;
  } else if ((m = p.match(/^fi\/([-\d.]+)\/([-\d.]+)\/(\d+)$/))) {
    target = `https://opendata.adsb.fi/api/v2/lat/${m[1]}/lon/${m[2]}/dist/${m[3]}`;
  } else if (p === 'states') {
    target = 'https://opensky-network.org/api/states/all' + u.search;
  } else if ((m = p.match(/^photo\/(reg|hex)\/([A-Za-z0-9-]+)$/))) {
    target = `https://api.planespotters.net/pub/photos/${m[1]}/${m[2]}`;
  } else if (p === 'photoimg') {
    const src = u.searchParams.get('u') || '';
    if (!/^https:\/\/t\.plnspttrs\.net\//.test(src)) return json(400, { error: 'url refusee' });
    target = src;
  } else {
    return json(404, { error: 'route inconnue', demande: p });
  }
  try {
    const r = await fetch(target, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    const body = await r.arrayBuffer();
    return new Response(body, {
      status: r.status,
      headers: Object.assign({
        'Content-Type': r.headers.get('content-type') || 'application/json',
        'Cache-Control': r.status === 200 ? 'public, max-age=10' : 'no-store'
      }, CORS)
    });
  } catch (e) {
    return json(504, { error: 'relais injoignable', detail: String((e && e.message) || e) });
  }
}

export default {
  async fetch(request, env) {
    const u = new URL(request.url);
    if (u.pathname.startsWith('/api/')) return relay(request);
    // tout le reste : les fichiers statiques du Worker
    if (env && env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('assets indisponibles', { status: 500 });
  }
};
