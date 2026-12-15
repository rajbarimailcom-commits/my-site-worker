// Opens the secret worker page, waits for the share result and prints what happened.
// Logs of a public repo are public, so keys and tokens are never printed.
const { chromium } = require('playwright');
const clean = s => String(s).replace(/(key|auto|token)=[^&\s"']+/gi, '$1=***').slice(0, 400);
(async () => {
  const url = process.env.PC_AUTO_URL;
  if (!url) { console.error('PC_AUTO_URL secret is missing'); process.exit(1); }
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  let busy = false, last = Date.now();
  page.on('console', m => console.log('console:', clean(m.text())));
  page.on('pageerror', e => console.log('JS error:', clean(e.message)));
  page.on('requestfailed', r => console.log('request failed:', clean(r.url()), r.failure() && r.failure().errorText));
  page.on('response', async r => {
    const u = r.url();
    try {
      if (r.status() >= 400) console.log('HTTP', r.status(), clean(u));
      if (u.includes('pc-auto/next')) {
        const j = await r.json();
        if (j.post_id) { busy = true; last = Date.now(); console.log('claimed post', j.post_id); }
        else console.log('nothing to share');
      }
      if (u.includes('mahamudfutureit-photocard/')) {
        console.log('card page', r.status(), r.request().resourceType());
        if (r.request().resourceType() === 'document') {
          const h = await r.text();
          const t = h.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          console.log('card html: length', h.length, '| auto script:', h.includes('auto: '), '| html2canvas tag:', h.includes('html2canvas.min.js'), '| ends with </html>:', /<\/html>\s*$/i.test(h));
          console.log('card text start:', clean(t.slice(0, 160)));
          console.log('card html end:', clean(h.slice(-160).replace(/\s+/g, ' ')));
        }
      }
      if (u.includes('social-publish.php')) console.log('publish result', r.status(), clean(await r.text()));
      if (u.includes('pc-auto/done')) { busy = false; last = Date.now(); console.log('done reported'); }
    } catch (e) { console.log('read error:', clean(e.message)); }
  });
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    console.log('worker page opened');
    const start = Date.now();
    // stay at least 40s, and never close while a card is still rendering (max about 3.7 min)
    while (Date.now() - start < 220000) {
      await page.waitForTimeout(5000);
      if (!busy && Date.now() - start > 40000 && Date.now() - last > 20000) break;
    }
    if (busy) console.log('TIMEOUT: card render/publish did not finish');
  } catch (e) { console.error(clean(e.message)); process.exitCode = 1; }
  await browser.close();
})();
