// EPUB 담벼락 중계 서버 (Cloudflare Workers)
// 구글 드라이브 공개 폴더: /list?folder=ID (목록), /file?folder=ID&id=FILE (파일)
// 담벼락(klimbim12.github.io)에만 넘겨주고, 아래에 적은 폴더의 파일만 내보냅니다.
// R2 버킷을 BOOKS 라는 이름으로 연결해 두면, 한 번 받은 책을 7일 동안 보관했다가 바로 내보냅니다.
// (연결하지 않아도 동작합니다. 그때는 매번 구글에서 받아 옵니다.)
const ALLOWED_FOLDERS = ['1o9yWtKYFFDPkdc8Gle6yhBtqjELMuQru'];
const ALLOWED_ORIGINS = ['https://klimbim12.github.io'];
const KEEP_DAYS = 7;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

const decode = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n));

async function listFolder(folder) {
  const r = await fetch(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folder)}#list`, { headers: { 'User-Agent': UA, 'Accept-Language': 'ko' } });
  if (!r.ok) throw new Error('folder ' + r.status);
  const html = await r.text();
  const out = [];
  const re = /<div class="flip-entry" id="entry-([\w-]+)"[\s\S]*?<div class="flip-entry-title">([\s\S]*?)<\/div>/g;
  let m;
  while ((m = re.exec(html))) out.push({ id: m[1], name: decode(m[2].trim()) });
  return out;
}

async function fetchDriveFile(id) {
  let r = await fetch(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if ((r.headers.get('Content-Type') || '').includes('text/html')) {
    // 큰 파일의 '바이러스 검사를 할 수 없어요' 안내 페이지: 안에 있는 다운로드 양식으로 다시 요청
    const html = await r.text();
    const action = (html.match(/<form[^>]+action="([^"]+)"/) || [])[1];
    if (!action) throw new Error(/quota|too many/i.test(html) ? 'google download quota exceeded' : 'download page');
    const params = new URLSearchParams();
    for (const m of html.matchAll(/<input[^>]+type="hidden"[^>]+name="([^"]+)"[^>]+value="([^"]*)"/g)) params.set(m[1], decode(m[2]));
    r = await fetch(decode(action) + '?' + params.toString(), { headers: { 'User-Agent': UA }, redirect: 'follow' });
    if ((r.headers.get('Content-Type') || '').includes('text/html')) throw new Error('google download quota exceeded');
  }
  return r;
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Expose-Headers': 'X-Relay-Cache',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return new Response('GET only', { status: 405, headers: cors });
    const url = new URL(request.url), q = url.searchParams;
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=60' } });

    try {
      if (url.pathname === '/list') {
        const folder = q.get('folder') || '';
        if (!ALLOWED_FOLDERS.includes(folder)) return json({ error: 'folder not allowed' }, 403);
        return json({ files: await listFolder(folder) });
      }
      if (url.pathname === '/file') {
        const folder = q.get('folder') || '', id = q.get('id') || '';
        if (!ALLOWED_FOLDERS.includes(folder)) return json({ error: 'folder not allowed' }, 403);
        const h = new Headers(cors);
        h.set('Content-Type', 'application/epub+zip');
        h.set('Cache-Control', 'private, max-age=600');

        // 1) 보관해 둔 책이 있으면 바로 내보내기
        if (env && env.BOOKS) {
          const obj = await env.BOOKS.get(id);
          if (obj && Date.now() - Number((obj.customMetadata || {}).t || 0) < KEEP_DAYS * 864e5) {
            h.set('Content-Length', String(obj.size)); h.set('X-Relay-Cache', 'HIT');
            return new Response(obj.body, { headers: h });
          }
        }
        // 2) 없으면 폴더 안 파일인지 확인하고 구글에서 받기
        const files = await listFolder(folder);
        if (!files.some(f => f.id === id)) return json({ error: 'file not in folder' }, 404);
        const r = await fetchDriveFile(id);
        if (!r.ok) return json({ error: 'google ' + r.status }, r.status);
        const len = Number(r.headers.get('Content-Length') || 0);
        if (len) h.set('Content-Length', String(len));
        h.set('X-Relay-Cache', 'MISS');
        let body = r.body;
        // 3) 받으면서 동시에 보관 (길이를 알 때만)
        if (env && env.BOOKS && len && typeof FixedLengthStream !== 'undefined') {
          const [toClient, toStore] = r.body.tee();
          const fixed = new FixedLengthStream(len);
          toStore.pipeTo(fixed.writable).catch(() => {});
          ctx.waitUntil(env.BOOKS.put(id, fixed.readable, { customMetadata: { t: String(Date.now()) }, httpMetadata: { contentType: 'application/epub+zip' } }).catch(() => {}));
          body = toClient;
        }
        return new Response(body, { status: 200, headers: h });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 502);
    }
  },
};
