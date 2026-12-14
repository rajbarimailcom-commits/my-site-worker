// Opens the secret worker page in a real headless browser and keeps it open ~2.5 minutes,
// so the site's own script can render the photo card and publish it.
const { chromium } = require('playwright');
(async () => {
  const url = process.env.PC_AUTO_URL;
  if (!url) { console.error('PC_AUTO_URL secret is missing'); process.exit(1); }
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.on('console', m => console.log('page:', m.text()));
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  console.log('worker page opened');
  await page.waitForTimeout(150000);
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
