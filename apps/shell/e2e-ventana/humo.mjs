// Prueba de humo en la ventana REAL de Daimon (WebKitGTK), lo que Chromium no ve.
// Pide `tauri-driver` y `webkitgtk-webdriver`, un Vite en la devUrl del binario y un Daimon aislado.
//   DAIMON_DESKTOP_BIN=<binario debug> node e2e-ventana/humo.mjs
// Empieza sin sesión: si el perfil de prueba guardó una, hay que borrarlo antes.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const BIN = process.env.DAIMON_DESKTOP_BIN;
if (!BIN) throw new Error('Falta DAIMON_DESKTOP_BIN');
const DRIVER = process.env.TAURI_DRIVER ?? 'tauri-driver';
const BASE = 'http://127.0.0.1:4444';

const call = async (method, path, body) => {
  const res = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (json.value?.error) throw new Error(`${path}: ${json.value.error} ${json.value.message ?? ''}`);
  return json.value;
};

const driver = spawn(DRIVER, [], { stdio: 'ignore' });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let session;
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'MAL '} ${name}${detail ? ` — ${detail}` : ''}`);
};

try {
  for (let i = 0; i < 30; i++) {
    try {
      await call('GET', '/status');
      break;
    } catch {
      await sleep(500);
    }
  }
  session = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: BIN }, browserName: 'wry' } } })).sessionId;
  const run = (script, ...args) => call('POST', `/session/${session}/execute/sync`, { script, args });
  const runAsync = (script, ...args) => call('POST', `/session/${session}/execute/async`, { script, args });
  // `contains` y no igual: el botón del recorrido anima el texto y tiene los dos adentro.
  const clickText = async (text) => {
    const found = await call('POST', `/session/${session}/elements`, { using: 'xpath', value: `//button[contains(normalize-space(),'${text}')]` });
    for (const element of found) {
      const id = Object.values(element)[0];
      if (await call('GET', `/session/${session}/element/${id}/displayed`)) {
        await call('POST', `/session/${session}/element/${id}/click`, {});
        return true;
      }
    }
    return false;
  };

  check('corre dentro de Tauri', await run('return !!window.__TAURI_INTERNALS__'));
  await sleep(4000);
  // La app nativa siempre pide cuenta: una descartable, en la base del Daimon aislado.
  await clickText('Crear cuenta');
  await sleep(500);
  const inputs = await run(`return [...document.querySelectorAll('input')].filter(x=>x.offsetParent).map(x=>x.type+':'+(x.placeholder||x.name))`);
  console.log('info formulario:', inputs.join(' | '));
  await run(`
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const [name, password] = arguments;
    for (const input of document.querySelectorAll('input')) {
      if (!input.offsetParent) continue;
      const value = input.type === 'password' ? password : input.type === 'email' ? name + '@prueba.test' : name;
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  `, `humo${Date.now()}`, `${randomUUID()}-Aa1`);
  await sleep(300);
  await run(`const b=[...document.querySelectorAll('button[type=submit]')].find(x=>x.offsetParent); b&&b.click()`);
  await sleep(3000);
  for (const name of ['Siguiente', 'Siguiente', 'Empezar']) {
    check(`recorrido inicial: ${name}`, await clickText(name));
    await sleep(1500);
  }
  check('terminó el recorrido inicial', !(await run(`return document.body.innerText.includes('Conocé a tu daimon')`)));
  check('el chat está en pantalla', await run(`return !!document.querySelector('textarea')`));

  const ua = await run('return navigator.userAgent');
  check('el motor es WebKit', /AppleWebKit/.test(ua) && !/Chrome/.test(ua), ua.slice(0, 60));

  // Un marco aislado como el del canvas: qué pasa de verdad con localStorage en WebKit.
  const storage = await runAsync(`
    const done = arguments[arguments.length - 1];
    const f = document.createElement('iframe');
    f.sandbox = 'allow-scripts allow-forms allow-popups allow-modals';
    f.style.display = 'none';
    const onMessage = (e) => { if (e.source === f.contentWindow && e.data && 'prueba' in e.data) { removeEventListener('message', onMessage); f.remove(); done(e.data.prueba); } };
    addEventListener('message', onMessage);
    f.srcdoc = "<script>var r;try{localStorage.setItem('a','1');r=localStorage.getItem('a')}catch(e){r='ERROR '+e.name}parent.postMessage({prueba:r},'*')<\\/script>";
    document.body.append(f);
    setTimeout(() => done('sin respuesta'), 4000);
  `);
  console.log(`info localStorage en marco aislado: ${storage}`);

  const textarea = await run(`const t=document.querySelector('textarea'); const c=getComputedStyle(t); return {font:c.fontSize, sw:document.documentElement.scrollWidth, cw:document.documentElement.clientWidth}`);
  check('la página no se desborda de costado', textarea.sw <= textarea.cw, JSON.stringify(textarea));

  // Un turno de punta a punta, con el modelo que tenga el Daimon aislado.
  await run(`
    const t = document.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, arguments[0]);
    t.dispatchEvent(new Event('input', { bubbles: true }));
    t.focus();
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  `, 'Contestá sólo la palabra listo.');
  let reply = '';
  for (let i = 0; i < 60 && !/listo/i.test(reply); i++) {
    await sleep(1000);
    reply = await run(`const b=[...document.querySelectorAll('span.whitespace-pre-wrap, [class*=max-w-]')].map(x=>x.textContent).join(' '); return b.replace(/Contestá sólo la palabra listo\\.?/g,'')`);
  }
  check('un turno de chat contesta', /listo/i.test(reply), reply.trim().slice(0, 50));

  const shot = await call('GET', `/session/${session}/screenshot`);
  if (process.env.FOTO) (await import('node:fs')).writeFileSync(process.env.FOTO, Buffer.from(shot, 'base64'));

} finally {
  if (session) await call('DELETE', `/session/${session}`).catch(() => {});
  driver.kill();
}
process.exit(results.every(Boolean) ? 0 : 1);
