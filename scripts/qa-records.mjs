import { chromium } from 'playwright-core';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:39002';
const OUT = '/tmp/records-qa';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const results = [];
const errors = [];
function ok(name, cond, extra = '') { results.push({ name, ok: Boolean(cond), extra }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' :: ' + extra : '')); }
function watch(page, tag, ownErrors) {
  page.on('pageerror', (e) => ownErrors.push(tag + ' pageerror: ' + e.message.slice(0, 400)));
  page.on('console', (m) => { if (m.type() === 'error') ownErrors.push(tag + ' console: ' + m.text().slice(0, 300)); });
}
const page = await context.newPage();
const own = [];
watch(page, 'main', own);
const recRequests = [];
page.on('request', (r) => { if (r.url().includes('/api/records')) recRequests.push({ url: r.url(), at: Date.now() }); });

async function idle(p) {
  await p.waitForTimeout(380);
  try { await p.waitForFunction(() => document.querySelector('.ngd-rec-loading') !== null, null, { timeout: 3000 }); } catch { /* no loading flash */ }
  await p.waitForFunction(() => !document.querySelector('.ngd-rec-loading') && document.querySelector('.ngd-rec-page') !== null, null, { timeout: 60000 });
  await p.waitForTimeout(650);
}
async function stateText(p) { return (await p.locator('.ngd-rec-state').innerText().catch(() => '')).replace(/\s+/g, ' ').trim(); }
async function scrollerInfo(p) {
  return p.evaluate(() => {
    const s = document.querySelector('.ngd-pagebody');
    if (!s) return null;
    const r = s.getBoundingClientRect();
    const tl = document.querySelector('.ngd-rec-timeline')?.getBoundingClientRect();
    const rail = document.querySelector('.ngd-rec-rail')?.getBoundingClientRect();
    const doc = document.documentElement;
    return { bodyW: document.body.scrollWidth, innerW: window.innerWidth, docW: doc.scrollWidth, clientW: doc.clientWidth, scrollTop: Math.round(s.scrollTop), scrollH: s.scrollHeight, clientH: s.clientHeight, sw: s.scrollWidth, cw: s.clientWidth, sTop: Math.round(r.top), tlLeft: tl ? Math.round(tl.left) : null, tlRight: tl ? Math.round(tl.right) : null, railRight: rail ? Math.round(rail.right) : null, railBottom: rail ? Math.round(rail.bottom) : null };
  });
}

// ---------- 1. initial render ----------
await page.goto(BASE + '/desktop#/records', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.ngd-rec-page', { timeout: 60000 });
await idle(page);
const countInit = { msg: await page.locator('.ngd-rec-msg').count(), settle: await page.locator('.ngd-rec-settle').count(), day: await page.locator('.ngd-rec-daygroup').count(), month: await page.locator('.ngd-rec-monthblock').count() };
ok('initial loads 18 items (8 msg / 10 settle)', countInit.msg === 8 && countInit.settle === 10, JSON.stringify(countInit));
ok('initial 6 day groups', countInit.day === 6, 'days=' + countInit.day);
ok('page title is 协会的旧档案', (await page.locator('.ngd-title').innerText()) === '协会的旧档案');
const homeBtns = await page.getByRole('button', { name: '回到主厅', exact: true }).count();
ok('exactly one 回到主厅 button', homeBtns === 1, 'count=' + homeBtns);
const bodyText = await page.locator('.ngd-rec').innerText();
ok('no placeholder copy', !/即将开放|正在装潢/.test(bodyText));
ok('no second 更早 entry when no more pages', (await page.getByRole('button', { name: /更早/ }).count()) === 0, 'buttons=' + (await page.getByRole('button', { name: /更早/ }).count()));
ok('end marker visible', /到这里就是协会最早的记录了/.test(bodyText));
ok('month header 2026年12月', (await page.locator('.ngd-rec-monthname').first().innerText()) === '2026年12月');
ok('attribute gains visible by default', (await page.locator('.ngd-rec-attr').count()) > 0, 'attr chips=' + (await page.locator('.ngd-rec-attr').count()));
ok('date rail shows 6 days', (await page.locator('.ngd-rec-dayitem').count()) === 6);
const s0 = await scrollerInfo(page);
ok('no horizontal overflow at 1440', s0.docW <= s0.innerW && s0.sw <= s0.cw, JSON.stringify(s0));
ok('timeline inside viewport and rail visible', s0.tlLeft >= 236 && s0.tlRight <= 1440 && s0.railRight <= 1440, JSON.stringify(s0));
await page.screenshot({ path: OUT + '/01-initial.png' });
await page.screenshot({ path: OUT + '/01-initial-full.png', fullPage: false });

// markdown rendering check: **bold** in demo message
ok('ChatText markdown renders strong', (await page.locator('.ngd-rec-bubble .chat-md strong').count()) > 0, 'strong=' + (await page.locator('.ngd-rec-bubble .chat-md strong').count()));

// ---------- 2. sticky scroll + date index jump ----------
await page.evaluate(() => { const s = document.querySelector('.ngd-pagebody'); if (s) s.scrollTop = 620; });
await page.waitForTimeout(350);
const sticky = await page.evaluate(() => {
  const s = document.querySelector('.ngd-pagebody').getBoundingClientRect();
  const day = document.querySelector('.ngd-rec-dayhead').getBoundingClientRect();
  const rail = document.querySelector('.ngd-rec-rail').getBoundingClientRect();
  const active = document.querySelector('.ngd-rec-dayitem.is-active .ngd-rec-daytext-l')?.textContent ?? null;
  return { sTop: Math.round(s.top), dayTop: Math.round(day.top), railTop: Math.round(rail.top), active };
});
ok('day header sticks to pagebody top', Math.abs(sticky.dayTop - sticky.sTop) <= 3, JSON.stringify(sticky));
ok('rail sticks near pagebody top', Math.abs(sticky.railTop - sticky.sTop) <= 6, JSON.stringify(sticky));
ok('scroll spy highlights a day', Boolean(sticky.active), String(sticky.active));
await page.screenshot({ path: OUT + '/02-scrolled-sticky.png' });

const targetLabel = await page.locator('.ngd-rec-dayitem').nth(2).locator('.ngd-rec-daytext-l').innerText();
await page.locator('.ngd-rec-dayitem').nth(2).click();
await page.waitForTimeout(400);
const jump = await page.evaluate(() => {
  const s = document.querySelector('.ngd-pagebody').getBoundingClientRect();
  const secs = [...document.querySelectorAll('.ngd-rec-daygroup')];
  const active = document.querySelector('.ngd-rec-dayitem.is-active .ngd-rec-daytext-l')?.textContent ?? null;
  const near = secs.map(x => ({ label: x.getAttribute('aria-label'), top: Math.round(x.getBoundingClientRect().top) })).sort((a,b) => Math.abs(a.top - s.top) - Math.abs(b.top - s.top))[0];
  return { sTop: Math.round(s.top), near, active };
});
ok('rail day click scrolls that day header to top', Math.abs(jump.near.top - jump.sTop) <= 3, JSON.stringify(jump));
ok('active rail item follows jump', (jump.active ?? '').includes(targetLabel.split(' · ')[0]), targetLabel + ' / ' + jump.active);
await page.screenshot({ path: OUT + '/03-date-index-jump.png' });

// ---------- 3. type filters ----------
const seg = (name) => page.locator('.ngd-rec-filter .ngd-seg-item', { hasText: name });
await seg('对话').click();
await idle(page);
const chatCounts = { msg: await page.locator('.ngd-rec-msg').count(), settle: await page.locator('.ngd-rec-settle').count() };
ok('对话 filter shows only messages', chatCounts.msg === 8 && chatCounts.settle === 0, JSON.stringify(chatCounts));
ok('对话 meta chip visible', (await page.locator('.ngd-rec-metachip', { hasText: '仅看对话' }).count()) === 1);
await page.screenshot({ path: OUT + '/04-filter-chat.png' });

await seg('结算').click();
await idle(page);
const setCounts = { msg: await page.locator('.ngd-rec-msg').count(), settle: await page.locator('.ngd-rec-settle').count() };
ok('结算 filter shows only settlements', setCounts.msg === 0 && setCounts.settle === 10, JSON.stringify(setCounts));
await page.screenshot({ path: OUT + '/05-filter-settlement.png' });
await seg('全部').click();
await idle(page);
ok('全部 filter restores 18', (await page.locator('.ngd-rec-msg').count()) === 8 && (await page.locator('.ngd-rec-settle').count()) === 10);

// ---------- 4. debounced search (200ms) ----------
recRequests.length = 0;
await page.locator('.ngd-rec-searchinput').fill('睡前阅读');
const tFill = Date.now();
await page.waitForRequest((r) => r.url().includes('/api/records') && r.url().includes('q='), { timeout: 5000 });
const debounceMs = Date.now() - tFill;
ok('search debounce around 200ms (150-1000ms)', debounceMs >= 150 && debounceMs <= 1000, 'measured=' + debounceMs + 'ms');
await idle(page);
const searchCounts = { msg: await page.locator('.ngd-rec-msg').count(), settle: await page.locator('.ngd-rec-settle').count(), total: await page.locator('.ngd-rec-msg, .ngd-rec-settle').count() };
ok('search has results and fewer than 18', searchCounts.total > 0 && searchCounts.total < 18, JSON.stringify(searchCounts));
ok('search chip shows query', (await page.locator('.ngd-rec-metachip', { hasText: '搜索「睡前阅读」' }).count()) === 1);
ok('search request carries q', recRequests.some((r) => decodeURIComponent(r.url).includes('q=睡前阅读')), 'reqs=' + recRequests.length);
await page.screenshot({ path: OUT + '/06-search.png' });

await page.locator('.ngd-rec-searchinput').fill('不存在的关键词zzz');
await idle(page);
await page.waitForFunction(() => document.querySelector('.ngd-rec-state .ngd-empty-title')?.textContent === '没有找到匹配的记录', null, { timeout: 25000 });
ok('filtered empty state shown', (await stateText(page)).includes('没有找到匹配的记录'), await stateText(page));
await page.screenshot({ path: OUT + '/07-empty-filtered.png' });
await page.getByRole('button', { name: '清除全部筛选' }).click();
await idle(page);
ok('clear filters returns 18', (await page.locator('.ngd-rec-msg, .ngd-rec-settle').count()) === 18);
ok('search input cleared after clear filters', (await page.locator('.ngd-rec-searchinput').inputValue()) === '');

// ---------- 5. date jump ----------
recRequests.length = 0;
await page.locator('.ngd-rec-dateinput').fill('2026-12-14');
await page.getByRole('button', { name: '跳到', exact: true }).click();
await idle(page);
const dateReq = recRequests.find((r) => r.url.includes('before='));
ok('date jump sends API before param', Boolean(dateReq), dateReq ? dateReq.url : 'none');
if (dateReq) {
  const before = Number(new URL(dateReq.url).searchParams.get('before'));
  const expected = new Date(2026, 11, 15, 0, 0, 0, 0).getTime();
  ok('before equals next-day local midnight (includes chosen day)', before === expected, before + ' vs ' + expected);
}
const dateCounts = { msg: await page.locator('.ngd-rec-msg').count(), settle: await page.locator('.ngd-rec-settle').count(), total: await page.locator('.ngd-rec-msg, .ngd-rec-settle').count(), days: await page.locator('.ngd-rec-daygroup').count() };
ok('date jump 2026-12-14 yields 7 older items and 5 days', dateCounts.total === 7 && dateCounts.days === 5, JSON.stringify(dateCounts));
ok('date chip shows 截至 2026年12月14日', (await page.locator('.ngd-rec-metachip', { hasText: '截至 2026年12月14日' }).count()) === 1);
await page.screenshot({ path: OUT + '/08-date-jump.png' });

await page.getByRole('button', { name: '回最新' }).click();
await idle(page);
ok('回最新 restores 18 items', (await page.locator('.ngd-rec-msg, .ngd-rec-settle').count()) === 18);

await page.locator('.ngd-rec-dateinput').fill('2026-12-01');
await page.getByRole('button', { name: '跳到', exact: true }).click();
await idle(page);
const emptyDate = await stateText(page);
ok('date with no records shows empty state with date copy', emptyDate.includes('2026年12月1日') && emptyDate.includes('没有找到匹配的记录'), emptyDate);
await page.screenshot({ path: OUT + '/09-date-empty.png' });
await page.getByRole('button', { name: '清除全部筛选' }).click();
await idle(page);
ok('clearing date empty state restores 18', (await page.locator('.ngd-rec-msg, .ngd-rec-settle').count()) === 18);

// ---------- 6. settlement detail expand ----------
const beforeDetails = await page.locator('.ngd-rec-settle-detail').count();
await page.locator('.ngd-rec-settle-toggle').first().click();
await page.waitForTimeout(300);
const afterDetails = await page.locator('.ngd-rec-settle-detail').count();
ok('settlement details expand', beforeDetails === 0 && afterDetails === 1, beforeDetails + ' -> ' + afterDetails);
const detailText = afterDetails ? await page.locator('.ngd-rec-settle-detail').first().innerText() : '';
ok('details include ratio/confidence/fact chips', /完成度/.test(detailText) && /判定置信/.test(detailText), detailText.replace(/\n/g, ' | ').slice(0, 120));
ok('expanded toggle says 收起详情', (await page.locator('.ngd-rec-settle-toggle').first().innerText()).includes('收起详情'));
await page.locator('.ngd-rec-settle').first().scrollIntoViewIfNeeded();
await page.waitForTimeout(200);
await page.screenshot({ path: OUT + '/10-settlement-expanded.png' });
await page.locator('.ngd-rec-settle-toggle').first().click();
await page.waitForTimeout(200);
ok('settlement details collapse', (await page.locator('.ngd-rec-settle-detail').count()) === 0);

// ---------- 7. navigation home ----------
await page.getByRole('button', { name: '回到主厅', exact: true }).click();
await page.waitForTimeout(700);
ok('回到主厅 navigates home', page.url().endsWith('#/home'), page.url());

console.log('MAIN ERRORS:', own.length ? JSON.stringify(own) : 'none');

// ---------- 8. load more (mocked split) + load-more error retry ----------
const all = await (await fetch(BASE + '/api/records?limit=200&kind=all')).json();
const itemTs = (it) => it.type === 'message' ? it.createdAt : it.settlement.createdAt;
const sorted = [...all.items].sort((a, b) => itemTs(b) - itemTs(a));
const p2 = await context.newPage();
const own2 = [];
watch(p2, 'loadmore', own2);
let failMore = true;
let moreCalls = 0;
await p2.route('**/api/records?*', async (route) => {
  const u = new URL(route.request().url());
  const before = u.searchParams.get('before');
  if (!before) {
    const first = sorted.slice(0, 10);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: first, hasMore: true, nextBefore: itemTs(first[9]) }) });
    return;
  }
  moreCalls += 1;
  if (failMore) { await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'mock' }) }); return; }
  const rest = sorted.filter((it) => itemTs(it) < Number(before));
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: rest, hasMore: false, nextBefore: null }) });
});
await p2.goto(BASE + '/desktop#/records', { waitUntil: 'domcontentloaded' });
await p2.waitForSelector('.ngd-rec-page', { timeout: 60000 });
await idle(p2);
ok('mocked first page: 10 items, 1 加载更早 entry', (await p2.locator('.ngd-rec-msg, .ngd-rec-settle').count()) === 10 && (await p2.getByRole('button', { name: /更早/ }).count()) === 1, 'items=' + (await p2.locator('.ngd-rec-msg, .ngd-rec-settle').count()));
await p2.screenshot({ path: OUT + '/11-load-more-before.png' });
await p2.getByRole('button', { name: '加载更早', exact: true }).click();
await p2.waitForSelector('.ngd-rec-moreerror', { timeout: 8000 });
ok('load-more error shows retry label + message', (await p2.locator('.ngd-rec-moreerror').innerText()).includes('更早的记录没能接上') && (await p2.locator('.ngd-rec-more').getByRole('button').innerText()).includes('重试加载更早'), await p2.locator('.ngd-rec-more').innerText());
ok('still only one 更早 entry after error', (await p2.getByRole('button', { name: /更早/ }).count()) === 1);
await p2.locator('.ngd-rec-more').scrollIntoViewIfNeeded();
await p2.screenshot({ path: OUT + '/12-load-more-error.png' });
failMore = false;
await p2.getByRole('button', { name: '重试加载更早', exact: true }).click();
await idle(p2);
await p2.waitForFunction(() => document.querySelectorAll('.ngd-rec-msg, .ngd-rec-settle').length === 18, null, { timeout: 8000 });
ok('retry appends to 18 and clears error', (await p2.locator('.ngd-rec-moreerror').count()) === 0 && (await p2.locator('.ngd-rec-msg, .ngd-rec-settle').count()) === 18);
ok('end marker replaces load-more button', (await p2.getByRole('button', { name: /更早/ }).count()) === 0 && /到这里就是协会最早的记录了/.test(await p2.locator('.ngd-rec').innerText()));
ok('load more request used before cursor', moreCalls >= 2, 'calls=' + moreCalls);
await p2.locator('.ngd-rec-more').scrollIntoViewIfNeeded();
await p2.screenshot({ path: OUT + '/13-load-more-done.png' });
console.log('LOADMORE ERRORS:', own2.length ? JSON.stringify(own2.filter(e => !/500/.test(e))) : 'none');
await p2.close();

// ---------- 9. initial error + retry ----------
const p3 = await context.newPage();
const own3 = [];
watch(p3, 'error', own3);
let failFirst = true;
await p3.route('**/api/records?*', async (route) => {
  if (failFirst) { await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'mock' }) }); return; }
  await route.continue();
});
await p3.goto(BASE + '/desktop#/records', { waitUntil: 'domcontentloaded' });
await p3.waitForSelector('.ngd-rec-page', { timeout: 60000 });
await p3.waitForFunction(() => document.querySelector('.ngd-rec-state .ngd-empty-title')?.textContent === '档案没能翻出来', null, { timeout: 15000 });
const errText = (await p3.locator('.ngd-rec-state').innerText()).replace(/\s+/g, ' ');
ok('initial error state + retry button', errText.includes('档案没能翻出来') && errText.includes('重新读取'), errText);
await p3.screenshot({ path: OUT + '/14-error.png' });
failFirst = false;
await p3.getByRole('button', { name: '重新读取' }).click();
await idle(p3);
ok('retry after error loads 18 items', (await p3.locator('.ngd-rec-msg, .ngd-rec-settle').count()) === 18);
await p3.close();

// ---------- 10. markdown image + message image lightbox ----------
const p4 = await context.newPage();
const own4 = [];
watch(p4, 'image', own4);
const imgUrl = BASE + '/icons/icon-192.png';
await p4.route('**/api/records?*', async (route) => {
  const res = await route.fetch();
  const json = await res.json();
  let firstMsg = null;
  for (const it of json.items ?? []) { if (it.type === 'message' && it.role === 'master') { firstMsg = it; break; } }
  if (firstMsg) { firstMsg.content = firstMsg.content + '\n\n![灯下的小景](' + imgUrl + ')'; firstMsg.image = imgUrl; }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
});
await p4.goto(BASE + '/desktop#/records', { waitUntil: 'domcontentloaded' });
await p4.waitForSelector('.ngd-rec-page', { timeout: 60000 });
await idle(p4);
const mdImg = p4.locator('.ngd-rec-bubble .chat-md img').first();
await mdImg.waitFor({ state: 'visible', timeout: 15000 });
await mdImg.scrollIntoViewIfNeeded();
await p4.waitForTimeout(300);
ok('markdown image renders inside bubble', (await p4.locator('.ngd-rec-bubble .chat-md img').count()) >= 1);
await mdImg.click();
await p4.waitForSelector('.ngd-lightbox', { timeout: 5000 });
ok('clicking markdown image opens lightbox', (await p4.locator('.ngd-lightbox img').getAttribute('src'))?.includes('/icons/icon-192.png'));
await p4.screenshot({ path: OUT + '/15-lightbox.png' });
await p4.keyboard.press('Escape');
await p4.waitForTimeout(300);
ok('Escape closes lightbox', (await p4.locator('.ngd-lightbox').count()) === 0);
const imgBtn = p4.locator('.ngd-rec-msgimage').first();
await imgBtn.scrollIntoViewIfNeeded();
await imgBtn.click();
await p4.waitForSelector('.ngd-lightbox', { timeout: 5000 });
ok('message.image opens lightbox', (await p4.locator('.ngd-lightbox img').count()) === 1);
await p4.keyboard.press('Escape');
await p4.waitForTimeout(200);
console.log('IMAGE ERRORS:', own4.length ? JSON.stringify(own4) : 'none');
await p4.close();

// ---------- 11. 140% text scale overflow check ----------
const p5 = await context.newPage();
const own5 = [];
watch(p5, 'scale140', own5);
await p5.goto(BASE + '/desktop?scale=1.4#/records', { waitUntil: 'domcontentloaded' });
await p5.waitForSelector('.ngd-rec-page', { timeout: 60000 });
await idle(p5);
const s140 = await p5.evaluate(() => { const s = document.querySelector('.ngd-pagebody'); const d = document.documentElement; const rail = document.querySelector('.ngd-rec-rail')?.getBoundingClientRect(); const datejump = document.querySelector('.ngd-rec-datejump')?.getBoundingClientRect(); const tl = document.querySelector('.ngd-rec-timeline')?.getBoundingClientRect(); return { docW: d.scrollWidth, innerW: innerWidth, sw: s?.scrollWidth, cw: s?.clientWidth, dateRight: datejump ? Math.round(datejump.right) : null, tlRight: tl ? Math.round(tl.right) : null, railRight: rail ? Math.round(rail.right) : null, railLeft: rail ? Math.round(rail.left) : null, dateW: datejump ? Math.round(datejump.width) : null }; });
ok('140% scale: no horizontal overflow', s140.docW <= s140.innerW && s140.sw <= s140.cw, JSON.stringify(s140));
await p5.screenshot({ path: OUT + '/16-scale-140.png' });
await p5.close();

await browser.close();
const failed = results.filter(r => !r.ok);
console.log('\n=== SUMMARY ===');
console.log('checks:', results.length, 'passed:', results.length - failed.length, 'failed:', failed.length);
if (failed.length) console.log('FAILED:', JSON.stringify(failed, null, 1));
console.log('MAIN ERRORS:', own.length ? JSON.stringify(own) : 'none');
fs.writeFileSync(OUT + '/result.json', JSON.stringify({ results, errors }, null, 2));
process.exit(failed.length ? 1 : 0);
