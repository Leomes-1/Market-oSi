/*
 * Market OS service worker: lets the POS open and refresh without internet.
 *
 * It keeps ONE page (/shitjet) with the script and style files that page needs.
 * Nothing under /api/ is ever stored or even looked at, so no cost or profit can end up
 * here; the page's HTML carries only the user and their role.
 *
 * Waiting sales are in IndexedDB (src/lib/offline/db.ts), which this file
 * never touches.
 */

const PREFIX = 'market-os-pos-page-'
const POS = '/shitjet'
const META = '/__pos-meta'
const PAGE_TIMEOUT_MS = 3000
const REFRESH_AFTER_MS = 5 * 60 * 1000

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

const OFFLINE_PAGE = `<!doctype html><html lang="sq"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Market OS</title>
<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;text-align:center;padding:16px}
a,button{display:block;width:100%;box-sizing:border-box;padding:14px;border-radius:12px;font:600 15px system-ui;margin-top:12px;text-decoration:none;border:1px solid #cbd5e1;background:#fff;color:#334155;cursor:pointer}
a{background:#2563eb;border-color:#2563eb;color:#fff}p{color:#64748b;font-size:14px}main{max-width:320px}</style></head>
<body><main><h1>Kërkon internet</h1><p>Kjo faqe nuk hapet pa lidhje. Shitjet në arkë vazhdojnë edhe pa internet.</p>
<a href="${POS}">Hap arkën (POS)</a><button onclick="location.reload()">Provo përsëri</button></main></body></html>`

function offlinePage() {
  return new Response(OFFLINE_PAGE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

/** The newest complete copy: its META entry is written last. */
async function currentCache() {
  const names = (await caches.keys()).filter((n) => n.startsWith(PREFIX)).sort().reverse()
  for (const name of names) {
    const cache = await caches.open(name)
    const meta = await cache.match(META)
    if (meta) return { name, cache, meta: await meta.json() }
  }
  return null
}

async function clearPages(except) {
  const names = await caches.keys()
  await Promise.all(names.filter((n) => n.startsWith(PREFIX) && n !== except).map((n) => caches.delete(n)))
}

/**
 * Saves a fresh copy of the POS page for this user. The old copy is removed
 * only after the new one is complete, so a deploy or a dropped connection in
 * the middle leaves a working page either way.
 */
async function savePos(user) {
  const current = await currentCache()
  if (current && current.meta.user !== user) await clearPages()
  else if (current && Date.now() - current.meta.at < REFRESH_AFTER_MS) return

  const res = await fetch(POS, { credentials: 'same-origin', cache: 'no-store' })
  if (!res.ok || res.redirected) return
  const html = await res.text()
  // Someone else's page, or one rendered while the role couldn't be read.
  if (!html.includes(`data-user="${user}"`)) return

  // Files are named in <script>/<link> tags and, without /_next/, in the data
  // the page starts from.
  const files = new Set()
  for (const m of html.matchAll(/static\/(?:chunks|css|media)\/[^"'\\\s?<>]+?\.(?:js|css|woff2?)/g)) {
    files.add(`/_next/${m[0]}`)
  }

  const name = PREFIX + Date.now()
  const cache = await caches.open(name)
  try {
    await cache.addAll([...files])
    await cache.put(POS, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }))
    await cache.put(META, new Response(JSON.stringify({ user, at: Date.now() })))
  } catch (e) {
    await caches.delete(name)
    throw e
  }
  await clearPages(name)
}

let saving = Promise.resolve()

self.addEventListener('message', (event) => {
  const msg = event.data || {}
  if (msg.type === 'save-pos') saving = saving.then(() => savePos(msg.user)).catch(() => {})
  else if (msg.type === 'clear-pos') saving = saving.then(() => clearPages()).catch(() => {})
  else return
  event.waitUntil(saving.then(() => event.ports[0]?.postMessage('done')))
})

function within(ms, promise) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])
}

async function posPage(request) {
  const network = fetch(request)
  network.catch(() => {})
  const current = await currentCache()
  const saved = current && (await current.cache.match(POS))
  if (!saved) return network.catch(offlinePage)
  try {
    const res = await within(PAGE_TIMEOUT_MS, network)
    // A redirect to the login page is a real answer; a server error isn't.
    return res.status >= 500 ? saved : res
  } catch {
    return saved
  }
}

async function staticFile(request) {
  const current = await currentCache()
  const saved = current && (await current.cache.match(request, { ignoreVary: true, ignoreSearch: true }))
  return saved || fetch(request)
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)

  // The web font is optional; without this a dead connection could hold the
  // whole page back while its stylesheet waits.
  if (url.hostname === 'fonts.googleapis.com') {
    event.respondWith(
      within(2000, fetch(request)).catch(() => new Response('', { headers: { 'content-type': 'text/css' } }))
    )
    return
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith(url.pathname === POS ? posPage(request) : fetch(request).catch(offlinePage))
  } else if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(staticFile(request))
  } else if (url.pathname === POS && url.searchParams.has('_rsc')) {
    // An in-app click on "Shitjet": fail fast so Next loads the page itself,
    // which the branch above answers.
    event.respondWith(within(PAGE_TIMEOUT_MS, fetch(request)).catch(() => Response.error()))
  }
})
