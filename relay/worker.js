// EPUB 담벼락 중계 서버 (Cloudflare Workers)
// 구글 드라이브 공개 폴더: /list?folder=ID (목록), /file?folder=ID&id=FILE (파일)
// 담벼락(klimbim12.github.io)에만 넘겨주고, 아래에 적은 폴더의 파일만 내보냅니다.
// R2 버킷을 BOOKS 라는 이름으로 연결해 두면, 한 번 받은 책을 7일 동안 보관했다가 바로 내보냅니다.
// 과금 방지: 보관 총량 8GB, 파일당 300MB를 넘으면 보관하지 않고 구글에서 바로 받습니다.
// R2 버킷을 LIB 라는 이름으로 연결하면, 그 버킷에 직접 올린 EPUB도 담벼락에 보입니다: /lib (목록), /lib/file?key=이름 (파일)
// (연결하지 않아도 동작합니다. 그때는 매번 구글에서 받아 옵니다.)
const ALLOWED_FOLDERS = ['1o9yWtKYFFDPkdc8Gle6yhBtqjELMuQru'];
const ALLOWED_ORIGINS = ['https://klimbim12.github.io'];
const KEEP_DAYS = 7;
const OWNER_REPO = 'klimbim12/epub-wall'; // 이 저장소에 쓰기 권한이 있는 GitHub 토큰을 가진 사람만 올리기·지우기 가능

async function isOwner(request) {
  const tok = request.headers.get('X-GH-Token') || '';
  if (!tok) return false;
  const r = await fetch('https://api.github.com/repos/' + OWNER_REPO, { headers: { Authorization: 'Bearer ' + tok, 'User-Agent': 'epub-relay', Accept: 'application/vnd.github+json' } });
  if (!r.ok) return false;
  const j = await r.json(); return !!(j.permissions && j.permissions.push);
}
const safeKey = k => /^[^\/\\]{1,200}\.epub$/i.test(k) && !k.startsWith('.');
const MAX_TOTAL = 8 * 1024 ** 3;   // 보관 총량이 8GB를 넘으면 더 보관하지 않음 (무료 한도 10GB 안쪽)
const MAX_FILE = 300 * 1024 ** 2;  // 300MB보다 큰 파일은 보관하지 않음

async function storedBytes(bucket) {
  let total = 0, cursor;
  do { const l = await bucket.list({ cursor, limit: 1000 }); for (const o of l.objects) total += o.size; cursor = l.truncated ? l.cursor : undefined; } while (cursor);
  return total;
}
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

async function streamToLib(env, key, body) {
  const PART = 10 * 1024 * 1024, meta = { httpMetadata: { contentType: 'application/epub+zip' } };
  const reader = body.getReader();
  let buf = [], have = 0, mp = null, n = 0, parts = [], done = false;
  const send = async (chunks, size) => {
    const { readable, writable } = new FixedLengthStream(size), w = writable.getWriter();
    const up = mp.uploadPart(++n, readable);
    for (const c of chunks) await w.write(c);
    await w.close(); const p = await up; parts.push({ partNumber: p.partNumber, etag: p.etag });
  };
  try {
    while (!done) {
      const r = await reader.read();
      if (r.done) done = true; else if (r.value && r.value.byteLength) { buf.push(r.value); have += r.value.byteLength; }
      while (have >= PART) { // 정확히 PART 크기만큼 떼어 보냄
        const take = [], left = []; let need = PART;
        for (const c of buf) { if (need <= 0) { left.push(c); continue; } if (c.byteLength <= need) { take.push(c); need -= c.byteLength; } else { take.push(c.subarray(0, need)); left.push(c.subarray(need)); need = 0; } }
        if (!mp) mp = await env.LIB.createMultipartUpload(key, meta);
        await send(take, PART); buf = left; have -= PART;
      }
    }
    if (!mp) { const all = new Uint8Array(have); let o = 0; for (const c of buf) { all.set(c, o); o += c.byteLength; } await env.LIB.put(key, all, meta); return; }
    if (have) await send(buf, have);
    await mp.complete(parts);
  } catch (e) { if (mp) try { await mp.abort(); } catch {} throw e; }
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'X-GH-Token, Content-Type, Range',
      'Access-Control-Expose-Headers': 'X-Relay-Cache, Content-Range, Content-Length, Accept-Ranges, X-Key, X-Src-Length',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url), q = url.searchParams;
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

    // 주인만: 책 보관함(LIB)에 나눠 올리기 · 지우기
    if (request.method !== 'GET') {
      try {
        if (!env || !env.LIB) return json({ error: 'LIB not bound' }, 400);
        if (!(await isOwner(request))) return json({ error: 'owner only' }, 403);
        // 링크로 올리기: 패들렛 등 EPUB 파일 주소를 서버가 직접 받아 보관함에 담음
        if (request.method === 'POST' && url.pathname === '/lib/import') {
          let src; try { src = new URL(q.get('url') || ''); } catch { return json({ error: '링크가 올바르지 않아요' }, 400); }
          if (src.protocol !== 'https:') return json({ error: 'https 링크만 돼요' }, 400);
          const r = await fetch(src.href, { headers: { 'User-Agent': 'Mozilla/5.0 (epub-wall)' }, redirect: 'follow' });
          if (!r.ok) return json({ error: `링크에서 파일을 받지 못했어요 (${r.status}) — 링크가 만료됐을 수 있어요` }, 502);
          let name = (q.get('name') || '').trim();
          if (!name) { const cd = r.headers.get('Content-Disposition') || ''; const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd); try { name = m ? decodeURIComponent(m[1]) : decodeURIComponent(src.pathname.split('/').pop() || ''); } catch { name = ''; } }
          name = name.replace(/[\\/]/g, '_').replace(/^\.+/, '').replace(/\.epub$/i, '').slice(-180) || ('book-' + Date.now());
          let key = name + '.epub';
          for (let n = 2; await env.LIB.head(key); n++) key = `${name}-${n}.epub`;
          // 크기를 모르는 링크도 있으니, 10MB씩 나눠 보관함에 흘려 넣음 (메모리에 통째로 담지 않음)
          await streamToLib(env, key, r.body);
          const head = await env.LIB.get(key, { range: { offset: 0, length: 4 } });
          const sig = head ? new Uint8Array(await head.arrayBuffer()) : new Uint8Array();
          if (!(sig[0] === 0x50 && sig[1] === 0x4b)) { await env.LIB.delete(key); return json({ error: '받은 파일이 EPUB이 아니에요 — 링크가 만료됐거나 로그인이 필요한 링크일 수 있어요' }, 415); }
          const o = await env.LIB.head(key);
          return json({ key, size: o ? o.size : len });
        }
        const key = q.get('key') || '';
        if (!safeKey(key)) return json({ error: 'bad name' }, 400);
        if (request.method === 'POST' && url.pathname === '/lib/upload/start') {
          const m = await env.LIB.createMultipartUpload(key, { httpMetadata: { contentType: 'application/epub+zip' } });
          return json({ uploadId: m.uploadId });
        }
        if (request.method === 'PUT' && url.pathname === '/lib/upload/part') {
          const m = env.LIB.resumeMultipartUpload(key, q.get('uploadId') || '');
          const p = await m.uploadPart(Number(q.get('part')), request.body);
          return json({ partNumber: p.partNumber, etag: p.etag });
        }
        if (request.method === 'POST' && url.pathname === '/lib/upload/done') {
          const m = env.LIB.resumeMultipartUpload(key, q.get('uploadId') || '');
          const o = await m.complete((await request.json()).parts || []);
          return json({ key: o.key, size: o.size });
        }
        if (request.method === 'POST' && url.pathname === '/lib/upload/abort') {
          await env.LIB.resumeMultipartUpload(key, q.get('uploadId') || '').abort(); return json({ ok: true });
        }
        if (request.method === 'DELETE' && url.pathname === '/lib') { await env.LIB.delete(key); return json({ ok: true }); }
        return json({ error: 'not found' }, 404);
      } catch (e) { return json({ error: String(e && e.message || e) }, 502); }
    }

    // 담벼락 사이트에서 온 요청에만 목록·책을 내줌 (주소창에 붙여 넣거나 링크를 퍼 나르면 막힘)
    const ref = request.headers.get('Referer') || '';
    const fromSite = ALLOWED_ORIGINS.includes(origin) || ALLOWED_ORIGINS.some(o => ref.startsWith(o + '/'));
    if (!fromSite) return new Response('이 책은 「애플 전자책 결과물 모음집」 담벼락에서만 읽을 수 있어요.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

    // 주인만: 링크의 파일을 그대로 흘려보내 줌 → 브라우저가 20MB씩 나눠 보관함에 올림 (서버 메모리·CPU를 거의 안 씀)
    if (url.pathname === '/lib/fetch') {
      try {
        if (!env || !env.LIB) return json({ error: 'LIB not bound' }, 400);
        if (!(await isOwner(request))) return json({ error: 'owner only' }, 403);
        let src; try { src = new URL(q.get('url') || ''); } catch { return json({ error: '링크가 올바르지 않아요' }, 400); }
        if (src.protocol !== 'https:') return json({ error: 'https 링크만 돼요' }, 400);
        const r = await fetch(src.href, { headers: { 'User-Agent': 'Mozilla/5.0 (epub-wall)' }, redirect: 'follow' });
        if (!r.ok) return json({ error: `링크에서 파일을 받지 못했어요 (${r.status}) — 링크가 만료됐을 수 있어요. 패들렛에서 링크를 새로 복사해 주세요` }, 502);
        let name = '';
        const cd = r.headers.get('Content-Disposition') || ''; const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
        try { name = m ? decodeURIComponent(m[1]) : decodeURIComponent(src.pathname.split('/').pop() || ''); } catch {}
        name = name.replace(/[\\/]/g, '_').replace(/^\.+/, '').replace(/\.epub$/i, '').slice(-180) || ('book-' + Date.now());
        let key = name + '.epub';
        for (let n = 2; await env.LIB.head(key); n++) key = `${name}-${n}.epub`;
        const h = new Headers(cors); h.set('Content-Type', 'application/octet-stream'); h.set('Cache-Control', 'no-store');
        h.set('X-Key', encodeURIComponent(key)); h.set('X-Src-Length', r.headers.get('Content-Length') || '');
        return new Response(r.body, { headers: h });
      } catch (e) { return json({ error: String(e && e.message || e) }, 502); }
    }

    try {
      if (url.pathname === '/list') {
        const folder = q.get('folder') || '';
        if (!ALLOWED_FOLDERS.includes(folder)) return json({ error: 'folder not allowed' }, 403);
        return json({ files: await listFolder(folder) });
      }
      if (url.pathname === '/lib') {
        if (!env || !env.LIB) return json({ files: [], note: 'LIB not bound' });
        let cursor, files = [];
        do { const l = await env.LIB.list({ cursor, limit: 1000 }); for (const o of l.objects) if (/\.epub$/i.test(o.key)) files.push({ key: o.key, size: o.size, uploaded: o.uploaded }); cursor = l.truncated ? l.cursor : undefined; } while (cursor);
        return json({ files });
      }
      if (url.pathname === '/lib/file') {
        const key = q.get('key') || '';
        if (!env || !env.LIB || !/\.epub$/i.test(key)) return json({ error: 'not found' }, 404);
        // Range 요청을 받으면 책의 그 부분만 보냄 (큰 책을 필요한 쪽만 받아 읽기)
        const range = request.headers.get('Range');
        const obj = await env.LIB.get(key, range ? { range: request.headers } : undefined);
        if (!obj) return json({ error: 'not found' }, 404);
        const h = new Headers(cors); h.set('Content-Type', 'application/epub+zip'); h.set('Accept-Ranges', 'bytes'); h.set('Cache-Control', 'no-store'); h.set('Content-Disposition', 'inline');
        if (range && obj.range) {
          const r = obj.range, off = r.suffix !== undefined ? Math.max(0, obj.size - r.suffix) : (r.offset || 0);
          const len = r.suffix !== undefined ? obj.size - off : (r.length !== undefined ? r.length : obj.size - off);
          h.set('Content-Range', `bytes ${off}-${off + len - 1}/${obj.size}`); h.set('Content-Length', String(len));
          return new Response(obj.body, { status: 206, headers: h });
        }
        h.set('Content-Length', String(obj.size));
        return new Response(obj.body, { headers: h });
      }
      if (url.pathname === '/file') {
        const folder = q.get('folder') || '', id = q.get('id') || '';
        if (!ALLOWED_FOLDERS.includes(folder)) return json({ error: 'folder not allowed' }, 403);
        const h = new Headers(cors);
        h.set('Content-Type', 'application/epub+zip');
        h.set('Cache-Control', 'no-store'); h.set('Content-Disposition', 'inline');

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
        let canStore = env && env.BOOKS && len && len <= MAX_FILE && typeof FixedLengthStream !== 'undefined';
        if (canStore) try { canStore = (await storedBytes(env.BOOKS)) + len <= MAX_TOTAL; } catch { canStore = false; }
        if (canStore) {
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
