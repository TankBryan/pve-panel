// Live CPU and memory on the server page.
import { $, api, bytes, pct, SignedOut } from '/shared/ui.js';
import { icon } from '/shared/icons.js';

const LIVE_MS = 3000;

const share = (s) => (s.maxmem && s.mem != null ? s.mem / s.maxmem : null);

const tile = (id, label, iconName) => `
  <div class="live-tile" data-live="${id}">
    <p class="live-label">${icon(iconName, { size: 16 })}<span>${label}</span></p>
    <p class="live-value"></p>
    <span class="meter" aria-hidden="true"><i></i></span>
    <p class="live-detail muted"></p>
  </div>`;

function paint(el, s) {
  const set = (id, ratio, detail) => {
    const box = $(`[data-live="${id}"]`, el);
    $('.live-value', box).textContent = pct(ratio);
    $('.meter > i', box).style.width = `${Math.min(100, (ratio ?? 0) * 100)}%`;
    $('.live-detail', box).textContent = detail;
  };
  set('cpu', s.cpu, s.cores ? `of ${s.cores} ${s.cores === 1 ? 'core' : 'cores'}` : '');
  set('mem', share(s), s.maxmem ? `${bytes(s.mem)} of ${bytes(s.maxmem)}` : '');
}

/**
 * Fills `el` and keeps it current. The loop ends by itself once the element
 * leaves the page (another server, another view) or the user signs out.
 * `onStopped` is called when the server is found not to be running any more.
 */
export function liveUsage(el, vmid, initial, onStopped) {
  el.innerHTML = tile('cpu', 'CPU', 'cpu') + tile('mem', 'Memory', 'memory') + '<p class="live-note muted" role="status"></p>';
  paint(el, initial);
  const note = $('.live-note', el);
  const alive = () => el.isConnected && !el.closest('[hidden]');

  const tick = async () => {
    if (!alive()) return;
    if (!document.hidden) {
      try {
        const s = await api(`/api/vms/${vmid}/status`);
        if (!alive()) return;
        if (s.status !== 'running') { onStopped(); return; }
        paint(el, s);
        note.textContent = '';
        el.classList.remove('stale');
      } catch (err) {
        if (err instanceof SignedOut) return;
        // Old figures must not pass for current ones.
        note.textContent = 'Not updating right now. Trying again…';
        el.classList.add('stale');
      }
    }
    setTimeout(tick, LIVE_MS);
  };
  setTimeout(tick, LIVE_MS);
}
