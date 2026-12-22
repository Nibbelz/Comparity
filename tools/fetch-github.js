// Aufruf: npm run github
// Lädt die Rotationsquellen von GitHub und führt sie mit den lokal ausgelesenen Rotationen zusammen.
import { fetchGithubSources } from '../server/github.js';
import { buildMergedRotations } from '../server/rotations.js';

const src = await fetchGithubSources();
console.log(`GitHub: ${Object.keys(src.files).length} Dateien, Commit ${src.commit.slice(0, 7)}`);
const merged = await buildMergedRotations();
console.log(`Zusammengeführt: ${merged.specs.length} Specs, ${merged.specs.reduce((n, s) => n + s.rotations.length, 0)} Rotationen`);
