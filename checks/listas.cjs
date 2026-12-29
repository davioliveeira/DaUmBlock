// Testes locais. As duas versões do HTML são carregadas sem rede e todas as respostas são fictícias.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const out = path.join(__dirname, 'build', 'listas');
const base = path.join(__dirname, 'build', 'web_ui.h');
const app = path.join(__dirname, 'build', 'listas.h');
const origin = 'https://painel.test';
const initial = {ip:'192.0.2.53',hostname:'exemplo',accountCreated:true,authenticated:true,wifiConfigured:true};
const done = {running:false, done:true, hadError:false, flashLimit:false, phase:4, currentListIdx:2,
  totalEnabledLists:2, linesParsed:15670, hashesCollected:15102, uniqueHashes:12345, compactBucket:32,
  message:'Concluido! 12345 dominios convertidos em hash 64-bit'};
const partial = {...done, hadError:true};
const row = (name, count, httpCode, enabled=true) => ({name,count,httpCode,enabled,url:'https://example.org/'+name.toLowerCase()+'.txt'});
const saved = {revision:0,totalHashes:12345, estRawBytes:434500, fsTotal:851968, fsFree:415744, autoUpdateMode:1,
  lists:[row('Publicidade',12345,200),row('Rastreadores',7987,503),row('Teste',0,0,false)]};
const result = [];
function check(label) { result.push(label); console.log('ok',label); }
async function run(){
  fs.mkdirSync(out,{recursive:true});
  const browser = await chromium.launch();
  const errors = [], writes = [], unexpected = [];
  let sync=partial, lists=saved, fault='', writeError='', statusCalls=0, blocked, compareRows=false;
  try {
    for(const [variant,file] of [['antes',base],['depois',app]]){
      const html = fs.readFileSync(file,'utf8').split('R"rawliteral(')[1].split(')rawliteral"')[0];
      const context = await browser.newContext({offline:true,locale:'pt-BR',serviceWorkers:'block',colorScheme:'light',viewport:{width:1420,height:852}});
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      page.on('pageerror',e=>errors.push(e.message));
      await page.clock.install();
      await context.route('**/*',async r=>{
        const u=new URL(r.request().url()), p=u.pathname;
        if(u.origin!==origin){unexpected.push(u.origin); return r.abort();}
        if(p==='/') return r.fulfill({contentType:'text/html; charset=utf-8',body:html});
        if(p==='/logo-icon.svg') return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg"/>'});
        if(p==='/api/status'||p==='/api/dashboard') return r.fulfill({json:{...initial,protectionActive:true}});
        if(p==='/api/rules') return r.fulfill({json:{}});
        if(p==='/api/sync/status'){
          statusCalls++;
          if(fault==='hang'){ blocked(r); return; }
          if(fault==='offline'||fault==='outage') return r.abort('internetdisconnected');
          if(fault==='auth') return r.fulfill({status:401,json:{ok:false}});
          if(fault==='invalid') return r.fulfill({status:503,body:'<strong>erro</strong>'});
          return r.fulfill({json:sync});
        }
        if(p==='/api/lists'){
          if(fault==='holdLists'){ blocked(r); return; }
          return fault==='lists'||fault==='outage' ? r.abort() : r.fulfill({json:lists});
        }
        if(p.startsWith('/api/lists/') && r.request().method()==='POST'){
          writes.push([p,r.request().postData()]);
          if(writeError==='hang'){blocked(r);return;}
          if(writeError==='offline') return r.abort('internetdisconnected');
          if(writeError) return r.fulfill({status:400,json:{ok:false,error:writeError}});
          if(compareRows){
            const params=new URLSearchParams(r.request().postData()), idx=Number(params.get('idx'));
            if(params.get('revision')!==String(lists.revision)||params.get('expectedUrl')!==lists.lists[idx]?.url)
              return r.fulfill({status:409,json:{ok:false,error:'As listas mudaram. Confira a seleção novamente.'}});
            if(p==='/api/lists/delete') lists={...lists,revision:lists.revision+1,lists:lists.lists.filter((_,i)=>i!==idx)};
            else lists.lists[idx].enabled=params.get('enabled')==='1';
          }
          return r.fulfill({json:{ok:true}});
        }
        unexpected.push(p);
        return r.abort();
      });
      const capture = async name=>page.screenshot({path:path.join(out,name+'.png'), animations:'disabled'});
      const poll=()=>page.evaluate(()=>pollSyncStatus(true));
      const message=()=>page.locator('#sync-status').textContent();
      const status=()=>page.locator('#lists-body tr td:nth-child(5)').allTextContents();
      const waitText=async text=>page.locator('#sync-status').filter({hasText:text}).waitFor();
      await page.goto(origin);
      await page.locator('#sb-nav [data-tab="privacy"]').click();
      await page.locator('#lists-body tr').nth(2).waitFor();
      await capture(variant);
      if(variant==='antes'){
        assert.deepEqual(await status(),['OK','OK','Inativa']);
        assert.match(await page.locator('#tab-privacy').innerText(),/200 mil/);
        check('A base reproduz o selo OK após HTTP 503 com contagem antiga');
        await context.close();
        continue;
      }
      assert.deepEqual(await status(),['HTTP 200','Erro HTTP 503','Inativa']);
      assert.match(await message(),/parcial/);
      assert.doesNotMatch(await page.locator('#tab-privacy').innerText(),/200 mil/);
      assert.match(await page.locator('#lists-body tr').nth(1).innerText(),/7\.987/);
      check('Uma falha HTTP prevalece sobre a contagem anterior e a mensagem otimista da placa');
      lists={...saved,lists:[row('Publicidade',12345,0),row('Teste',0,200),row('Rastreamento',50,-101),row('Inativa',0,503,false)]};
      sync={...done,done:false,phase:0,uniqueHashes:0,totalEnabledLists:0};
      await poll();
      assert.deepEqual(await status(),['Sem registro','Sem domínios','Falha -101','Inativa']);
      assert.match(await message(),/inicialização/);
      check('Sem status após reinício, HTTP 200 sem domínios, erro local e lista desativada');
      lists=saved;
      sync={...partial,uniqueHashes:0,hashesCollected:0};
      await poll();
      assert.match(await message(),/Falha/);
      sync={...partial,phase:2};
      await poll();
      assert.match(await message(),/Falha/);
      check('Falha total de download e erro de gravação não viram conclusão');
      sync={...done,flashLimit:true};
      await poll();
      assert.match(await message(),/parcial.*flash/);
      await capture('limite');
      sync={...partial,flashLimit:true};
      await poll();
      assert.match(await message(),/flash.*erros/);
      check('Limite de flash isolado e combinado com erros');
      sync={...done,uniqueHashes:0};
      await poll();
      assert.match(await message(),/Nenhum hash/);
      sync={...done,totalEnabledLists:0,uniqueHashes:0};
      await poll();
      assert.match(await message(),/Nenhuma lista/);
      check('Nenhum hash gerado e nenhuma lista pendente');
      for(const [phase,expected] of [[1,/Baixando listas \(1 de 2\)/],[2,/duplicatas/],[3,/filtro/]]){
        sync={...done,running:true,done:false,phase,currentListIdx:1};
        await poll();
        assert.match(await message(),expected);
        assert.match(await message(),/pausada/);
        if(phase===1) await capture('baixando');
      }
      check('Download, compactação e preparação do filtro avisam da pausa');
      fault='offline';
      await page.clock.fastForward(3100);
      await waitText(/reconectar/);
      await capture('conexao');
      assert.equal(await page.evaluate(()=>gState.wasSyncing),false);
      fault='';
      sync=done;
      lists={...saved,totalHashes:15102,lists:[saved.lists[0],row('Rastreadores',3007,200)]};
      await page.clock.fastForward(6100);
      await waitText(/concluído/);
      assert.equal(await page.locator('#hl-total').textContent(),'15.102');
      assert.deepEqual(await status(),['HTTP 200','HTTP 200']);
      await capture('concluido');
      check('Queda no acompanhamento libera a atualização do painel e a reconexão restaura dados automaticamente');
      for(const fail of ['invalid','lists']){
        fault=fail;
        await poll();
        assert.match(await message(),/reconectar/);
        fault='';
        await page.clock.fastForward(6100);
        await waitText(/concluído/);
      }
      check('Recuperação de status inválido e de falha na leitura das listas');
      fault='hang';
      let pending = new Promise(resolve=>{blocked=resolve;});
      const first=poll();
      const old=await pending;
      fault='';
      await poll();
      await old.fulfill({json:partial});
      await first;
      assert.match(await message(),/concluído/);
      check('Uma resposta antiga não substitui o resultado mais recente');
      fault='hang';
      pending=new Promise(resolve=>{blocked=resolve;});
      const second=poll();
      const slow=await pending;
      lists={...lists,lists:[lists.lists[0]]};
      await page.clock.fastForward(10100);
      await waitText(/reconectar/);
      await slow.fulfill({json:partial});
      await second;
      {
        assert.equal(await page.locator('#lists-body button:enabled').count(),1);
        assert.match(await message(),/Listas lidas/);
        check('O limite de tempo da consulta de progresso não impede a releitura da tabela');
      }
      fault='';
      await page.clock.fastForward(6100);
      await waitText(/concluído/);
      check('Uma resposta pendurada expira e o acompanhamento volta sozinho');
      sync={...done,running:true,done:false,phase:2};
      await page.clock.fastForward(15100);
      await waitText(/duplicatas/);
      lists=saved;
      sync=partial;
      await page.clock.fastForward(3100);
      await waitText(/parcial/);
      assert.match((await status())[1],/503/);
      check('A aba aberta reconhece uma atualização automática e busca a tabela na conclusão');
      writeError='Índice inválido';
      await page.evaluate(url=>toggleList(0,false,url,0),saved.lists[0].url);
      assert.equal(await page.locator('#toast').textContent(),writeError);
      await page.evaluate(url=>deleteList(0,url,0),saved.lists[0].url);
      assert.equal(await page.locator('#toast').textContent(),writeError);
      await page.evaluate(()=>saveSyncSchedule());
      assert.equal(await page.locator('#toast').textContent(),writeError);
      writeError='offline';
      await page.fill('#nl-name','Teste local');
      await page.fill('#nl-url','https://example.org/teste.txt');
      await page.evaluate(()=>addBlocklist());
      assert.match(await page.locator('#toast').textContent(),/confirmar/);
      assert.equal(await page.locator('#nl-name').inputValue(),'Teste local');
      writeError='';
      await page.evaluate(()=>addBlocklist());
      assert.equal(await page.locator('#nl-name').inputValue(),'');
      const target0='&revision=0&expectedUrl='+encodeURIComponent(saved.lists[0].url);
      assert.deepEqual(writes.slice(0,3),[['/api/lists/toggle','idx=0&enabled=0'+target0],['/api/lists/delete','idx=0'+target0],['/api/lists/schedule','mode=1']]);
      assert.deepEqual(writes.at(-1),['/api/lists/add','name=Teste%20local&url=https%3A%2F%2Fexample.org%2Fteste.txt']);
      check('Somente gravações aceitas recebem confirmação e o formulário sobrevive a uma falha de rede');
      await page.evaluate(()=>{
        gState.catalogCache=[{name:'Local',description:'Ficha',downloadUrl:'https://example.org/local.txt',cat:'general'}];
        return openAdguardCatalog();
      });
      writeError='offline';
      const add=page.locator('#cat-list button').first();
      await add.click();
      await page.waitForFunction(()=>!document.querySelector('#cat-list button').disabled);
      writeError='';
      await add.click();
      await page.locator('#cat-list button').filter({hasText:'Já adicionada'}).waitFor();
      await page.evaluate(()=>closeCatalogModal());
      assert.deepEqual(writes.at(-1),['/api/lists/add','name=Local&url=https%3A%2F%2Fexample.org%2Flocal.txt']);
      check('O catálogo libera nova tentativa após erro e reconhece a inclusão confirmada');
      const readyRows = ()=>page.locator('#lists-body button:enabled').count();
      const names = ()=>page.locator('#lists-body td:nth-child(2)').allTextContents();
      await poll();
      for(const oldState of [done,{...done,flashLimit:true},{...done,phase:2,uniqueHashes:0}]){
        sync={...oldState,hadError:true,message:'Sem conexao Wi-Fi para baixar listas'};
        await poll();
        {
          assert.match(await message(),/Wi-Fi/);
          assert.doesNotMatch(await message(),/parcial|flash|concluído/);
        }
        if(oldState.flashLimit) await capture('sem-wifi');
      }
      check('Sem Wi-Fi prevalece sobre sucesso, limite ou falha de gravação anteriores');
      sync={...done,flashLimit:true,uniqueHashes:0};
      await poll();
      assert.match(await message(),/flash/);
      assert.doesNotMatch(await message(),/parcial/);
      check('Limite de flash sem hashes não é atualização parcial');
      sync=done;
      lists=saved;
      await poll();
      const delayedTable=new Promise(resolve=>{blocked=resolve;});
      fault='holdLists';
      sync={...done,linesParsed:34567};
      const reading=page.evaluate(()=>pollSyncStatus());
      const oldTable=await delayedTable;
      fault='';
      lists={...saved,autoUpdateMode:2};
      await page.selectOption('#sync-schedule','2');
      await page.waitForFunction(()=>document.querySelector('#toast').textContent==='Agendamento salvo');
      await oldTable.fulfill({json:saved});
      await reading;
      assert.equal(await page.locator('#sync-schedule').inputValue(),'2');
      assert.deepEqual(writes.at(-1),['/api/lists/schedule','mode=2']);
      check('Resposta antiga de listas não desfaz o agendamento semanal');
      for(const failed of [false,true]){
        lists=saved;
        await poll();
        const n=writes.length;
        const post=new Promise(resolve=>{blocked=resolve;});
        writeError='hang';
        await page.locator('#lists-body button').first().click();
        await page.locator('#mc-ok').click();
        const request=await post;
        writeError='';
        {
          assert.equal(await readyRows(),0);
          await page.evaluate(()=>{
            document.querySelectorAll('#lists-body input')[1].click();
            document.querySelector('#mc-ok').click();
          });
          await page.evaluate(()=>pollSyncStatus(true));
          assert.equal(await readyRows(),0);
          assert.equal(writes.length,n+1);
        }
        lists={...saved,lists:saved.lists.slice(1)};
        fault='outage';
        if(failed) await request.abort('internetdisconnected');
        else await request.fulfill({json:{ok:true}});
        await waitText(/reconectar/);
        assert.equal(await readyRows(),0);
        if(!failed) await capture('exclusao-indisponivel');
        {
          await page.evaluate(()=>Promise.all([deleteList(1),toggleList(1,false)]));
          assert.equal(writes.length,n+1);
        }
        fault='offline';
        await poll();
        assert.deepEqual(await names(),['Rastreadores','Teste']);
        assert.equal(await readyRows(),2);
        fault='';
        await page.clock.fastForward(6100);
        await waitText(/concluído/);
        assert.deepEqual(await names(),['Rastreadores','Teste']);
        assert.equal(await readyRows(),2);
        assert.equal(writes.length,n+1);
        assert.deepEqual(writes.at(-1),['/api/lists/delete','idx=0'+target0]);
        check(('Bloqueia cliques repetidos e recupera a tabela mesmo sem status')+(failed?' após exclusão sem resposta':' após exclusão confirmada'));
      }
      {
        lists=saved;
        await poll();
        await page.locator('#lists-body button').nth(1).click();
        lists={...saved,lists:saved.lists.slice(1)};
        await poll();
        const n=writes.length;
        await page.locator('#mc-ok').click();
        await poll();
        assert.equal(writes.length,n);
        check('Confirmação de exclusão antiga não altera o item que herdou seu índice');
        writeError='hang';
        const post=new Promise(resolve=>{blocked=resolve;});
        const saving=page.evaluate(url=>toggleList(0,false,url,0),lists.lists[0].url);
        const slowPost=await post;
        writeError='';
        fault='lists';
        await page.clock.fastForward(10100);
        await waitText(/reconectar/);
        await slowPost.fulfill({json:{ok:true}});
        await saving;
        assert.equal(await readyRows(),0);
        assert.match(await page.locator('#toast').textContent(),/confirmar/);
        fault='';
        await page.clock.fastForward(6100);
        await waitText(/concluído/);
        assert.equal(await readyRows(),2);
        assert.equal(writes.length,n+1);
        check('POST pendente expira e não é repetido. Somente a releitura libera os controles');
      }
      compareRows=true;
      const other=await context.newPage();
      other.setDefaultTimeout(4500);
      other.on('pageerror',e=>errors.push(e.message));
      await other.goto(origin);
      await other.locator('#sb-nav [data-tab="privacy"]').click();
      const targetB='https://example.org/b?x=1&d=a+b%20c';
      for(const duplicate of [false,true]) for(const action of ['delete','toggle']){
        const third=row('C',30,200);
        if(duplicate) third.url=targetB;
        lists={...saved,revision:41,lists:[row('A',10,200),{...row('B',20,200),url:targetB},third]};
        await Promise.all([poll(),other.evaluate(()=>pollSyncStatus(true))]);
        if(action==='delete') await page.locator('#lists-body button').nth(1).click();
        const n=writes.length;
        await other.locator('#lists-body button').first().click();
        await other.locator('#mc-ok').click();
        await other.waitForFunction(()=>document.querySelectorAll('#lists-body button:enabled').length===2);
        if(action==='delete') await page.locator('#mc-ok').click();
        else await page.locator('#lists-body tr').nth(1).locator('label.switch').click();
        await page.waitForFunction(()=>document.querySelectorAll('#lists-body button:enabled').length===2);
        assert.match(await page.locator('#toast').textContent(),/As listas mudaram/);
        assert.deepEqual(await names(),['B','C']);
        assert.equal(lists.lists[1].enabled,true);
        assert.equal(writes.length,n+2);
        assert.equal(writes.at(-1)[0],'/api/lists/'+action);
        const params=new URLSearchParams(writes.at(-1)[1]);
        assert.equal(params.get('expectedUrl'),targetB);
        assert.equal(params.get('idx'),'1');
        assert.equal(params.get('revision'),'41');
        assert.equal(lists.revision,42);
        check('Duas abas, índice deslocado e URL '+(duplicate?'duplicada':'distinta')+'. HTTP 409 preserva C e recarrega a tabela em '+action);
      }
      await other.close();
      compareRows=false;
      lists=saved;
      sync=partial;
      await page.clock.fastForward(3500);
      await poll();
      for(const width of [390,320]){
        await page.setViewportSize({width,height:844});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        if(width===390) await capture('celular');
      }
      check('Sem transbordamento da página em 320 e 390 px');
      fault='auth';
      await poll();
      await page.locator('#view-login').waitFor();
      const n=statusCalls;
      await page.clock.fastForward(20000);
      assert.equal(statusCalls,n);
      check('HTTP 401 volta ao login e encerra o acompanhamento');
      await context.close();
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(unexpected,[]);
    fs.writeFileSync(path.join(out,'relatorio.json'),JSON.stringify({chromium:browser.version(),offline:true,cenarios:result,erros:errors,requisicoesInesperadas:unexpected},null,2)+'\n');
  } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
