const byId = id => document.getElementById(id);
const request = byId('request');
const closeServer = byId('close-server');
const closeConfirm = byId('close-confirm');
const errorLabel = byId('start-error');
const states = {
  checking: ['Checking status', 'Getting the server status…'],
  offline: ['Offline', 'Opens on request. Shuts down after 10 minutes empty.'],
  starting: ['Starting', 'Loading the modpack and saved world. This may take a few minutes.'],
  online: ['Online', 'The world is open. Join from Minecraft.'],
  idle: ['Online · Idle', 'No one is on. The server closes when the timer runs out.'],
  stopping: ['Saving world', 'Saving progress and closing the server.'],
  unavailable: ['Status unavailable', 'Could not check the server. Retrying automatically.'],
};
let snapshot = { phase: 'checking' };
let changing;
let countdownEnd;

function updateClock() {
  if (!countdownEnd) return;
  const seconds = Math.max(0, Math.ceil((countdownEnd - performance.now()) / 1000));
  byId('clock').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  byId('idle-progress').value = seconds;
}

function render(data) {
  snapshot = data;
  const [label, message] = states[data.phase] || states.unavailable;
  byId('phase').dataset.phase = data.phase;
  if (byId('phase-label').textContent !== label) byId('phase-label').textContent = label;
  byId('server-message').textContent = message;
  byId('players').textContent = Number.isInteger(data.players) ? data.players + ' / ' + data.capacity : '—';
  request.hidden = data.phase === 'online' || data.phase === 'idle' || data.phase === 'stopping';
  request.disabled = data.phase !== 'offline' || Boolean(changing);
  byId('request-label').textContent = changing === 'start' ? 'Sending request…'
    : data.phase === 'starting' ? 'Starting Minecraft…' : 'Request server';
  closeServer.hidden = !data.canClose || ['offline', 'checking', 'stopping'].includes(data.phase);
  closeServer.disabled = Boolean(changing);
  closeServer.textContent = changing === 'stop' ? 'Closing…' : 'Close server';
  if (closeServer.hidden) showCloseConfirm(false);

  countdownEnd = data.phase === 'idle' ? performance.now() + data.remaining * 1000 : undefined;
  byId('countdown').hidden = !countdownEnd;
  byId('idle-progress').max = data.idleSeconds || 600;
  updateClock();

  if (data.join) {
    byId('public-address').textContent = data.join.address;
    byId('public-pending').hidden = data.join.publicReady;
    byId('copy-public').disabled = !data.join.publicReady;
  }
}

async function changeServer(action) {
  if (changing) return;
  changing = action;
  render(snapshot);
  errorLabel.textContent = '';
  try {
    const response = await fetch('/api/minecraft/' + action, {
      method: 'POST',
      headers: { 'X-Game-Action': action, 'X-Minecraft-Pack': byId('modpack').value },
      signal: AbortSignal.timeout(9000),
    });
    if (response.status === 401) return window.location.reload();
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    render(result);
    byId('phase').focus({ preventScroll: true });
  } catch (error) {
    errorLabel.textContent = error.name === 'Error' ? error.message : 'Could not reach the server. Try again.';
  } finally {
    changing = undefined;
    render(snapshot);
  }
}

request.addEventListener('click', () => changeServer('start'));
function showCloseConfirm(visible) {
  closeConfirm.hidden = !visible;
  closeServer.setAttribute('aria-expanded', String(visible));
}

closeServer.addEventListener('click', () => {
  showCloseConfirm(true);
  byId('cancel-close').focus();
});
byId('cancel-close').addEventListener('click', () => {
  showCloseConfirm(false);
  closeServer.focus();
});
byId('confirm-close').addEventListener('click', () => {
  showCloseConfirm(false);
  changeServer('stop');
});

const copy = byId('copy-public');
let copyReset;
copy.addEventListener('click', async () => {
  const address = byId('public-address');
  try {
    await navigator.clipboard.writeText(address.textContent);
    byId('copy-feedback').textContent = 'Copied ' + address.textContent;
    copy.textContent = 'Copied';
    clearTimeout(copyReset);
    copyReset = setTimeout(() => { copy.textContent = 'Copy'; }, 1800);
  } catch {
    byId('copy-feedback').textContent = 'Clipboard unavailable. Select the address to copy it.';
    const range = document.createRange();
    range.selectNodeContents(address);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }
});

async function refresh() {
  if (!changing) {
    // Ignore a status response if a newer start result arrived while it was in flight.
    const before = snapshot;
    try {
      const response = await fetch('/api/minecraft', { signal: AbortSignal.timeout(6000) });
      if (response.status === 401) return window.location.reload();
      if (!response.ok) throw new Error('Status request failed');
      const data = await response.json();
      if (!changing && snapshot === before) {
        render(data);
      }
    } catch {
      if (!changing && snapshot === before) render({ ...snapshot, phase: 'unavailable', players: null });
    }
  }
  setTimeout(refresh, 5000);
}

setInterval(updateClock, 250);
refresh();
