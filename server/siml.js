// Kleiner, toleranter Parser für das siml-Format von WoWSims. Er dient nur der Anzeige:
// Er holt Zeilen, Notizen (///) und Kommentare (//) aus den Abschnitten priority, prepull,
// group und var, damit sie den Zeilen der JSON-APL zugeordnet werden können.

export function normVar(name) {
  return String(name).trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function indentOf(line) {
  return line.match(/^\s*/)[0].length;
}

export function parseSiml(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const out = { uses: [], vars: [], prepull: [], priority: [], groups: [], hasApl: false };
  let section = null; // 'prepull' | 'priority' | {group} | 'apl' | 'other'
  let rowIndent = null;
  let current = null;
  let pendingComments = [];
  let pendingNotes = [];

  const target = () => {
    if (section === 'prepull') return out.prepull;
    if (section === 'priority') return out.priority;
    if (section && section.group) return section.rows;
    return null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { current = null; continue; }
    const ind = indentOf(line);
    const t = line.trim();

    if (ind === 0 && /^use\s+"/.test(t)) { out.uses.push(t.match(/"([^"]+)"/)[1]); continue; }

    // Abschnittsköpfe
    if (ind === 0) {
      const g = t.match(/^group\s+"([^"]+)"\s*:\s*$/);
      if (g) {
        section = { group: g[1], rows: [] };
        out.groups.push({ name: g[1], rows: section.rows });
        rowIndent = null; current = null; out.hasApl = true; continue;
      }
      const s = t.match(/^([a-z_]+)\s*:\s*(.*)$/);
      if (s && !t.startsWith('var ')) {
        section = ['prepull', 'priority', 'apl', 'cooldowns'].includes(s[1]) ? s[1] : 'other';
        if (section === 'prepull' || section === 'priority') out.hasApl = true;
        rowIndent = null; current = null;
        if (s[2] && !s[2].startsWith('//')) section = 'other';
        continue;
      }
    }

    if (t.startsWith('///')) { pendingNotes.push(t.replace(/^\/\/\/\s?/, '')); current = null; continue; }
    if (t.startsWith('//')) { pendingComments.push(t.replace(/^\/\/\s?/, '')); current = null; continue; }

    // Variablen (oberste Ebene oder im apl:-Abschnitt)
    const v = t.match(/^var\s+(?:\$\{([^}]+)\}|\$([A-Za-z0-9_]+))\s*=\s*(.*)$/);
    if (v && (ind === 0 || section === 'apl')) {
      current = { name: v[1] || v[2], text: v[3], comments: pendingComments, notes: pendingNotes, indent: ind };
      out.vars.push(current);
      out.hasApl = true;
      pendingComments = []; pendingNotes = [];
      continue;
    }

    const rows = target();
    if (rows) {
      if (rowIndent === null) rowIndent = ind;
      if (ind > rowIndent && current) { current.text += ' ' + t; continue; }
      current = { text: t, comments: pendingComments, notes: pendingNotes };
      rows.push(current);
      pendingComments = []; pendingNotes = [];
      continue;
    }

    // Fortsetzung einer Variablen
    if (current && current.indent !== undefined && ind > current.indent) { current.text += ' ' + t; continue; }
    pendingComments = []; pendingNotes = [];
  }
  return out;
}

const ACTION_RE = /\b(?:cast|channel)\s+((?:item|other)\.)?([a-z0-9_]+)|\bmultidot\(\s*((?:item|other)\.)?([a-z0-9_]+)/;
const REF_RE = /\b(aura|dot|spell|selected_conjured)\(\s*((?:item|other)\.)?([a-z0-9_]+)/g;

/** Verweise einer Zeile in Lesereihenfolge: zuerst die Hauptaktion, dann die Bedingungen. */
export function simlRowRefs(text) {
  const refs = [];
  const m = text.match(ACTION_RE);
  let rest = text;
  if (m) {
    const kind = (m[1] || m[3] || '').replace('.', '');
    refs.push({ kind: kind || 'spell', slug: m[2] || m[4], main: true });
    rest = text.slice(0, m.index) + text.slice(m.index + m[0].length);
  }
  for (const r of rest.matchAll(REF_RE)) {
    const kind = (r[2] || '').replace('.', '');
    refs.push({ kind: kind || (r[1] === 'aura' ? 'aura' : 'spell'), slug: r[3] });
  }
  return refs;
}

/** Macht aus einem siml-Bezeichner einen Anzeigenamen: "seal_of_command_20920" -> "Seal of Command". */
export function slugToName(slug) {
  const small = new Set(['of', 'the', 'and', 'to', 'a', 'in', 'on']);
  return slug
    .replace(/_tag\d+$/, '')
    .replace(/_\d{3,}$/, '')
    .replace(/_rank\d+$/, '')
    .split('_')
    .filter(Boolean)
    .map((w, i) => (i > 0 && small.has(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}
