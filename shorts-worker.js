// Shorts / Reels renderer. Runs on GitHub Actions (free).
// For each queued news post: voice (Google TTS) + animated design frames (headless Chromium) -> MP4 (ffmpeg)
// -> uploaded to the website, which then publishes it to YouTube Shorts and Facebook Reels.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'); const path = require('path'); const os = require('os');

const BASE = (process.env.SHORTS_API_BASE || '').replace(/\/?$/, '/');
const KEY = process.env.SHORTS_KEY || '';
const ENV_TTS_KEY = process.env.GOOGLE_TTS_KEY || '';
const MAX_JOBS = parseInt(process.env.SHORTS_MAX_JOBS || '2', 10);
const FPS = 20, OUT_FPS = 30, PAR = 3;
if (!BASE || !KEY) { console.error('SHORTS_API_BASE / SHORTS_KEY secrets missing'); process.exit(1); }

const sh = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).toString();
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

function chunks(text, max) {
  const out = []; let cur = '';
  for (const part of text.replace(/\s+/g, ' ').split(/(?<=[।.!?])\s+/)) {
    if (!part) continue;
    if ((cur + ' ' + part).trim().length <= max) { cur = (cur + ' ' + part).trim(); continue; }
    if (cur) out.push(cur); cur = '';
    let p = part;
    while (p.length > max) { let i = p.lastIndexOf(' ', max); if (i < 40) i = max; out.push(p.slice(0, i)); p = p.slice(i).trim(); }
    cur = p;
  }
  if (cur) out.push(cur);
  return out;
}
async function ttsChunk(txt, tts) {
  const key = tts.key || ENV_TTS_KEY;
  if (tts.engine === 'cloud' && key) {
    const r = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize?key=' + encodeURIComponent(key), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: { text: txt }, voice: { languageCode: 'bn-IN', name: tts.voice || 'bn-IN-Standard-A' }, audioConfig: { audioEncoding: 'MP3', speakingRate: tts.speed || 1.0 } })
    });
    const j = await r.json(); if (!j.audioContent) throw new Error('Cloud TTS: ' + JSON.stringify(j).slice(0, 200));
    return Buffer.from(j.audioContent, 'base64');
  }
  const u = 'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=bn&q=' + encodeURIComponent(txt);
  let last;
  for (let a = 0; a < 3; a++) {
    const r = await fetch(u, { headers: { 'User-Agent': UA, Referer: 'https://translate.google.com/' } });
    if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length > 500) return b; }
    last = r.status; await new Promise(s => setTimeout(s, 1500));
  }
  throw new Error('Google TTS failed (' + last + ')');
}
async function makeVoice(job, dir) {
  const tts = job.tts || {}; const parts = chunks(job.speech, tts.engine === 'cloud' ? 380 : 170);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const f = path.join(dir, `v${i}.mp3`); fs.writeFileSync(f, await ttsChunk(parts[i], tts)); files.push(f);
  }
  const list = path.join(dir, 'list.txt'); fs.writeFileSync(list, files.map(f => `file '${f}'`).join('\n'));
  const raw = path.join(dir, 'voice.mp3');
  const speed = tts.engine === 'cloud' ? 1 : Math.min(1.3, Math.max(0.8, tts.speed || 1));
  sh('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-af', `atempo=${speed},loudnorm=I=-16:TP=-1.5:LRA=11`, '-ar', '44100', '-ac', '2', '-b:a', '128k', raw]);
  return raw;
}
const probe = f => parseFloat(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]));

async function renderFrames(browser, url, dir, total, D) {
  const idx = Array.from({ length: total }, (_, i) => i);
  let next = 0;
  const worker = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 90000 });
    await page.waitForFunction('window.__ready===true', null, { timeout: 30000 });
    while (true) {
      const i = next++; if (i >= total) break;
      await page.evaluate(t => window.setT(t), Math.min(D, i / FPS));
      await page.screenshot({ path: path.join(dir, `f_${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 88 });
    }
    await ctx.close();
  };
  await Promise.all(Array.from({ length: PAR }, worker));
}

async function api(u, opt = {}) { const r = await fetch(u, { ...opt, headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9', ...(opt.headers || {}) } }); const t = await r.text(); try { return JSON.parse(t); } catch (e) { throw new Error('API ' + r.status + ': ' + t.slice(0, 160)); } }

async function doJob(browser, job) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv_'));
  try {
    const voice = await makeVoice(job, dir);
    const aDur = probe(voice); const lead = 0.8, tail = 1.6;
    const D = Math.max(12, Math.min(job.max_seconds, aDur + lead + tail));
    console.log(`job ${job.post_id}: design ${job.design}, voice ${aDur.toFixed(1)}s, video ${D.toFixed(1)}s`);
    const total = Math.ceil(D * FPS);
    await renderFrames(browser, job.card_url + '&dur=' + D.toFixed(2), dir, total, D);
    const out = path.join(dir, 'out.mp4');
    sh('ffmpeg', ['-y', '-framerate', String(FPS), '-i', path.join(dir, 'f_%05d.jpg'), '-i', voice,
      '-filter_complex', `[0:v]fps=${OUT_FPS},format=yuv420p[v];[1:a]adelay=${Math.round(lead * 1000)}|${Math.round(lead * 1000)},apad,atrim=0:${D.toFixed(2)},afade=t=out:st=${(D - 0.7).toFixed(2)}:d=0.7[a]`,
      '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-profile:v', 'high', '-c:a', 'aac', '-b:a', '128k', '-t', D.toFixed(2), '-movflags', '+faststart', out]);
    const size = fs.statSync(out).size; console.log('mp4 size', (size / 1e6).toFixed(1) + 'MB');
    const fd = new FormData(); fd.append('video', new Blob([fs.readFileSync(out)], { type: 'video/mp4' }), 'short.mp4');
    const up = await api(job.upload_url, { method: 'POST', body: fd });
    if (!up.ok) throw new Error('upload: ' + (up.msg || 'failed'));
    const pub = await api(job.publish_url, { method: 'POST' });
    console.log('publish:', JSON.stringify(pub).slice(0, 300));
  } catch (e) {
    console.error('job failed:', e.message);
    try { await api(job.fail_url, { method: 'POST', body: new URLSearchParams({ msg: String(e.message).slice(0, 300) }) }); } catch (_) {}
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

(async () => {
  const browser = await chromium.launch({ args: ['--font-render-hinting=none', '--disable-gpu'] });
  for (let n = 0; n < MAX_JOBS; n++) {
    const r = await api(BASE + 'shorts-api/next?key=' + encodeURIComponent(KEY));
    if (!r.ok) { console.error('next failed', JSON.stringify(r)); break; }
    if (!r.job) { console.log('queue empty'); break; }
    await doJob(browser, r.job);
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
