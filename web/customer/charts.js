// Interactive usage graphs on the server page (uPlot).
// Hover for exact values, drag to zoom (all graphs together), double-click to
// reset; the network legend hides or shows a direction.
import uPlot from '/vendor/uplot/uPlot.esm.js';
import { esc, bytes, fail, SignedOut } from '/shared/ui.js';

const REFRESH_MS = 60_000;   // Proxmox adds a point once a minute at most
const HEIGHT = 170;

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const percent = (v) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
const rate = (v) => `${bytes(v)}/s`;

const SPECS = [
  { id: 'cpu', title: 'CPU', format: percent, series: [{ key: 'cpu', label: 'CPU', color: '--chart-a' }], max: () => 1 },
  { id: 'mem', title: 'Memory', format: bytes, series: [{ key: 'mem', label: 'Memory', color: '--chart-b' }], max: (p) => p.maxmem, binary: true },
  {
    id: 'net', title: 'Network', format: rate, binary: true,
    series: [{ key: 'netin', label: 'Incoming', color: '--chart-a' }, { key: 'netout', label: 'Outgoing', color: '--chart-b' }],
  },
];

// Byte axes need steps in powers of 1024, or the labels are odd numbers.
const BINARY_STEPS = Array.from({ length: 45 }, (_, i) => 2 ** i);

function tooltip(spec) {
  let box;
  return {
    hooks: {
      init: (u) => {
        box = document.createElement('div');
        box.className = 'chart-tip';
        box.hidden = true;
        u.over.append(box);
        u.over.addEventListener('mouseleave', () => { box.hidden = true; });
      },
      setCursor: (u) => {
        const { idx, left } = u.cursor;
        if (idx == null || left < 0) { box.hidden = true; return; }
        const when = new Date(u.data[0][idx] * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        box.innerHTML = `<strong>${esc(when)}</strong>${spec.series.map((s, i) => {
          const v = u.data[i + 1][idx];
          return u.series[i + 1].show ? `<span><i style="background:var(${s.color})"></i>${esc(s.label)} <b>${v == null ? 'no data' : esc(spec.format(v))}</b></span>` : '';
        }).join('')}`;
        box.hidden = false;
        const flip = left + box.offsetWidth + 16 > u.over.clientWidth;
        box.style.left = `${Math.max(0, flip ? left - box.offsetWidth - 10 : left + 10)}px`;
      },
    },
  };
}

function options(spec, width, scaleMax) {
  const axis = {
    stroke: () => css('--muted'),
    grid: { stroke: () => css('--line'), width: 1 },
    ticks: { show: false },
    font: `11px ${css('--sans')}`,
  };
  return {
    width,
    height: HEIGHT,
    cursor: { sync: { key: 'server-usage' }, y: false, points: { size: 8 } },
    legend: { show: spec.series.length > 1, live: false },
    scales: {
      y: {
        range: (u, min, max) => [0, scaleMax.value ?? Math.max(1, max ?? 0) * 1.1],
      },
    },
    axes: [
      { ...axis, space: 70 },
      {
        ...axis,
        size: 68,
        space: 30,
        ...(spec.binary ? { incrs: BINARY_STEPS } : {}),
        values: (u, ticks) => ticks.map((v) => (spec.id === 'cpu' ? `${Math.round(v * 100)}%` : spec.format(v))),
      },
    ],
    series: [
      {},
      ...spec.series.map((s, i) => ({
        label: s.label,
        stroke: () => css(s.color),
        fill: i === 0 ? () => `color-mix(in srgb, ${css(s.color)} 14%, transparent)` : undefined,
        width: 2,
        points: { show: false },
      })),
    ],
    plugins: [tooltip(spec)],
  };
}

/** Is the x axis showing less than all the data? */
function zoomed(u) {
  const x = u.data[0];
  return x.length > 1 && (u.scales.x.min > x[0] || u.scales.x.max < x[x.length - 1]);
}

let current = null; // the graphs on screen; only one server page exists at a time

function destroy() {
  if (!current) return;
  clearTimeout(current.timer);
  current.resize.disconnect();
  current.charts.forEach((c) => c.plot.destroy());
  current = null;
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  current?.charts.forEach((c) => c.plot.redraw(false));
});

/**
 * Draws the graphs into `el` from `load()` (the RRD points) and refreshes them
 * until `el` leaves the page. A zoomed range is kept across refreshes.
 */
export async function usageCharts(el, load, fallbackMaxMem) {
  destroy();
  const view = { charts: [], timer: null, resize: null };
  current = view;
  const alive = () => current === view && el.isConnected && !el.closest('[hidden]');

  const draw = (points) => {
    const last = [...points].reverse().find((p) => p.cpu != null) ?? {};
    const maxmem = last.maxmem || fallbackMaxMem || null;
    const x = points.map((p) => p.time);

    if (!view.charts.length) {
      el.innerHTML = points.length > 1 ? SPECS.map((s) => `
        <figure class="chart" data-chart="${s.id}">
          <h3>${s.title} <span></span></h3>
          <div class="plot"></div>
        </figure>`).join('') + '<p class="chart-hint muted">Hover for values. Drag across a graph to zoom, double-click to reset.</p>'
        : '<p class="muted">No usage data yet. It appears a few minutes after the server starts.</p>';
    }
    if (points.length < 2) return;

    SPECS.forEach((spec, i) => {
      const figure = el.querySelector(`[data-chart="${spec.id}"]`);
      const data = [x, ...spec.series.map((s) => points.map((p) => p[s.key]))];
      // Current CPU and memory are the live tiles above; a graph's last point is
      // an average and would seem to contradict them.
      if (spec.id === 'net') figure.querySelector('h3 span').textContent = `Latest: ↓ ${rate(last.netin)}  ↑ ${rate(last.netout)}`;
      let chart = view.charts[i];
      if (!chart) {
        const holder = figure.querySelector('.plot');
        const scaleMax = { value: spec.max?.({ maxmem }) ?? null };
        const plot = new uPlot(options(spec, holder.clientWidth, scaleMax), data, holder);
        view.charts[i] = { plot, holder, scaleMax };
        return;
      }
      chart.scaleMax.value = spec.max?.({ maxmem }) ?? null;
      const { min, max } = chart.plot.scales.x;
      const keep = zoomed(chart.plot);
      chart.plot.batch(() => {
        chart.plot.setData(data);
        if (keep) chart.plot.setScale('x', { min, max });
      });
    });
  };

  view.resize = new ResizeObserver(() => view.charts.forEach((c) => {
    if (c.holder.clientWidth) c.plot.setSize({ width: c.holder.clientWidth, height: HEIGHT });
  }));
  view.resize.observe(el);

  const tick = async (first) => {
    if (!alive()) return;
    if (first || !document.hidden) {
      try {
        const points = await load();
        if (!alive()) return;
        draw(points);
      } catch (err) {
        if (err instanceof SignedOut) return;
        if (first) {
          el.innerHTML = '<p class="muted">The graphs couldn’t be loaded. Trying again in a minute.</p>';
          fail(err);
        }
      }
    }
    // Until something is drawn, a retry counts as a first load again.
    view.timer = setTimeout(() => tick(!view.charts.length), REFRESH_MS);
  };
  await tick(true);
}
