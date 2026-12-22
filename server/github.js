// Lädt die Rotationsquellen (.siml und .apl.json) der DPS-Specs aus dem WoWSims-Forever-Repo.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { DPS_SPECS } from './specmap.js';
import { SPELL_STORE_PATH, saveSpellData } from './spelldata.js';

const UA = { 'user-agent': 'comparity-local-app', accept: 'application/vnd.github+json' };

async function getJson(url) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`GitHub ${r.status} für ${url}`);
  return r.json();
}

async function getText(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA['user-agent'] } });
  if (!r.ok) throw new Error(`GitHub ${r.status} für ${url}`);
  return r.text();
}

export async function fetchGithubSources() {
  const repo = config.githubRepo;
  const commit = await getJson(`https://api.github.com/repos/${repo}/commits/${config.githubBranch}`);
  const sha = commit.sha;
  const tree = await getJson(`https://api.github.com/repos/${repo}/git/trees/${sha}?recursive=1`);
  const dirs = Object.values(DPS_SPECS).map((s) => s.github + '/');
  const wanted = tree.tree
    .filter((t) => t.type === 'blob')
    .map((t) => t.path)
    .filter((p) => dirs.some((d) => p.startsWith(d)))
    .filter((p) => /\.(siml|apl\.json|build\.json)$/.test(p) && !p.includes('/gear_sets/'));

  const files = {};
  for (const p of wanted) {
    files[p] = await getText(`https://raw.githubusercontent.com/${repo}/${sha}/${p}`);
  }
  // Abklingzeiten, Laufzeiten und Talente aus demselben Stand
  const store = await fetch(`https://raw.githubusercontent.com/${repo}/${sha}/${SPELL_STORE_PATH}`, { headers: { 'user-agent': UA['user-agent'] } });
  if (!store.ok) throw new Error(`GitHub ${store.status} für ${SPELL_STORE_PATH}`);
  await saveSpellData(Buffer.from(await store.arrayBuffer()), { commit: sha });

  const result = {
    fetchedAt: new Date().toISOString(),
    commit: sha,
    commitDate: commit.commit?.committer?.date || null,
    files,
  };
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.writeFile(path.join(config.dataDir, 'github-sources.json'), JSON.stringify(result, null, 1));
  return result;
}
