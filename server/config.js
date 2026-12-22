import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root,
  port: Number(process.env.PORT || 3100),
  wclClientId: process.env.WCL_CLIENT_ID || '',
  wclClientSecret: process.env.WCL_CLIENT_SECRET || '',
  wclSiteUrl: (process.env.WCL_SITE_URL || 'https://forever.warcraftlogs.com').replace(/\/$/, ''),
  wclTokenUrl: process.env.WCL_TOKEN_URL || 'https://www.warcraftlogs.com/oauth/token',
  wowsimsUrl: (process.env.WOWSIMS_URL || 'http://localhost:3333').replace(/\/$/, ''),
  githubRepo: process.env.GITHUB_REPO || 'wowsims/forever',
  githubBranch: process.env.GITHUB_BRANCH || 'HEAD',
  dataDir: path.join(root, 'data'),
  cacheDir: path.join(root, 'cache'),
  publicDir: path.join(root, 'public'),
  // Raids, die in der Oberfläche hervorgehoben werden (Teil des Zonennamens genügt)
  featuredZones: ['Hyjal', 'Barrow'],
};

export function hasWclCredentials() {
  return Boolean(config.wclClientId && config.wclClientSecret);
}
