// Zauber- und Gegenstandsnamen, die weder im Bericht noch auf GitHub stehen, werden über die
// Warcraft-Logs-Spieldaten nachgeschlagen und in data/names.json gespeichert.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, hasWclCredentials } from './config.js';
import { gql } from './wcl.js';

const file = path.join(config.dataDir, 'names.json');
let names = null;

export async function loadNames() {
  if (names) return names;
  try { names = JSON.parse(await fs.readFile(file, 'utf8')); } catch { names = {}; }
  return names;
}

export async function resolveNames(keys) {
  const n = await loadNames();
  const missing = [...new Set(keys)].filter((k) => /^[si]:\d+$/.test(k) && !(k in n)).slice(0, 150);
  if (!missing.length || !hasWclCredentials()) return n;
  const parts = missing.map((k, i) => {
    const id = Number(k.slice(2));
    return k[0] === 's' ? `a${i}: ability(id: ${id}) { id name }` : `a${i}: item(id: ${id}) { id name }`;
  });
  try {
    const d = await gql(`query { gameData { ${parts.join(' ')} } }`);
    missing.forEach((k, i) => { n[k] = d.gameData[`a${i}`]?.name || null; });
    await fs.mkdir(config.dataDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify(n, null, 1));
  } catch {
    // Namen sind nur Anzeige; Fehler hier sollen nichts blockieren.
  }
  return n;
}
