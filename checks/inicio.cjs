// Teste isolado, sem rede, placa, credenciais ou dados reais.
'use strict';
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, 'build', 'inicio');
fs.mkdirSync(dir, { recursive: true });
const files = {
  antes: path.join(__dirname, 'build', 'web_ui.h'),
  depois: path.join(__dirname, 'build', 'inicio.h'),
};
function readHtml(file) {
  const source = fs.readFileSync(file, 'utf8');
  return source.split('R"rawliteral(')[1].split(')rawliteral"')[0];
}
const html = { antes: readHtml(files.antes), depois: readHtml(files.depois) };
assert.equal(html.antes.split('</style>')[0], html.depois.split('</style>')[0]);
const status = {
  accountCreated: true, authenticated: true, wifiConfigured: true, hostname: 'exemplo', ip: '192.0.2.53',
};
const clients = Array.from({ length: 10 }, (_, i) => ({
  ip: '192.0.2.' + (i + 1), icon: i % 6, count: 50 - i, blocked: 12 - i, name: 'Cliente ' + (i + 1),
}));
const empty = {
  ...status, protectionActive: true, protectionMode: 'on', upstreamMode: 0, totalQueries: 0,
  blockedQueries: 0, blockedPct: 0, topClients: [], totalHashes: 45321, retentionDays: 30,
  ssid: 'Wi-Fi de exemplo', rssi: -56, freeHeap: 120000, totalHeap: 327680, fsUsed: 459230,
  fsTotal: 851968, cacheUsed: 0, cacheMax: 60, chipModel: 'ESP32-C3', uptimeSec: 84,
};
const active = {
  ...empty, topClients: clients, totalQueries: 455, blockedQueries: 75, blockedPct: 100 * 75 / 455,
  hourlyAllowed: [...Array(20).fill(0), 85, 120, 70, 105], hourlyBlocked: [...Array(20).fill(0), 10, 22, 27, 16],
  dailyHistory: [{ d: 20100, a: 380, b: 75 }], uptimeSec: 14000, dohServed: 380, avgLatencyMs: 12,
};
const staticApis = {
  '/api/status': status, '/api/sync/status': { running: false }, '/api/settings': { hostname: 'exemplo' },
  '/api/local-dns': { max: 64, records: [] },
};
const result = [];
async function check(browser, version, width, height) {
  const page = await browser.newPage({
    offline: true, locale: 'pt-BR', colorScheme: 'light', serviceWorkers: 'block', viewport: {width, height},
  });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let dashboard = empty;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let hanging;
  await page.route('**/*', async route => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== 'https://exemplo.test' || request.method() !== 'GET') {
      errors.push(request.method() + ' ' + origin + pathname);
      return route.abort();
    }
    if (pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html[version] });
    if (pathname === '/api/dashboard') {
      await gate;
      if (dashboard === 'offline') return route.abort('internetdisconnected');
      if (dashboard === 'http-error') return route.fulfill({status: 503, body: 'indisponível'});
      if (dashboard === 'timeout') { hanging = route; return; }
      return route.fulfill({ json: dashboard });
    }
    if (Object.hasOwn(staticApis, pathname)) return route.fulfill({json: staticApis[pathname]});
    if (pathname === '/logo-icon.svg') return route.fulfill({contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>'});
    errors.push('Rota inesperada ' + pathname);
    return route.abort();
  });
  const after = version === 'depois';
  const get = id => page.locator('#' + id).textContent();
  async function snapshot(name, capture = false) {
    const state = await page.evaluate(() => ({
      title: $('hero-title').textContent, subtitle: $('hero-sub').textContent,
      selector: $('prot-btn-lbl').textContent, classes: $('hero-card').className,
      guide: !!$('hero-guide')?.getClientRects().length, total: $('k-total').textContent,
      blocked: $('k-blocked').textContent, cards: document.querySelectorAll('.dev-card').length,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    result.push({ version, width, name, ...state });
    if (capture && (width === 390 || width === 1440)) {
      await page.screenshot({
        path: path.join(dir, name + '-' + width + '-' + version + '.png'), animations: 'disabled',
      });
    }
    if (after) {
      const old = result.find(r => r.version === 'antes' && r.width === width && r.name === name);
      assert.ok(old, 'Estado sem referência em ' + width + ' px');
      // Após um erro a versão anterior apagava o gráfico. A largura das dicas
      // dos dados preservados deve ser comparada com a do mesmo gráfico.
      const reference = ['erro-http','dados-invalidos'].includes(name)
        ? result.find(r => r.version === 'antes' && r.width === width && r.name === 'dez-ips') : old;
      assert.ok(state.scrollWidth <= reference.scrollWidth, name + ' ampliou a largura com os mesmos dados');
      const excess = await page.evaluate(() => [...document.querySelectorAll('#hero-card *,#tab-devices .page-head *')]
        .filter(el => el.getBoundingClientRect().right > innerWidth).map(el => el.id));
      assert.deepEqual(excess, []);
      assert.doesNotMatch(state.title + state.subtitle, /Sua casa|dispositivo[s]? ativo|anúncios e ameaças/i);
      if (state.guide) {
        const button = await page.locator('#hero-guide').boundingBox();
        assert.ok(button.x >= 0 && button.x + button.width <= width, 'Guia fora da tela');
      }
    }
    return state;
  }
  async function setState(data, name, capture) {
    dashboard = data;
    await page.evaluate(() => loadDashboard());
    const state = await snapshot(name, capture);
    assert.equal(state.total, String(data.totalQueries));
    assert.equal(state.blocked, String(data.blockedQueries));
    assert.equal(state.cards, data.topClients.length);
    return state;
  }
  async function failure(name, history, capture = false) {
    const current = await snapshot(name, capture);
    if (!after) return;
    assert.match(current.title, /Falha ao ler/);
    assert.match(current.subtitle, history ? /última leitura/ : /Sem dados/);
    assert.equal(current.total, history ? '455' : '-');
    assert.equal(current.blocked, history ? '75' : '-');
    assert.equal(current.selector, 'Indisponível');
    assert.equal(current.guide, false);
    assert.equal(current.cards, history ? clients.length : 0);
    assert.equal(await page.locator('#devices-grid button:enabled').count(), 0);
    if (history) {
      assert.match(await get('devices-warning'), /desatualizados/i);
      assert.match(await get('devices-grid'), /Cliente 10/);
      assert.match(await get('devices-grid'), /50 consultas/);
    }
    for (const id of ['mb-ip', 'sb-ip', 'gd-ip-badge', 'ldns-auto-ip']) assert.equal(await get(id), '-');
    assert.equal(await get('hero-pills'), '');
    assert.equal(await page.locator('#prot-btn').isVisible(), false);
    assert.equal(await page.locator('.gd-ip').first().textContent(), '-');
    assert.equal(await page.locator('.gd-url').first().textContent(), '-');
    assert.equal(await page.locator('#local-dns-ips option').count(), 0);
    assert.equal(await page.evaluate(() => gState.ip), '');
    await page.evaluate(() => copyDnsIp());
    assert.match(await get('toast'), /IP da placa indisponível/);
    await page.evaluate(() => $('toast').classList.remove('show'));
  }
  try {
    await page.goto('https://exemplo.test/', { waitUntil: 'domcontentloaded' });
    await page.locator('#hero-title').waitFor();
    await page.evaluate(() => clearInterval(gState.dashTimer));
    const pending = await snapshot('carregando');
    if (after) {
      assert.match(pending.title, /Verificando/);
      assert.doesNotMatch(pending.selector, /Ativa/);
      assert.equal(pending.guide, false);
    }
    dashboard = 'offline';
    const firstFailure = page.waitForEvent('requestfailed', {predicate:r => r.url().endsWith('/api/dashboard')});
    release();
    await firstFailure;
    if (after) await page.waitForFunction(() => $('hero-title').textContent.includes('Falha'));
    await failure('falha-inicial', false, true);
    dashboard = empty;
    await page.evaluate(() => loadDashboard());
    await page.waitForFunction(() => $('k-total').textContent === '0');
    const waiting = await snapshot('sem-consultas', true);
    if (after) {
      assert.match(waiting.title, /Aguardando consultas/);
      assert.match(waiting.subtitle, /Filtro ativo/);
      assert.equal(waiting.guide, true);
      await page.locator('#hero-guide').click();
      await page.locator('#cfg-guide').waitFor();
      assert.equal(await get('gd-ip-badge'), status.ip);
      assert.equal(await page.locator('#cfg-dns').isVisible(), false);
      assert.match(await get('cfg-guide'), /único DNS.*navegação pode parar/);
      assert.match(await get('cfg-guide'), /IPv6.*nem aparecem no painel/);
      const returned = page.waitForResponse(r => r.url().endsWith('/api/dashboard'));
      await page.evaluate(() => switchTab('dashboard'));
      await returned;
    }
    const history = await setState({...active, topClients: [], uptimeSec: 12}, 'apos-reinicio', width === 1440);
    if (after) {
      assert.equal(history.guide, true);
      assert.match(history.title, /Aguardando consultas/);
      assert.match(history.subtitle, /reinicialização/);
    }
    for (const [mode, sec, label] of [['off', 0, /desativado/i], ['pause5', 61, /2 min/], ['pause30', 1800, /30 min/]]) {
      const pause = await setState({
        ...empty, protectionActive: false, protectionMode: mode, pauseRemainingSec: sec,
      }, mode);
      assert.match(pause.title, label);
      assert.ok(pause.classes.includes(mode === 'off' ? 'off' : 'paused'));
      assert.equal(pause.guide, false);
    }
    for (const blocked of [0, 1]) {
      const single = await setState({
        ...empty, totalQueries: 1, blockedQueries: blocked, blockedPct: blocked * 100,
        topClients: [{ ...clients[0], count: 1, blocked }],
      }, 'uma-consulta-' + blocked);
      assert.equal(single.classes, 'hero-card');
      assert.equal(single.guide, false);
      if (after) {
        assert.equal(single.title, 'Filtro ativo');
        assert.match(await get('devices-grid'), /1 consulta\s/);
        if (blocked) assert.match(await get('devices-grid'), /1 bloqueada /);
        assert.match(single.subtitle, blocked ? /1 consulta bloqueada / : /0 consultas bloqueadas /);
      }
    }
    const busy = await setState(active, 'dez-ips', true);
    if (after) {
      assert.match(busy.subtitle, /75 consultas bloqueadas/);
      assert.match(await page.locator('#tab-dashboard .kpi-label').nth(1).textContent(), /Consultas bloqueadas/);
    }
    assert.equal(await page.locator('#chart-main .bar-col').count(), 24);
    for (const [name, response] of [
      ['sem-conexao', 'offline'], ['erro-http', 'http-error'], ['dados-invalidos', {...empty, protectionActive: null}],
    ]) {
      dashboard = response;
      await page.evaluate(() => loadDashboard());
      await failure(name, true, name === 'sem-conexao');
      const newIp = '192.0.2.99';
      await setState({...active, ip: newIp}, 'recuperado-' + name);
      assert.equal(await get('sb-ip'), newIp);
      assert.equal(await get('mb-ip'), newIp);
      assert.equal(await get('gd-ip-badge'), newIp);
      assert.equal(await page.locator('#prot-btn').isVisible(), true);
      if (after) assert.equal(await get('hero-title'), 'Filtro ativo');
    }
    if (width === 390) {
      if (after) {
        dashboard = 'timeout';
        await page.evaluate(() => loadDashboard());
        assert.ok(hanging);
        await failure('timeout', true);
        await hanging.abort().catch(() => {});
        await setState(active, 'recuperado-timeout');
      } else {
        dashboard = 'timeout';
        const pending = page.waitForRequest(r => r.url().endsWith('/api/dashboard'));
        await page.evaluate(() => { void loadDashboard(); });
        await pending;
        await snapshot('timeout');
        await hanging.abort().catch(() => {});
        await setState(active, 'recuperado-timeout');
      }
    }
    await page.evaluate(() => setChartMode('days'));
    assert.equal(await page.locator('#chart-main .bar-col').count(), 1);
    await page.evaluate(() => switchTab('devices'));
    await page.locator('#devices-grid .dev-card').first().waitFor();
    await snapshot('aparelhos', true);
    if (after) {
      const text = await page.locator('#tab-devices .page-sub').textContent();
      assert.match(text, /estimado de até 10 IPs/);
      assert.match(text, /inicialização/);
      assert.match(text, /limpeza/);
      assert.doesNotMatch(text, /aparelhos protegidos/i);
    }
    await page.locator('#devices-grid button').first().click();
    await page.locator('#modal-device').waitFor();
    await page.locator('#md-name').fill('Rascunho local');
    dashboard = 'offline';
    await page.evaluate(() => loadDashboard());
    if (after) {
      assert.equal(await page.locator('#modal-device').isVisible(), false);
      assert.equal(await page.locator('#md-name').inputValue(), '');
      assert.equal(await page.evaluate(() => gState.modalDevIp), '');
      assert.equal(await page.locator('#devices-warning').isVisible(), true);
      await page.evaluate(() => { openDeviceModal('192.0.2.1', 'Teste', 1); return saveDeviceModal(); });
      assert.equal(await page.locator('#modal-device').isVisible(), false);
    } else await page.evaluate(() => closeDeviceModal());
    await failure('ranking-desatualizado', true, true);
    await setState(active, 'ranking-recuperado');
    if (after) {
      assert.equal(await page.locator('#devices-warning').isVisible(), false);
      assert.equal(await page.locator('#devices-grid button:enabled').count(), clients.length);
      await page.locator('#devices-grid button').first().click();
      assert.equal(await page.locator('#md-name').inputValue(), clients[0].name);
      await page.evaluate(() => closeDeviceModal());
    }
    await setState(empty, 'ranking-vazio');
    assert.match(await get('devices-grid'), /192\.0\.2\.53/);
    assert.deepEqual(errors, []);
  } finally {
    release();
    await page.close();
  }
}
async function checkRecovery(browser) {
  const page = await browser.newPage({offline:true, locale:'pt-BR', serviceWorkers:'block'});
  page.setDefaultTimeout(3000);
  const start = new Date('2026-01-01T10:00:00Z');
  await page.clock.install({time:start});
  await page.clock.pauseAt(new Date(+start + 1000));
  const errors = [], times = [];
  page.on('pageerror', e => errors.push(e.message));
  let response = {...active, syncRunning:true}, polls = 0;
  await page.route('**/*', async route => {
    const req = route.request();
    const {origin, pathname} = new URL(req.url());
    if (origin !== 'https://exemplo.test' || req.method() !== 'GET') {
      errors.push(req.method() + ' ' + origin + pathname);
      return route.abort();
    }
    if (pathname === '/') return route.fulfill({contentType:'text/html; charset=utf-8', body:html.depois});
    if (pathname === '/api/sync/status') {
      polls++;
      return polls === 2 ? route.abort() : route.fulfill({json:{running:polls === 1}});
    }
    if (pathname === '/api/dashboard') {
      times.push(await page.evaluate(() => performance.now()));
      if (response === 'offline') return route.abort('internetdisconnected');
      if (response === 'logout') return route.fulfill({status:401, json:{ok:false}});
      return route.fulfill({json:response});
    }
    if (Object.hasOwn(staticApis, pathname)) return route.fulfill({json:staticApis[pathname]});
    if (pathname === '/logo-icon.svg') return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg"/>'});
    errors.push(pathname);
    return route.abort();
  });
  const waitForRead = () => page.waitForFunction(() => !gState.dashRequest);
  const ip = () => page.locator('#gd-ip-badge').textContent();
  const syncing = () => page.evaluate(() => gState.wasSyncing);
  const gaugesHidden = () => page.locator('#k-pct-bar.hidden,#ring-ram.hidden,#ring-flash.hidden').count();
  try {
    await page.goto('https://exemplo.test/', {waitUntil:'networkidle'});
    assert.equal(await syncing(), true);
    assert.equal(times.length, 1);
    const fail = page.waitForEvent('requestfailed', {predicate:r=>r.url().endsWith('/api/sync/status')});
    await page.clock.runFor(3000);
    await fail;
    assert.equal(await syncing(), true);
    response = 'offline';
    await page.clock.runFor(3000);
    assert.equal(times.length, 1, 'sem leitura extra no primeiro ciclo da sincronização');
    await page.clock.runFor(6000);
    await waitForRead();
    assert.equal(times.length, 2, 'não pode travar aguardando a lista');
    assert.equal(await ip(), '-');
    response = {...active, ip:'192.0.2.88', syncRunning:false};
    await page.clock.runFor(12000);
    await waitForRead();
    assert.equal(await ip(), response.ip);
    assert.equal(await syncing(), false);
    await page.clock.runFor(6000);
    await waitForRead();
    assert.deepEqual(times.slice(1).map((t,i)=>t-times[i]), [12000,12000,6000]);
    response = 'offline';
    await page.evaluate(() => loadDashboard());
    const beforeGuide = times.length;
    await page.evaluate(() => switchTab('settings'));
    await page.clock.runFor(18000);
    assert.equal(times.length, beforeGuide, 'não consultar o painel em Ajustes fora do guia');
    response = {...active, ip:'192.0.2.89'};
    await page.evaluate(() => setCfgSub('guide'));
    await waitForRead();
    assert.equal(await ip(), response.ip, 'o guia deve buscar o IP imediatamente');
    assert.equal(times.length, beforeGuide+1);
    await page.clock.runFor(60000);
    assert.equal(times.length, beforeGuide+1, 'guia com IP confirmado não requer consultas periódicas');
    response = 'offline';
    await page.evaluate(() => loadDashboard());
    assert.equal(await ip(), '-');
    await page.clock.runFor(6000);
    await waitForRead();
    assert.equal(await ip(), '-');
    response = {...active, ip:'192.0.2.90'};
    await page.clock.runFor(6000);
    await waitForRead();
    assert.equal(await ip(), response.ip, 'guia já aberto deve recuperar o IP');
    const afterGuide = times.length;
    await page.clock.runFor(60000);
    assert.equal(times.length, afterGuide);
    // A aba volta com o guia selecionado. A recuperação precisa funcionar também por esse caminho.
    response = 'offline';
    await page.evaluate(() => switchTab('dashboard'));
    await waitForRead();
    response = {...active, ip:'192.0.2.91'};
    await page.evaluate(() => switchTab('settings'));
    await waitForRead();
    assert.equal(await ip(), response.ip);
    await page.evaluate(() => {
      window.chartNode = $('chart-main');
      window.shieldNode = $('hero-card').querySelector('svg');
      openDeviceModal('192.0.2.1','Cliente 1',0);
    });
    response = 'logout';
    await page.evaluate(() => loadDashboard());
    assert.equal(await page.locator('#view-login').isVisible(), true);
    assert.equal(await ip(), '-');
    assert.equal(await page.evaluate(() => gState.dashData), null);
    assert.equal(await page.locator('#devices-grid .dev-card').count(), 0);
    assert.equal(await page.locator('#modal-device').isVisible(), false);
    assert.equal(await page.locator('#chart-main').textContent(), '');
    assert.equal(await page.locator('#k-total').textContent(), '-');
    assert.equal(await gaugesHidden(), 3);
    assert.ok(await page.evaluate(() => window.chartNode === $('chart-main') &&
      window.shieldNode && window.shieldNode === $('hero-card').querySelector('svg')));
    response = 'offline';
    await page.evaluate(() => boot());
    await waitForRead();
    assert.match(await page.locator('#hero-sub').textContent(), /Sem dados/);
    assert.equal(await page.locator('#devices-grid .dev-card').count(), 0);
    assert.equal(await gaugesHidden(), 3);
    response = {ip:'192.0.2.92', protectionActive:true, totalQueries:12, blockedQueries:3};
    await page.clock.runFor(6000);
    await waitForRead();
    assert.equal(await ip(), response.ip);
    assert.equal(await page.locator('#hero-title').textContent(), 'Filtro ativo');
    assert.equal(await gaugesHidden(), 0);
    assert.match(await page.locator('#devices-grid').textContent(), /Ranking indisponível/);
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(dir,'recuperacao.json'), JSON.stringify({times,polls,errors},null,2) + '\n');
    console.log('OK sincronização interrompida, guia sem IP, troca de sessão e resposta mínima');
  } finally { await page.close(); }
}
(async () => {
  const browser = await chromium.launch();
  try {
    await checkRecovery(browser);
    for (const [width, height] of [[390, 844], [1440, 900], [320, 700], [768, 900], [1081, 900]]) {
      for (const version of ['antes', 'depois']) await check(browser, version, width, height);
      console.log('OK', width, 'px, antes e depois');
    }
    fs.writeFileSync(path.join(dir, 'estados.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(result.length, 'estados registrados em', dir);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
