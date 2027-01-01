import { writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const origin = process.argv[2] ?? 'https://moxio.lol';
const output = process.argv[3] ?? '.memeify-data/performance/baseline.json';
const assets = process.env.MEMEIFY_BENCH_ASSETS;
const fixturePath = process.env.MEMEIFY_BENCH_FIXTURE;
const headers = { 'Content-Type': 'application/json', 'X-Memeify-Request': '1', Origin: origin };
const percentile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
const safeUrl = value => {
  try { const url = new URL(value); url.search = ''; return url.href; } catch { return value; }
};
async function readPage(path, body) {
  const start = performance.now();
  const response = await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const bytes = await response.arrayBuffer();
  if (!response.ok) throw Error(path + ' returned ' + response.status);
  return { ms: performance.now() - start, bytes: bytes.byteLength, encoding: response.headers.get('content-encoding'),
    serverMs: Number(/dur=([\d.]+)/.exec(response.headers.get('server-timing') ?? '')?.[1]) || null,
    data: JSON.parse(Buffer.from(bytes)) };
}
const first = await readPage('/api/home', {});
const fullFeed = [...first.data.posts, ...(await readPage('/api/home/page', { ids: first.data.remainingIds.slice(0, 20) })).data.posts];
const ids = first.data.remainingIds.slice(0, 20);
const result = { origin, recordedAt: new Date().toISOString(), api: {}, media: [] };
for (const [path, body] of [['/api/home', {}], ['/api/home/page', { ids }]]) {
  const times = [], serverTimes = [];
  let last;
  for (let i = 0; i < Number(process.env.MEMEIFY_BENCH_SAMPLES ?? 30); i++) {
    last = await readPage(path, body); times.push(last.ms); if(last.serverMs!==null) serverTimes.push(last.serverMs);
  }
  result.api[path] = { samples: times.length, p50: percentile(times, .5), p95: percentile(times, .95),
    serverP95: serverTimes.length ? percentile(serverTimes,.95) : null, bytes: last.bytes, encoding: last.encoding };
}
for (const post of [...first.data.posts, ...(await readPage('/api/home/page', { ids })).data.posts].filter(p => p.kind !== 'text').slice(0, 12)) {
  const start = performance.now();
  const response = await fetch(new URL(post.media, origin), { headers: post.kind === 'video' ? { Range: 'bytes=0-65535' } : {} });
  const bytes = await response.arrayBuffer();
  result.media.push({ id: post.id, kind: post.kind, url: post.media, bytes: bytes.byteLength, ms: performance.now() - start,
    cache: response.headers.get('cache-control'), contentRange: response.headers.get('content-range'), type: response.headers.get('content-type') });
}
const debug = 'http://127.0.0.1:9340';
let socket, context;
try {
  const version = await fetch(debug + '/json/version').then(r => r.json());
  socket = new WebSocket(version.webSocketDebuggerUrl);
  const pending = new Map();
  const network = new Map();
  let networkRequests = 0;
  let requestHandler;
  let next = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Fetch.requestPaused') void requestHandler(message.params);
    if (message.method === 'Network.requestWillBeSent') {
      networkRequests++;
      const p = message.params;
      network.set(p.requestId, { url: safeUrl(p.request.url), type: p.type, start: p.timestamp, bytes: 0 });
    }
    if (message.method === 'Network.responseReceived') {
      const p = message.params;
      const row = network.get(p.requestId);
      if (row) Object.assign(row, { status: p.response.status, ttfb: p.response.timing?.receiveHeadersEnd, mime: p.response.mimeType });
    }
    if (message.method === 'Network.loadingFinished') {
      const row = network.get(message.params.requestId);
      if (row) Object.assign(row, { bytes: message.params.encodedDataLength, duration: (message.params.timestamp - row.start) * 1000 });
    }
    pending.get(message.id)?.(message); pending.delete(message.id);
  };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  async function command(method, params = {}, sessionId) {
    const id = ++next;
    const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('CDP timeout ' + method)), 30_000);
      pending.set(id, data => { clearTimeout(timeout); resolve(data); });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
    if (response.error) throw Error(response.error.message);
    return response.result;
  }
  context = (await command('Target.createBrowserContext')).browserContextId;
  const { targetId } = await command('Target.createTarget', { url: 'about:blank', browserContextId: context });
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => command(method, params, sessionId);
  async function evaluate(expression) {
    const data = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (data.exceptionDetails) throw Error(data.exceptionDetails.text);
    return data.result.value;
  }
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: false });
  if (assets || fixturePath) {
    const { readFile } = await import('node:fs/promises');
    const fixture = fixturePath ? JSON.parse(await readFile(fixturePath, 'utf8')) : first.data;
    requestHandler = async ({ requestId, request }) => {
      const path = new URL(request.url).pathname;
      let body, type;
      if (fixturePath && path === '/api/home') {
        const { allPosts, ...page } = fixture;
        body = Buffer.from(JSON.stringify(page)); type = 'application/json';
      } else if (fixturePath && path === '/api/home/page') {
        const ids = JSON.parse(request.postData).ids;
        const all = fixture.allPosts ?? fullFeed;
        body = Buffer.from(JSON.stringify({ posts: ids.map(id => all.find(post => post.id === id)).filter(Boolean) })); type = 'application/json';
      } else if (assets && (path === '/' || path.startsWith('/assets/'))) {
        body = await readFile(assets + (path === '/' ? '/index.html' : path)).catch(() => null);
        type = path === '/' ? 'text/html' : path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'font/woff2';
      }
      if (!body) return send('Fetch.continueRequest', { requestId });
      return send('Fetch.fulfillRequest', { requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: type }], body: body.toString('base64') });
    };
    await send('Fetch.enable', { patterns: [{ urlPattern: origin + '/*' }] });
  }
  await send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750, connectionType: 'cellular4g' });
  await send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Performance.enable');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.feedMetrics = {lcp:0,cls:0,longTasks:0,longTaskMs:0,interactions:[],firstMeme:0,firstVideo:0,shifts:[]};
    function mediaReady(e) {
      if(!e.target.closest?.('[data-feed-post] .post-media')) return;
      const r=e.target.getBoundingClientRect();
      if(r.bottom>0 && r.top<innerHeight && !window.feedMetrics.firstMeme) window.feedMetrics.firstMeme=performance.now();
      if(e.type==='loadeddata' && !window.feedMetrics.firstVideo) window.feedMetrics.firstVideo=performance.now();
    }
    document.addEventListener('load',mediaReady,true);
    document.addEventListener('loadeddata',mediaReady,true);
    new PerformanceObserver(list => list.getEntries().forEach(e => window.feedMetrics.lcp=e.startTime)).observe({type:'largest-contentful-paint',buffered:true});
    new PerformanceObserver(list => list.getEntries().forEach(e => {if(!e.hadRecentInput) {
      window.feedMetrics.cls+=e.value;
      window.feedMetrics.shifts.push({time:e.startTime,value:e.value,sources:e.sources.map(s=>({tag:s.node?.tagName,classes:s.node?.className,previous:s.previousRect.toJSON(),current:s.currentRect.toJSON()}))});
    }})).observe({type:'layout-shift',buffered:true});
    new PerformanceObserver(list => list.getEntries().forEach(e => {window.feedMetrics.longTasks++;window.feedMetrics.longTaskMs+=e.duration})).observe({type:'longtask',buffered:true});
    new PerformanceObserver(list => list.getEntries().forEach(e => {if(e.interactionId) window.feedMetrics.interactions.push(e.duration)})).observe({type:'event',buffered:true,durationThreshold:16});
  ` });
  const started = performance.now();
  await send('Page.navigate', { url: origin });
  let initialReady;
  for (let i = 0; i < 100; i++) {
    if (await evaluate("document.querySelectorAll('[data-feed-post]').length >= 20")) { initialReady = performance.now() - started; break; }
    await delay(250);
  }
  await delay(Math.max(0,12000-(performance.now()-started)));
  result.browser = { profile: 'Chrome mobile emulation, 390×844 DPR2, 4× CPU, 1.6 Mbps down/0.75 Mbps up, 150ms RTT; desktop host, not physical Android',
    initialReady, initial: await evaluate("({ ...window.feedMetrics, cards:document.querySelectorAll('[data-feed-post]').length, dom:document.getElementsByTagName('*').length, images:[...document.images].filter(i=>i.closest('[data-feed-post]')).map(i=>({src:i.currentSrc,loaded:i.complete,width:i.naturalWidth,height:i.naturalHeight})), resources:performance.getEntriesByType('resource').map(r=>({name:r.name,duration:r.duration,transferSize:r.transferSize,encodedBodySize:r.encodedBodySize,initiatorType:r.initiatorType})) })"),
    initialNetwork: [...network.values()], initialRequests: networkRequests, beforeScroll: await send('Performance.getMetrics') };
  // A real input event supplies a lab interaction duration. This is not field INP.
  const point = await evaluate("(()=>{const r=document.querySelector('[data-feed-post] .moxie-action').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  await delay(500);
  await evaluate("document.querySelector('dialog:modal .modal-header button')?.click()");
  result.browser.initial.resources = result.browser.initial.resources.map(resource=>({...resource,name:safeUrl(resource.name)}));
  result.browser.scrolling = await evaluate(`new Promise(resolve=>{
    const frames=[];let previous=performance.now();const start=previous;
    function tick(now){frames.push(now-previous);previous=now;window.scrollBy(0,120);
      if(now-start<8000) requestAnimationFrame(tick);
      else resolve({frames:frames.length,over32ms:frames.filter(n=>n>32).length,p95:frames.sort((a,b)=>a-b)[Math.ceil(frames.length*.95)-1],cards:document.querySelectorAll('[data-feed-post]').length,scrollY});
    } requestAnimationFrame(tick);
  })`);
  result.browser.afterScroll = await send('Performance.getMetrics');
  result.browser.final = await evaluate("({...window.feedMetrics,cards:document.querySelectorAll('[data-feed-post]').length,dom:document.getElementsByTagName('*').length})");
  result.browser.memoryCheckpoints = {};
  if (process.env.MEMEIFY_BENCH_EXTENDED === '1') {
    for (const target of [100,240]) {
      for (let attempt=0;attempt<24;attempt++) {
        const count = await evaluate("document.querySelectorAll('[data-feed-post]').length");
        if(count>=target) break;
        await evaluate("window.scrollTo(0,document.body.scrollHeight); document.querySelector('.feed-more button:not(:disabled)')?.click()");
        await delay(600);
      }
      await send('HeapProfiler.collectGarbage');
      result.browser.memoryCheckpoints[target] = { actualCards: await evaluate("document.querySelectorAll('[data-feed-post]').length"), metrics: await send('Performance.getMetrics') };
    }
  }
  await command('Target.disposeBrowserContext', { browserContextId: context });
} catch (error) { result.browserError = error.message; }
finally { socket?.close(); }
await mkdir(new URL('../.memeify-data/performance/', import.meta.url), { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ output, api: result.api, media: result.media.map(({kind,bytes,ms})=>({kind,bytes,ms})), browser: result.browser && {initialReady:result.browser.initialReady,metrics:{...result.browser.initial,images:undefined,resources:undefined},scrolling:result.browser.scrolling,final:result.browser.final}, error:result.browserError }, null, 2));
