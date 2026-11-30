// EPUB 담벼락 중계 서버 (Cloudflare Workers)
// 1) 구글 드라이브 공개 폴더: /list?folder=ID (목록), /file?folder=ID&id=FILE (파일)
// 2) 웹디스크 링크: /?u=https://webdisk.busanedu.net/...
// 담벼락(klimbim12.github.io)에만 넘겨주고, 아래에 적은 폴더의 파일만 내보냅니다.
const ALLOWED_FOLDERS = ['1o9yWtKYFFDPkdc8Gle6yhBtqjELMuQru'];
const ALLOWED_HOSTS = ['webdisk.busanedu.net'];
const ALLOWED_ORIGINS = ['https://klimbim12.github.io'];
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
  const type = r.headers.get('Content-Type') || '';
  if (type.includes('text/html')) {
    // 큰 파일의 '바이러스 검사를 할 수 없어요' 안내 페이지: 안에 있는 다운로드 양식으로 다시 요청
    const html = await r.text();
    const action = (html.match(/<form[^>]+action="([^"]+)"/) || [])[1];
    if (!action) throw new Error('download page');
    const params = new URLSearchParams();
    for (const m of html.matchAll(/<input[^>]+type="hidden"[^>]+name="([^"]+)"[^>]+value="([^"]*)"/g)) params.set(m[1], decode(m[2]));
    r = await fetch(decode(action) + '?' + params.toString(), { headers: { 'User-Agent': UA }, redirect: 'follow' });
  }
  return r;
}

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
        const files = await listFolder(folder);
        if (!files.some(f => f.id === id)) return json({ error: 'file not in folder' }, 404);
        const r = await fetchDriveFile(id);
        const h = new Headers(cors);
        h.set('Content-Type', 'application/epub+zip');
        const len = r.headers.get('Content-Length'); if (len) h.set('Content-Length', len);
        h.set('X-Relay-Type', r.headers.get('Content-Type') || '');
        h.set('Cache-Control', 'private, max-age=600');
        return new Response(r.body, { status: r.status, headers: h });
      }
      // 웹디스크 링크
      const target = q.get('u') || '';
      let t; try { t = new URL(target); } catch { return json({ error: 'bad url' }, 400); }
      if (t.protocol !== 'https:' || !ALLOWED_HOSTS.includes(t.hostname)) return json({ error: 'host not allowed' }, 403);
      const r = await fetch(t.toString(), { redirect: 'follow', headers: { 'User-Agent': UA, 'Accept': '*/*' } });
      const h = new Headers(cors);
      h.set('Content-Type', r.headers.get('Content-Type') || 'application/octet-stream');
      const len = r.headers.get('Content-Length'); if (len) h.set('Content-Length', len);
      h.set('X-Relay-Type', r.headers.get('Content-Type') || ''); h.set('X-Relay-Final', r.url);
      return new Response(r.body, { status: r.status, headers: h });
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 502);
    }
  },
};
