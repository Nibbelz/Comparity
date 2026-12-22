// „Alle Casts“ im Vergleich: die Cast-Liste der Detailansicht für alle Spieler, nebeneinander oder nach Zeit gemischt.
import { esc, fmt, CLASS_COLORS } from '../lib.js';

const STATUS_DE = { ok: 'richtig', abweichung: 'Abweichung', unklar: 'nicht prüfbar', außerhalb: 'außerhalb' };
const KEY = 'comparity.castlist';
const DEFAULTS = { layout: 'side', showOut: false, onlyBad: false, filter: '' };
function loadOpts() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) }; } catch { return { ...DEFAULTS }; }
}

/**
 * @param {HTMLElement} el Container
 * @param {Array<{e, d}>} entries erfolgreich geladene Auswertungen
 */
export function renderCastList(el, entries) {
  const opts = loadOpts();
  el.innerHTML = `
    <div class="row cl-controls">
      <label class="small">Ansicht
        <select data-o="layout"><option value="side">nebeneinander</option><option value="mixed">nach Zeit gemischt</option></select></label>
      <label class="small"><input type="checkbox" data-o="showOut"> auch Zauber außerhalb der Rotation</label>
      <label class="small"><input type="checkbox" data-o="onlyBad"> nur Abweichungen</label>
      <input data-o="filter" class="small" placeholder="Zauber filtern …" style="width:180px">
      <span class="grow"></span><span class="small muted" id="cl-count"></span>
    </div>
    <div class="cl-scroll panel"></div>
    <p class="small muted">Wie der Reiter „Alle Casts“ in der Detailansicht. Klick auf eine Zeile hebt sie hervor.
      „nach Zeit gemischt“ zeigt alle Spieler in einer Liste, sortiert nach Kampfzeit.</p>`;

  const box = el.querySelector('.cl-scroll');
  for (const c of el.querySelectorAll('[data-o]')) {
    const k = c.dataset.o;
    if (c.type === 'checkbox') c.checked = opts[k]; else c.value = opts[k];
    c.addEventListener(c.tagName === 'INPUT' && c.type !== 'checkbox' ? 'input' : 'change', () => {
      opts[k] = c.type === 'checkbox' ? c.checked : c.value;
      localStorage.setItem(KEY, JSON.stringify(opts));
      draw();
    });
  }
  box.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tbody tr');
    if (tr) tr.classList.toggle('hl');
  });

  const nameOf = ({ e, d }) => `<span style="color:${CLASS_COLORS[d.player?.className] || 'inherit'}">${esc(d.player?.name || e.name)}</span>`;
  const keep = (c) => {
    if (!opts.showOut && c.status === 'außerhalb') return false;
    if (opts.onlyBad && c.status !== 'abweichung') return false;
    if (opts.filter && !c.cast.toLowerCase().includes(opts.filter.toLowerCase())) return false;
    return true;
  };
  const expected = (c) => (c.status === 'ok' || c.status === 'außerhalb'
    ? '<span class="muted">–</span>'
    : c.expected ? esc(c.expected) : `<span class="muted small">${c.status === 'abweichung' ? esc(c.reason || 'Bedingung nicht erfüllt') : esc(c.reason || '?')}</span>`);
  const status = (c) => `<td class="st-${c.status}">${STATUS_DE[c.status]}${c.status === 'ok' && c.unsure ? ' <span class="muted small">(vermutlich)</span>' : ''}${c.offGcd ? ' <span class="muted small">· ohne GCD</span>' : ''}${c.held?.length ? `<div class="muted small">${esc(c.held.join(', '))} zurückgehalten</div>` : ''}</td>`;

  function draw() {
    const lists = entries.map((x) => ({ ...x, casts: x.d.decisions.filter(keep) }));
    el.querySelector('#cl-count').textContent = lists.map((l) => `${l.d.player?.name || l.e.name}: ${l.casts.length}`).join(' · ');

    if (opts.layout === 'side') {
      box.classList.add('side');
      box.innerHTML = `<div class="cl-cols">${lists.map((l) => `
        <div class="cl-col"><table class="decisions"><thead>
          <tr><th colspan="4" class="cl-player">${nameOf(l)} <span class="muted small">${esc(l.e.fightName || '')}</span></th></tr>
          <tr><th class="num">Zeit</th><th>Gewirkt</th><th>Laut Rotation</th><th>Status</th></tr></thead><tbody>
          ${l.casts.map((c) => `<tr><td class="num">${fmt.time(c.t)}</td><td>${esc(c.cast)}</td><td>${expected(c)}</td>${status(c)}</tr>`).join('') || '<tr><td colspan="4" class="muted">Keine Einträge.</td></tr>'}
        </tbody></table></div>`).join('')}</div>`;
    } else {
      box.classList.remove('side');
      const all = lists.flatMap((l) => l.casts.map((c) => ({ c, l }))).sort((a, b) => a.c.t - b.c.t);
      box.innerHTML = `<table class="decisions"><thead><tr><th class="num">Zeit</th><th>Spieler</th><th>Gewirkt</th><th>Laut Rotation</th><th>Status</th></tr></thead><tbody>
        ${all.map(({ c, l }) => `<tr><td class="num">${fmt.time(c.t)}</td><td>${nameOf(l)}</td><td>${esc(c.cast)}</td><td>${expected(c)}</td>${status(c)}</tr>`).join('') || '<tr><td colspan="5" class="muted">Keine Einträge.</td></tr>'}
        </tbody></table>`;
    }
  }
  draw();
}
