// Teste local da interface compilada. Todas as respostas são fictícias e o navegador fica offline.
'use strict';
const pw = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const dir = process.env.RESULTS || path.join(__dirname, 'build', 'visual');
if (dir) fs.mkdirSync(dir, { recursive: true });
const integrated = !!process.env.INTEGRATED;
const original = !!process.env.ORIGINAL;
const status = {
  accountCreated: true,
  wifiConfigured: true,
  authenticated: true,
  ip: '192.0.2.53',
  hostname: 'daumblock',
};
const topClients = ['Celular', 'TV da sala', 'Notebook', 'Console', 'Tablet', 'Escritório'].map(
  (name, i) => ({
    ip: '192.0.2.' + (10 + i),
    name,
    icon: i,
    count: 1234 - i * 130,
    blocked: 200 - i * 24,
  }),
);
const entries = [
  'ads.example.org',
  'www.example.org',
  'tv.example.com',
  'example.com',
  'loja.example.net',
  'nas.home.arpa',
  'example.net',
  'jogar.example.org',
].map((domain, i) => ({
  domain,
  ts: Math.floor(Date.now() / 1000) - i * 8,
  status: [1, 0, 6, 4, 2, 10, 5, 9][i],
  client: topClients[i % 6].ip,
  clientName: topClients[i % 6].name,
  qtype: 1,
  lat: i,
}));
const hourlyAllowed = Array.from(
  { length: 24 },
  (_, i) =>
    [
      18, 19, 8, 6, 5, 12, 42, 176, 201, 153, 125, 170, 150, 144, 180, 190, 210, 193, 213, 189, 132, 144,
      78, 46,
    ][i],
);
const dashboard = {
  ...status,
  topClients,
  protectionActive: true,
  protectionMode: 'on',
  upstreamMode: 0,
  localDnsCount: 1,
  safeSearch: true,
  totalQueries: 4821,
  blockedQueries: 840,
  blockedPct: 17.4,
  avgLatencyMs: 11,
  cacheHitPct: 45,
  chipModel: 'ESP32-C3',
  uptimeSec: 240372,
  freeHeap: 124500,
  totalHeap: 327680,
  fsUsed: 552960,
  fsTotal: 851968,
  ssid: 'Casa',
  rssi: -57,
  dohServed: 2345,
  cacheUsed: 25,
  cacheMax: 60,
  hourlyAllowed,
  hourlyBlocked: hourlyAllowed.map((v) => Math.floor(v / 5)),
  topBlocked: [{ name: 'ads.example.org', count: 78 }],
  topQueried: [{ name: 'example.com', count: 374 }],
  totalHashes: 65531,
  estRawBytes: 1457520,
};
const api = {
  '/api/status': status,
  '/api/dashboard': dashboard,
  '/api/sync/status': { running: false, done: true, phase: 4, hadError: false, flashLimit: false, totalEnabledLists: 2, uniqueHashes: 65531 },
  '/api/wifi/scan': {
    networks: [
      { ssid: 'Casa', rssi: -56, open: false },
      { ssid: 'Visitantes', rssi: -71, open: false },
    ],
  },
  '/api/rules': {
    youtubeRestrict: 1,
    safeSearch: true,
    nativeMask: 8,
    appsMask: 1,
    categoriesMask: 2,
    bedtimeEnabled: true,
    bedtimeStart: 22,
    bedtimeEnd: 7,
    deny: ['tracker.example.org'],
    allow: ['loja.example.net'],
  },
  '/api/lists': {
    lists: [
      {
        name: 'AdGuard DNS',
        url: 'https://example.org/a.txt',
        enabled: true,
        count: 60231,
        httpCode: 200,
      },
      { name: 'Malware', url: 'https://example.org/b.txt', enabled: true, count: 5300, httpCode: 200 },
    ],
    totalHashes: 65531,
    estRawBytes: 1457520,
    fsTotal: 851968,
    fsFree: 299008,
    autoUpdateMode: 1,
  },
  '/api/querylog': { entries, blockedEntries: entries.filter((e) => [1, 2, 6, 9].includes(e.status)) },
  '/api/local-dns': {
    max: 64,
    records: [{ idx: 0, domain: 'nas.home.arpa', type: 'A', ip: '192.0.2.65', enabled: true }],
  },
  '/api/settings': {
    cacheEnabled: true,
    retentionDays: 30,
    wifiSsid: 'Casa',
    hostname: 'daumblock',
    adminUser: 'exemplo',
    recoveryApEnabled: true,
  },
};
dashboard.dailyHistory = Array.from({ length: 30 }, (_, i) => ({
  d: 20750 + i,
  a: hourlyAllowed[i % 24] * 8,
  b: hourlyAllowed[i % 24],
}));
async function run() {
  const browser = await pw[process.env.ENGINE || 'chromium'].launch();
  try {
    const page = await browser.newPage({
      // WebKit interrompe até as rotas simuladas em modo offline. Todas as URLs passam pela interceptação abaixo.
      offline: process.env.ENGINE !== 'webkit',
      locale: 'pt-BR',
      timezoneId: 'America/Sao_Paulo',
      colorScheme: 'light',
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(5000);
    const out = [],
      errors = [],
      extra = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 90)));
    const html = fs
      .readFileSync(process.env.SOURCE || __dirname + '/build/visual.h', 'utf8')
      .split('R"rawliteral(')[1]
      .split(')rawliteral"')[0];
    await page.route('**/*', async (r) => {
      const u = new URL(r.request().url()),
        p = u.pathname;
      if (u.origin !== 'https://exemplo.test') return r.abort();
      if (p === '/') return r.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
      if (Object.hasOwn(api, p)) return r.fulfill({ json: api[p] });
      if (p === '/logo-icon.svg')
        return r.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
        });
      return r.abort();
    });
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
      [320, 700],
      [768, 900],
      [901, 760],
      [1024, 768],
      [360, 740],
      [1280, 800],
    ]) {
      await page.setViewportSize({ width, height });
      async function shot(id, fn, full = false) {
        if (fn) await page.evaluate(fn);
        await page.waitForTimeout(65);
        const m = await page.evaluate(async () => {
          await document.fonts.ready;
          const visible = (e) =>
            e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
          const hero = document.querySelector('#hero-title')?.innerText || '';
          const unlabelled = Array.from(
            document.querySelectorAll('input,select,button,textarea'),
          ).filter(
            (e) =>
              visible(e) &&
              !e.getAttribute('aria-label') &&
              !e.getAttribute('aria-labelledby') &&
              !e.innerText.trim() &&
              !e.title &&
              !Array.from(e.labels || []).some((l) => l.innerText.trim()),
          );
          return {
            hero,
            w: document.documentElement.scrollWidth,
            h: document.documentElement.scrollHeight,
            empty: unlabelled.length,
            examples: unlabelled.slice(0, 3).map((e) => e.id || e.type || e.tagName),
          };
        });
        out.push({ width, id, ...m });
        if (dir && (width === 390 || width === 1440 || id === 'inicio' || id === 'pausa'))
          await page.screenshot({
            path: path.join(dir, width + '-' + id + '.jpg'),
            type: 'jpeg',
            quality: 82,
            fullPage: full,
            animations: 'disabled',
            timeout: 5000,
          });
      }
      await page.goto('https://exemplo.test/');
      await page.waitForFunction(() =>
        document.querySelector('#sb-ip').textContent.includes('192.0.2.'),
      );
      await page.addStyleTag({
        content: '*{scroll-behavior:auto!important;transition:none!important;animation:none!important}',
      });
      await shot('inicio', null, true);
      if (!original) {
        const meter = page.locator('#k-pct-bar');
        assert.equal(await meter.evaluate(e=>e.style.strokeDashoffset), '82.6');
        const columns = page.locator('#chart-main .bar-col');
        const focusedTips = () => columns.evaluateAll(cols => cols.map((el,i) =>
          Number(getComputedStyle(el.querySelector('.bar-tip')).opacity) > 0 ? i : null
        ).filter(i => i !== null));
        await columns.first().hover();
        assert.deepEqual(await focusedTips(), [0]);
        await columns.first().focus();
        await page.keyboard.press('ArrowRight');
        assert.deepEqual(await focusedTips(), [1], 'O ponteiro parado ocultou a dica da coluna selecionada');
        assert.equal(await page.locator('#chart-main [tabindex="0"]').count(), 1);
        assert.equal(await page.evaluate(()=>document.activeElement===document.querySelectorAll('.bar-col')[1]), true);
        await page.keyboard.press('End');
        assert.equal(await page.evaluate(()=>document.activeElement===document.querySelector('.bar-col:last-child')), true);
        await page.evaluate(()=>loadDashboard());
        assert.equal(await page.evaluate(()=>document.activeElement===document.querySelector('.bar-col:last-child')), true);
        assert.deepEqual(await focusedTips(), [23]);
        await page.keyboard.press('Home');
        assert.equal(await page.evaluate(()=>document.activeElement===document.querySelector('.bar-col')), true);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.classList.contains('bar-col')), false);
        await page.mouse.move(0,0);
        await page.evaluate(()=>{document.activeElement.blur();window.scrollTo(0,0);});
      }

      await shot('escuro', () => toggleTheme());
      await shot('dias', () => setChartMode('days'));
      if(!original){
        const label = await page.locator('.bar-col').first().textContent();
        const epochDay = new Date(dashboard.dailyHistory[0].d * 86400000).toISOString().slice(5,10);
        assert.ok(label.includes(epochDay.split('-').reverse().join('/')));
      }
      extra.push(
        await page.evaluate(() => ({
          columns: document.querySelectorAll('.bar-col').length,
          daily: document.getElementById('chart-axis').innerText.slice(0, 90),
        })),
      );
      await page.evaluate(() => {
        setChartMode('24h');
        toggleTheme();
      });
      await shot('pausa', () => document.getElementById('prot-btn').click());
      extra.push(
        await page.evaluate(() => {
          const m = document.getElementById('prot-menu'),
            o = m.querySelector('.prot-opt:last-child') || m.lastElementChild,
            b = o.getBoundingClientRect(),
            p = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          return {
            menu: !!p && o.contains(p),
            right: Math.round(b.right),
            bottom: Math.round(b.bottom),
          };
        }),
      );
      await page.evaluate(() => document.getElementById('prot-btn').click());
      await page.evaluate(() =>
        document.querySelector('.bar-col:last-child')?.focus({ preventScroll: true }),
      );
      await shot('dica');
      extra.push(
        await page.evaluate(() => {
          const tip = document.querySelector('.bar-col:last-child .bar-tip'),
            r = tip.getBoundingClientRect();
          return {
            op: getComputedStyle(tip).opacity,
            left: Math.round(r.left),
            right: Math.round(r.right),
          };
        }),
      );
      await page.evaluate(() => document.activeElement.blur());
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));

      extra.push(
        await page.evaluate(() =>
          [...document.querySelectorAll('body *')]
            .filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1)
            .slice(0, 12)
            .map((e) => [e.tagName, e.className, e.id, Math.round(e.getBoundingClientRect().right)]),
        ),
      );

      await shot('sem-consultas', async () => {
        await Promise.resolve();
        const d = gState.dashData;
        const prev = api;
        api = async () => ({
          ...d,
          totalQueries: 0,
          avgLatencyMs: 0,
          cacheHitPct: 0,
          dohServed: 0,
          cacheUsed: 0,
          blockedQueries: 0,
          topClients: [],
          blockedPct: 0,
          topBlocked: [],
          topQueried: [],
          hourlyAllowed: [],
          hourlyBlocked: [],
        });
        await loadDashboard();
        api = prev;
      });
      if(!original) assert.equal(await page.locator('#k-pct-bar').evaluate(e=>e.style.opacity), '0');
      if (!original) {
        const afterLogin = await page.evaluate(async () => {
          showLogin();
          showApp();
          await loadDashboard();
          const first = $('chart-main').querySelector('.bar-col');
          first.focus({preventScroll:true});
          first.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight',bubbles:true}));
          const moved = document.activeElement === first.nextElementSibling;
          document.activeElement.blur();
          window.scrollTo(0,0);
          return moved;
        });
        assert.ok(afterLogin, 'O teclado deve funcionar também após novo login');
      }
      await shot('parental', () => switchTab('parental'), true);
      extra.push(
        await page.evaluate(
          () =>
            [...document.querySelectorAll('#tab-parental input[type=checkbox]')].filter(
              (e) =>
                !e.getAttribute('aria-label') &&
                !e.getAttribute('aria-labelledby') &&
                !e.title &&
                ![...e.labels].some((l) => l.innerText.trim()),
            ).length,
        ),
      );

      await shot('listas', () => switchTab('privacy'), true);
      await shot('catalogo', () => openAdguardCatalog());
      await shot(
        'registros',
        () => {
          closeCatalogModal();
          switchTab('querylog');
        },
        true,
      );
      await shot('aparelhos', () => switchTab('devices'), true);
      await shot('apelido', () => openDeviceModal('192.0.2.10', 'Celular', 0));
      await page.evaluate(() => {
        closeDeviceModal();
        switchTab('settings');
      });
      for (const sub of ['dns', 'localdns', 'net', 'data', 'sys', 'guide']) {
        await page.evaluate((s) => setCfgSub(s), sub);
        await shot(sub, null, true);
        if (sub === 'localdns') {
          await shot('registro-local', () => openLocalDnsModal(0));
          await page.evaluate(() => closeLocalDnsModal());
        }
      }
      await shot('confirmacao', () =>
        confirmAction('Reiniciar o ESP32?', 'Aguarde a reconexão.', () => {}),
      );
      await shot('login', () => {
        closeConfirmModal();
        showLogin();
      });
      await shot('conta', () => showSetup(1));
      await shot('wifi', () => showSetup(2), true);
      await shot('ip-fixo', () => document.querySelector('#sw-static').click(), true);
      await shot('conclusao', () => {
        document.getElementById('done-ip').textContent = '192.0.2.53';
        showSetup(3);
      });
      if (original) continue;
      const views = out.filter((i) => i.width === width);
      assert.equal(views.length, 25);
      assert.deepEqual(
        views.filter((i) => i.w > width).map((i) => i.id),
        [],
        'A página ultrapassou ' + width + ' px',
      );
      assert.equal(views.find((i) => i.id === 'inicio').hero, integrated ? 'Filtro ativo' : 'Sua casa está protegida');
      assert.equal(views.find((i) => i.id === 'sem-consultas').hero, integrated ? 'Aguardando consultas' : 'Sua casa está protegida');
      const [daily, menu, tip] = extra.slice(-5);
      assert.equal(daily.columns, 30);
      assert.equal(menu.menu, true, 'A última ação do menu de pausa precisa estar acessível');
      assert.ok(menu.right <= width && menu.bottom <= height, 'O menu de pausa precisa caber na tela');
      assert.ok(
        Number(tip.op) > 0 && tip.left >= 0 && tip.right <= width,
        'Dica no gráfico fora da tela ou invisível',
      );
      assert.deepEqual(errors, []);
      console.log(width + ' px · ' + views.length + ' estados · OK');
    }
    if (dir) fs.writeFileSync(path.join(dir, 'medidas.json'), JSON.stringify({ out, errors, extra }));
    console.log(out.length + ' verificações de layout e execução concluídas.');
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
