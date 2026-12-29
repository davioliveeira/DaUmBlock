// Run only the original request helper and two form handlers with mocked fetch and DOM.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const ui = fs.readFileSync(path.join(__dirname, 'build', 'web_ui.h'), 'utf8')
const firmware = fs.readFileSync(path.join(__dirname, 'build', 'ip.h'), 'utf8')
const parser = firmware.slice(firmware.indexOf('struct NetworkIpSettings'), firmware.indexOf('inline void handleSetupWifi'))
const errors = [...parser.matchAll(/return "([^"]+)";/g)].map(match => match[1])
assert.equal(errors.length,5)
const handlers = ['api','submitSetupWifi','saveNetworkSettings'].map(name => {
  const start = ui.indexOf('async function '+name+'(')
  assert.notEqual(start,-1)
  return ui.slice(start,ui.indexOf('\n}', start)+2)
}).join('\n')
async function run(error) {
  const values = {
    'sw-ssid':'test', 'set-ssid':'test',
    'sw-ip':'10.42.1.53', 'sw-gw':'10.42.0.1', 'sw-sn':'255.255.255.0',
    'set-ip':'10.42.1.53', 'set-gw':'10.42.0.1', 'set-sn':'255.255.255.0'
  }
  const elements = Object.create(null)
  function $(id) {
    const classes = new Set()
    return elements[id] ??= {
      value: values[id] || '', checked: id.endsWith('-static'),
      classList: { add:s=>classes.add(s),remove:s=>classes.delete(s), contains:s=>classes.has(s) }
    }
  }
  const urls = [], toasts = []
  const ctx = vm.createContext({
    $, URLSearchParams, toast:message=>toasts.push(message),
    fetch: async (url,opts) => {
      urls.push(url)
      assert.equal(opts.method,'POST')
      assert.equal(opts.headers['X-Requested-With'],'DaUmBlock')
      assert.equal(new URLSearchParams(opts.body).get('useStatic'),'1')
      return { status:400, text:async()=>JSON.stringify({ok:false,error}) }
    }
  })
  vm.runInContext(handlers,ctx)
  await ctx.submitSetupWifi()
  assert.equal($('sw-err').textContent,error)
  assert.equal($('sw-err').classList.contains('hidden'),false)
  assert.equal($('btn-connect-wifi').disabled,false)
  assert.equal($('done-ip').textContent,undefined)
  await ctx.saveNetworkSettings()
  assert.deepEqual(toasts,[error])
  assert.deepEqual(urls,['/api/setup/wifi','/api/settings/network'])
}
Promise.all(errors.map(run)).then(()=>console.log(errors.length*2,'UI checks passed (original JS, simulated HTTP 400, no network)'))
