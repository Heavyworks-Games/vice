const out = document.getElementById('out');
const eventsEl = document.getElementById('events');
const received = [];
window.fixtureEvents = received;

window.app.on('event', (payload) => {
  received.push(payload);
  eventsEl.textContent = JSON.stringify(received, null, 2);
});

document.getElementById('ping').addEventListener('click', async () => {
  out.textContent = JSON.stringify(await window.app.invoke('ping', Date.now()), null, 2);
});

for (const b of document.querySelectorAll('[data-win]')) {
  b.addEventListener('click', () => window.app.win(b.dataset.win));
}

window.app.invoke('env').then((env) => {
  out.textContent = JSON.stringify(env, null, 2);
});
