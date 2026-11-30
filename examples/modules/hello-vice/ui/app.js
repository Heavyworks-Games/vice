// UI script. `window.hello` comes from ui/preload.js (contextBridge); `window.vice` is always
// provided by Vice (theme, invoke/send/on without a preload).
const $ = (id) => document.getElementById(id);

$('greet').addEventListener('click', async () => {
  $('greeting').textContent = await window.hello.greet($('name').value);
});

window.hello.onTick(({ ticks, time }) => {
  $('ticks').textContent = String(ticks);
  $('time').textContent = new Date(time).toLocaleTimeString();
});

let n = 0;
window.hello.onPong((value) => {
  n = value;
  $('pong').textContent = `pong ${value}`;
});
$('ping').addEventListener('click', () => window.hello.ping(n));

for (const btn of document.querySelectorAll('[data-tool]')) {
  btn.addEventListener('click', () => window.hello.openTerminal(btn.dataset.tool).catch((e) => alert(e.message)));
}
$('notify').addEventListener('click', () => window.hello.notify());
$('docs').addEventListener('click', () => window.hello.openDocs());

async function refreshInfo() {
  await window.hello.visit();
  const info = await window.hello.info();
  $('info').textContent = JSON.stringify(info, null, 2);
}
refreshInfo();
window.vice?.onTheme(() => refreshInfo());
