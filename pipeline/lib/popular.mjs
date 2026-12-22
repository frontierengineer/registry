// The popularity lists: which MCP servers and which Skills a person sees first
// when they browse. The rules here are pure; popular-sources.mjs asks the world.
//
// A server's score is
//
//   the larger of  log10(1 + D)  and  log10(1 + 10 S)
//
// so a server counted in one way alone, a hosted one with no package say, is
// not held under one counted in both.
//
// D, its weekly downloads: npm's and PyPI's, of the packages it names. The MCP
// Registry lists a package only where the package itself names the server, so
// a download is the server's own. A PyPI package outside the 15,000 most
// downloaded counts for none. Packages several servers name are shared out
// among them.
//
// S, its GitHub stars, counted only where the server's name proves whose they
// are, since the MCP Registry checks a server's name and never the repository
// it says it comes from: io.github.<owner>/... owns <owner>'s repositories, and
// a name made from a domain owns a repository whose homepage, as GitHub holds
// it, is on that domain, unless the domain is one anybody can have a site under.
// Stars are shared out among every server that names the repository.
//
// A package or a repository that holds far more than an MCP server (its name
// has no "mcp" in it) says little of the server, so only a hundredth of its
// downloads or stars count.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJson } from './registry.mjs';
import { pypiName } from './popular-sources.mjs';

export const MCP_SERVERS = 'popular/mcp-servers.json';
export const SKILLS = 'popular/skills.json';

const SERVERS_LISTED = 300;
const PER_PUBLISHER = 5;
const FEWEST_SERVERS = 100;
const FEWEST_SKILLS = 50;
const ELSEWHERE = 0.01;
const STARS_WEIGHT = 10;
const WORTH_ASKING_STARS = 50;
const SHORTEST_OF_BEFORE = 0.5;
const SHARED_HOSTING = ['vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'github.io', 'gitlab.io', 'herokuapp.com', 'onrender.com', 'railway.app', 'fly.dev', 'web.app', 'firebaseapp.com', 'azurewebsites.net', 'run.app', 'replit.app', 'surge.sh', 'readthedocs.io', 'github.com', 'npmjs.com', 'pypi.org', 'huggingface.co', 'hf.space'];
const GITHUB_NAMESPACE = 'io.github.';
const GITHUB_REPOSITORY = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?:[?#].*|\/tree\/.*)?$/i;
const NAMES_MCP = /mcp|model-?context-?protocol/i;

const namespaceOf = (name) => name.split('/')[0];
const domainOf = (name) => namespaceOf(name).split('.').reverse().join('.').toLowerCase();
const packagesOf = (server, registryType) => (Array.isArray(server.packages) ? server.packages : []).filter((one) => one?.registryType === registryType && typeof one.identifier === 'string').map((one) => one.identifier);

/** `owner/name` in lowercase of the GitHub repository a server says it comes
 *  from, or ''. */
export function repositoryOf(server) {
  const [, owner, name] = GITHUB_REPOSITORY.exec(server.repository?.url ?? '') ?? [];
  return owner === undefined ? '' : `${owner}/${name}`.toLowerCase();
}

const hostOf = (address) => (URL.canParse(address) ? new URL(address).hostname.toLowerCase() : URL.canParse(`https://${address}`) ? new URL(`https://${address}`).hostname.toLowerCase() : '');

/** Whether the server's name, which the MCP Registry checked, proves that the
 *  repository is its publisher's. */
export function provesRepository(serverName, repository) {
  const namespace = namespaceOf(serverName);
  if (namespace.toLowerCase().startsWith(GITHUB_NAMESPACE)) return namespace.slice(GITHUB_NAMESPACE.length).toLowerCase() === repository.owner.toLowerCase();
  const domain = domainOf(serverName).replace(/^www\./, '');
  if (SHARED_HOSTING.includes(domain)) return false;
  const homepage = hostOf(repository.homepage);
  return domain.includes('.') && (homepage === domain || homepage.endsWith(`.${domain}`));
}

/** The repositories worth asking GitHub about: one that a io.github name
 *  cannot own is left out before it is asked. */
export function repositoriesToAsk(servers) {
  const asked = new Set();
  for (const server of servers) {
    const repository = repositoryOf(server);
    if (repository === '') continue;
    const namespace = namespaceOf(server.name).toLowerCase();
    if (!namespace.startsWith(GITHUB_NAMESPACE) || namespace.slice(GITHUB_NAMESPACE.length) === repository.split('/')[0]) asked.add(repository);
  }
  return [...asked];
}

const countedBy = (servers, keysOf) => {
  const counted = new Map();
  for (const server of servers) for (const key of new Set(keysOf(server))) counted.set(key, (counted.get(key) ?? 0) + 1);
  return counted;
};

const npmOf = (server) => packagesOf(server, 'npm');
const pypiOf = (server) => packagesOf(server, 'pypi').map(pypiName);
const repositoriesOf = (server) => (repositoryOf(server) === '' ? [] : [repositoryOf(server)]);
export const npmPackages = (servers) => [...new Set(servers.flatMap(npmOf))];
export const pypiPackages = (servers) => [...new Set(servers.flatMap(pypiOf))];

/** The npm packages of the servers with enough stars of their own that a
 *  count asked for one at a time can matter. */
export function packagesWorthAsking(servers, repositories) {
  const worth = new Set();
  for (const server of servers) {
    const repository = repositories.get(repositoryOf(server));
    if (repository === undefined || repository.stars < WORTH_ASKING_STARS || !provesRepository(server.name, repository)) continue;
    for (const name of npmOf(server)) worth.add(name);
  }
  return worth;
}

/** Every server with a score, the highest first: { server, score, downloads,
 *  stars, repository }. A tie goes by name. */
export function ranked(servers, { npm, pypi, repositories }) {
  const npmNamed = countedBy(servers, npmOf);
  const pypiNamed = countedBy(servers, pypiOf);
  const repositoryNamed = countedBy(servers, repositoriesOf);
  const share = (names, weekly, named) => [...new Set(names)].reduce((sum, name) => sum + ((weekly.get(name) ?? 0) * (NAMES_MCP.test(name) ? 1 : ELSEWHERE)) / (named.get(name) ?? 1), 0);
  return servers.map((server) => {
    const downloads = share(npmOf(server), npm, npmNamed) + share(pypiOf(server), pypi, pypiNamed);
    const known = repositories.get(repositoryOf(server));
    const repository = known !== undefined && provesRepository(server.name, known) ? known : null;
    const stars = repository === null ? 0 : (repository.stars * (NAMES_MCP.test(repository.name) ? 1 : ELSEWHERE)) / (repositoryNamed.get(repositoryOf(server)) ?? 1);
    return { server, score: Math.max(Math.log10(1 + downloads), Math.log10(1 + STARS_WEIGHT * stars)), downloads: Math.round(downloads), stars: Math.round(stars), repository };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || (a.server.name < b.server.name ? -1 : 1));
}

/** The first `count` of a ranking, holding at most five servers of one
 *  publisher, so none fills the page. */
export function shortlist(ranking, count = SERVERS_LISTED) {
  const taken = new Map();
  const listed = [];
  for (const one of ranking) {
    const publisher = namespaceOf(one.server.name).toLowerCase();
    const already = taken.get(publisher) ?? 0;
    if (already >= PER_PUBLISHER) continue;
    taken.set(publisher, already + 1);
    listed.push(one);
    if (listed.length === count) break;
  }
  return listed;
}

const avatarOf = (owner) => `https://github.com/${owner}.png?size=128`;

/** Where a server's logo may be, the best first: what the MCP Registry names,
 *  the avatar of the GitHub account its name proves, then its domain's site. */
export async function logoCandidates(entry, siteIconsOf) {
  const { server, repository } = entry;
  const icons = (Array.isArray(server.icons) ? server.icons : []).filter((icon) => typeof icon?.src === 'string' && icon.src.startsWith('https://'));
  const own = [icons.find((icon) => !icon.theme), icons[0]].flatMap((icon) => (icon === undefined ? [] : [icon.src]));
  const namespace = namespaceOf(server.name);
  if (repository !== null) own.push(avatarOf(repository.owner));
  else if (namespace.toLowerCase().startsWith(GITHUB_NAMESPACE)) own.push(avatarOf(namespace.slice(GITHUB_NAMESPACE.length)));
  return { own: [...new Set(own)], site: () => (namespace.toLowerCase().startsWith(GITHUB_NAMESPACE) ? Promise.resolve([]) : siteIconsOf(`https://${domainOf(server.name)}/`)) };
}

/** The first of a server's candidates that answers an image, or ''. */
export async function logoOf(entry, siteIconsOf, drawable) {
  const { own, site } = await logoCandidates(entry, siteIconsOf);
  for (const address of own) if (await drawable(address)) return address;
  for (const address of await site()) if (await drawable(address)) return address;
  return '';
}

const PUSHED = /self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g;
const SKILLS_KEY = '"initialSkills":';

const arrayAt = (text, start) => {
  let depth = 0;
  let quoted = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) { if (char === '\\') at += 1; else if (char === '"') quoted = false; continue; }
    if (char === '"') quoted = true;
    else if (char === '[') depth += 1;
    else if (char === ']') { depth -= 1; if (depth === 0) return JSON.parse(text.slice(start, at + 1)); }
  }
  return null;
};

/** The Skills in skills.sh's front page, most installed first, each read from
 *  a GitHub repository: [{ repository, name, installs }]. */
export function skillsIn(html) {
  const data = [...html.matchAll(PUSHED)].map(([, pushed]) => JSON.parse(pushed)[1]).filter((part) => typeof part === 'string').join('');
  const at = data.indexOf(SKILLS_KEY);
  const listed = at === -1 ? null : arrayAt(data, at + SKILLS_KEY.length);
  if (!Array.isArray(listed)) throw new Error('skills.sh\'s front page holds no list of Skills');
  return listed
    .filter((skill) => /^[\w.-]+\/[\w.-]+$/.test(skill?.source ?? '') && typeof skill.skillId === 'string' && skill.skillId !== '' && Number.isSafeInteger(skill.installs) && skill.installs >= 0)
    .map(({ source, skillId, installs }) => ({ repository: source, name: skillId, installs }))
    .sort((a, b) => b.installs - a.installs);
}

const write = (root, path, value) => {
  mkdirSync(join(root, 'popular'), { recursive: true });
  writeJson(root, path, value);
};

const refuseShort = (root, path, kind, count, fewest) => {
  const before = readList(root, path)?.[kind]?.length ?? 0;
  if (count < fewest || count < before * SHORTEST_OF_BEFORE) throw new Error(`only ${count} were found, where the list before holds ${before}, so that list stays`);
};

/** Writes the list of servers; one far shorter than the list before it, or
 *  than any should be, is a source gone wrong, and is refused. */
export function writeServers(root, entries, builtAt) {
  refuseShort(root, MCP_SERVERS, 'servers', entries.length, FEWEST_SERVERS);
  write(root, MCP_SERVERS, { builtAt, servers: entries.map(({ server, icon }) => ({ icon, server })) });
}

export function writeSkills(root, skills, builtAt) {
  refuseShort(root, SKILLS, 'skills', skills.length, FEWEST_SKILLS);
  write(root, SKILLS, { builtAt, skills });
}

export const readList = (root, path) => readJson(root, path);
