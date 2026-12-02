// Capture a WHOLE pod on ONE variant.
//
// Passive observation cannot do this: Twitch's signed variant URL rotates at the break, so the
// player's own requests only ever cover part of a pod on any single URL. Every fixture so far is
// truncated for that reason, which is what made "Twitch only discloses one ad" look true.
//
// So poll one variant on a fixed 2s cadence instead, from inside the page via fetch() -- same
// origin, same cookies, indistinguishable from player traffic -- and keep going right through the
// break. Continuity becomes ours to control rather than the player's to break.
const fs = require('fs'), http = require('http');
const CHANNEL = process.argv[2];
const PORT = Number(process.argv[3] || 9250);
const MAX_MIN = Number(process.argv[4] || 25);
const OUT = process.argv[5] || 'pod.har';
if (!CHANNEL) {
    process.stderr.write('usage: capture-pod.js <channel> [port] [max-minutes] [out.har]\n'
                       + '       (start Chrome with --remote-debugging-port=<port> first)\n');
    process.exit(1);
}
const get = (p) => new Promise((res, rej) => { http.get({host:'127.0.0.1',port:PORT,path:p},(r)=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>res(JSON.parse(d)));}).on('error',rej); });

(async () => {
  const v = await get('/json/version');
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  let id = 0; const pend = new Map(), sentM = new Map();
  const send = (m,p,s) => new Promise(r => { const i=++id; pend.set(i,r); sentM.set(i,m);
    ws.send(JSON.stringify({id:i, method:m, params:p||{}, sessionId:s})); });
  let page = null; const seenVariants = [];
  await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) {
      if (m.error) console.log('  CDP ERROR ' + sentM.get(m.id) + ': ' + m.error.message);
      pend.get(m.id)(m.result); pend.delete(m.id); return;
    }
    if (m.method === 'Target.attachedToTarget') {
      const s = m.params.sessionId, ti = m.params.targetInfo;
      if (ti.type === 'page') { page = s; await send('Page.enable',{},s);
        await send('Emulation.setFocusEmulationEnabled',{enabled:true},s); }
      await send('Network.enable',{},s);
      await send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true},s);
      await send('Runtime.runIfWaitingForDebugger',{},s);
    }
    // Learn variant URLs from the player's own traffic.
    if (m.method === 'Network.responseReceived' && m.params.response) {
      const u = m.params.response.url;
      if (/\/v1\/playlist\/.*\.m3u8/.test(u) && !seenVariants.includes(u)) { seenVariants.push(u); }
    }
  });
  await send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true});
  await send('Target.createTarget',{url:'https://www.twitch.tv/'+CHANNEL});
  console.log('waiting for a variant URL from the player...');
  for (let i = 0; i < 90 && !seenVariants.length; i++) { await new Promise(r=>setTimeout(r,1000)); }
  if (!seenVariants.length) { console.log('no variant URL seen'); process.exit(1); }
  let url = seenVariants[seenVariants.length - 1];
  console.log('polling ONE variant every 2s: ...' + url.slice(-30));

  const entries = []; let adSeen = 0, cleanAfter = 0, relearns = 0;
  const deadline = Date.now() + MAX_MIN * 60000;
  while (Date.now() < deadline) {
    const r = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression:
      "fetch(" + JSON.stringify(url) + ",{cache:'no-store'}).then(r=>r.status===200?r.text():'')"
        + ".catch(()=>'')" }, page);
    const text = (r && r.result && r.result.value) || '';
    if (!text) {
      // Signed URL expired or rotated: re-learn, and note the discontinuity honestly.
      relearns++;
      const fresh = seenVariants[seenVariants.length - 1];
      if (fresh && fresh !== url) { url = fresh; console.log('  re-learned variant (#'+relearns+')'); }
      await new Promise(r2=>setTimeout(r2,2000));
      continue;
    }
    entries.push({ startedDateTime: new Date().toISOString(),
                   request: { url: url },
                   response: { content: { text: text, mimeType: 'application/x-mpegURL' } } });
    const isAd = text.includes('twitch-stitched-ad');
    if (isAd) { adSeen++; cleanAfter = 0; if (adSeen === 1) console.log('  AD BREAK, polling through it'); }
    else if (adSeen) { cleanAfter++; }
    if (entries.length % 50 === 0) { console.log('  '+entries.length+' polls, '+adSeen+' ad-laden'); }
    // Stop only well past the pod: 45 clean polls is ~90s, longer than any declared pod tail.
    if (adSeen && cleanAfter >= 45) { console.log('  pod complete plus 90s of clean, stopping'); break; }
    await new Promise(r2=>setTimeout(r2,2000));
  }
  fs.writeFileSync(OUT, JSON.stringify({ log: { version:'1.2', entries: entries } }));
  console.log('saved '+entries.length+' single-variant polls to '+OUT+' ('+adSeen+' ad-laden, '+relearns+' re-learns)');
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
