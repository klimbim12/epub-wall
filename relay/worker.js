// EPUB 담벼락 중계 서버 (Cloudflare Workers)
// 부산교육청 웹디스크 링크만 받아서, 담벼락(klimbim12.github.io)에 넘겨줍니다.
const ALLOWED_HOSTS = ['webdisk.busanedu.net'];
const ALLOWED_ORIGINS = ['https://klimbim12.github.io'];

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Expose-Headers': 'X-Relay-Type, X-Relay-Final',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return new Response('GET only', { status: 405, headers: cors });

    const target = new URL(request.url).searchParams.get('u') || '';
    let t;
    try { t = new URL(target); } catch { return new Response('bad url', { status: 400, headers: cors }); }
    if (t.protocol !== 'https:' || !ALLOWED_HOSTS.includes(t.hostname)) {
      return new Response('host not allowed', { status: 403, headers: cors });
    }

    const r = await fetch(t.toString(), {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (EPUB-wall relay)', 'Accept': '*/*' },
    });
    const h = new Headers(cors);
    h.set('Content-Type', r.headers.get('Content-Type') || 'application/octet-stream');
    const len = r.headers.get('Content-Length'); if (len) h.set('Content-Length', len);
    h.set('X-Relay-Type', r.headers.get('Content-Type') || '');
    h.set('X-Relay-Final', r.url);
    h.set('Cache-Control', 'private, max-age=600');
    return new Response(r.body, { status: r.status, headers: h });
  },
};
