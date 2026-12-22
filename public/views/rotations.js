// Übersicht aller DPS-Rotationen mit Quellen und Aktualisierung.
import { api, esc, fmt, loading, errorBox } from '../lib.js';
import { renderRotation, ensureNames } from './rotation-render.js';

export async function renderRotations(view, params) {
  view.innerHTML = loading('Lade Rotationen …');
  try {
    const d = await api('/api/rotations');
    const meta = d.meta || {};
    const head = `
      <div class="row"><h1 class="grow">Rotationen</h1>
        <a href="/extract.html?auto"><button>Aus lokaler Sim neu auslesen</button></a>
        <button id="gh">GitHub neu laden</button></div>
      <p class="muted small">Geprüft wird gegen die Fassung aus deiner lokalen WoWSims-Instanz${meta.local?.commit ? ` (Commit <code>${esc(meta.local.commit.slice(0, 7))}</code>, Spielversion ${esc(meta.local.game || '?')}, ausgelesen ${fmt.date(Date.parse(meta.local.extractedAt))})` : ''}.
      Namen, Kommentare und siml-Text kommen aus GitHub${meta.github ? ` (Commit <code>${esc(meta.github.commit.slice(0, 7))}</code> vom ${fmt.date(Date.parse(meta.github.commitDate))})` : ' – noch nicht geladen'}.
      Notizen (gelb) stehen in beiden Fassungen, Kommentare (grau, kursiv) nur auf GitHub.</p>
      <div id="ghmsg"></div>`;
    if (!d.specs.length) {
      view.innerHTML = head + '<p class="empty">Noch keine Rotationen. Starte WoWSims und klicke auf „Aus lokaler Sim neu auslesen“.</p>';
    } else {
      const specKey = params.get('spec') || d.specs[0].key;
      const spec = d.specs.find((s) => s.key === specKey) || d.specs[0];
      const rotName = params.get('rotation') || spec.rotations[0]?.name;
      const rot = spec.rotations.find((r) => r.name === rotName) || spec.rotations[0];
      view.innerHTML = head + `
        <div class="row">
          <select id="spec">${d.specs.map((s) => `<option value="${esc(s.key)}" ${s.key === spec.key ? 'selected' : ''}>${esc(s.label)} (${s.rotations.length})</option>`).join('')}</select>
          <select id="rot">${spec.rotations.map((r) => `<option ${r.name === rot.name ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
        </div>
        <div class="spacer"></div>
        <div id="body" class="panel">${renderRotation(rot)}</div>`;
      view.querySelector('#spec').addEventListener('change', (ev) => { location.hash = '#/rotationen?spec=' + encodeURIComponent(ev.target.value); });
      view.querySelector('#rot').addEventListener('change', (ev) => { location.hash = `#/rotationen?spec=${encodeURIComponent(spec.key)}&rotation=${encodeURIComponent(ev.target.value)}`; });
      ensureNames(rot).then((changed) => { if (changed) view.querySelector('#body').innerHTML = renderRotation(rot); });
    }
    view.querySelector('#gh').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      view.querySelector('#ghmsg').innerHTML = loading('Lade von GitHub …');
      try {
        const r = await api('/api/rotations/github', { method: 'POST' });
        view.querySelector('#ghmsg').innerHTML = `<p class="muted">${r.files} Dateien geladen (Commit ${esc(r.commit.slice(0, 7))}).</p>`;
        setTimeout(() => renderRotations(view, params), 800);
      } catch (e) {
        view.querySelector('#ghmsg').innerHTML = errorBox(e);
        ev.target.disabled = false;
      }
    });
  } catch (e) {
    view.innerHTML = errorBox(e);
  }
}
