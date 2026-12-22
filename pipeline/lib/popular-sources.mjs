// What the popularity lists are built from, all of it public and asked with no
// token: the official MCP Registry, npm's downloads and search, a published
// dataset of PyPI's 15,000 most downloaded packages, GitHub's repository
// search, each site's own icon, and skills.sh's front page.
//
// Every source is asked at a pace it takes, one request at a time, waits when
// it says to, and is asked only for what the ranking can use.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const USER_AGENT = 'popularity-list/1.0';
const ATTEMPTS = 8;
const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 120_000;
const TIMEOUT_MS = 30_000;
const CACHED_MS = 20 * 60 * 60 * 1000;
const RETRIED = new Set([403, 408, 425, 429, 500, 502, 503, 504]);

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** How long a refusal asks to be left alone, or 0 when it does not say. */
export function askedWait(headers, now) {
  const seconds = Number(headers.get('retry-after') ?? '');
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const reset = Number(headers.get('x-ratelimit-reset') ?? '');
  if (headers.get('x-ratelimit-remaining') === '0' && reset > 0) return Math.max(1_000, reset * 1000 - now);
  return 0;
}

/** One source, asked one request at a time and never sooner than `everyMs`
 *  after the last, and given up on after `attempts`. { kind: 'read', status, type, bytes } |
 *  { kind: 'unavailable', reason }. */
export function pacedReader({ everyMs, attempts = ATTEMPTS, fetch: ask = fetch, wait = sleep, now = Date.now, cache = '' }) {
  let last = 0;
  let queue = Promise.resolve();
  const cachePath = (address) => join(cache, createHash('sha256').update(address).digest('hex'));
  const once = async (address) => {
    let reason = '';
    let backoff = FIRST_WAIT_MS;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      await wait(Math.max(0, last + everyMs - now()));
      last = now();
      try {
        const response = await ask(address, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!RETRIED.has(response.status)) {
          if (response.headers.get('x-ratelimit-remaining') === '0') last = now() + askedWait(response.headers, now()) - everyMs;
          return { kind: 'read', status: response.status, type: (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase(), bytes };
        }
        reason = `it answered ${response.status}`;
        await wait(Math.max(askedWait(response.headers, now()), backoff));
      } catch (failure) {
        reason = failure.message;
        await wait(backoff);
      }
      backoff = Math.min(LONGEST_WAIT_MS, backoff * 2);
    }
    return { kind: 'unavailable', reason: `${new URL(address).host} could not be read: ${reason}` };
  };
  const cached = (address) => {
    if (cache === '' || !existsSync(cachePath(address))) return null;
    const held = JSON.parse(readFileSync(cachePath(address), 'utf8'));
    return now() - held.at < CACHED_MS ? { kind: 'read', status: held.status, type: held.type, bytes: Buffer.from(held.bytes, 'base64') } : null;
  };
  return (address) => {
    const held = cached(address);
    if (held !== null) return Promise.resolve(held);
    const asked = queue.then(() => once(address));
    queue = asked.then(() => undefined);
    return asked.then((read) => {
      if (cache !== '' && read.kind === 'read') {
        mkdirSync(cache, { recursive: true });
        writeFileSync(cachePath(address), JSON.stringify({ at: now(), status: read.status, type: read.type, bytes: read.bytes.toString('base64') }));
      }
      return read;
    });
  };
}

async function json(read, address) {
  const answer = await read(address);
  if (answer.kind === 'unavailable') throw new Error(answer.reason);
  if (answer.status === 404) return null;
  if (answer.status < 200 || answer.status > 299) throw new Error(`${new URL(address).host} answered ${answer.status} for ${address.slice(0, 200)}`);
  return JSON.parse(answer.bytes.toString('utf8'));
}

const MCP_REGISTRY = 'https://registry.modelcontextprotocol.io/v0/servers';
const OFFICIAL = 'io.modelcontextprotocol.registry/official';

/** Every server the official MCP Registry lists as active, at its latest
 *  version, as its server.json. */
export async function listedServers(read) {
  const servers = [];
  const cursors = new Set();
  for (let cursor = ''; ;) {
    const page = await json(read, `${MCP_REGISTRY}?${new URLSearchParams({ version: 'latest', limit: '100', ...(cursor === '' ? {} : { cursor }) })}`);
    if (!Array.isArray(page?.servers)) throw new Error('the MCP Registry answered what is not a page of servers');
    for (const { server, _meta } of page.servers) if (typeof server?.name === 'string' && _meta?.[OFFICIAL]?.status === 'active') servers.push(server);
    cursor = page.metadata?.nextCursor ?? '';
    if (cursor === '') return servers;
    if (cursors.has(cursor)) throw new Error(`the MCP Registry gave the cursor ${cursor} twice`);
    cursors.add(cursor);
  }
}

const NPM_BULK = 128;
const NPM_SEARCH_PAGE = 250;
const NPM_SEARCH_LAST = 5_000;
const NPM_SEARCHES = ['mcp', 'keywords:mcp-server', 'keywords:modelcontextprotocol', 'model context protocol'];
const DOWNLOADS = 'https://api.npmjs.org/downloads/point/last-week';

/** The weekly downloads of npm packages: every unscoped one, 128 to a
 *  request, and every scoped one npm's own search finds for MCP, 250 to a
 *  request. npm takes a scoped package's count one at a time and few of them,
 *  so the rest are asked only where `worthAsking` holds. */
export async function npmDownloads({ search, downloads }, packages, worthAsking) {
  const weekly = new Map();
  const wanted = new Set(packages);
  const unscoped = packages.filter((name) => !name.startsWith('@'));
  for (let at = 0; at < unscoped.length; at += NPM_BULK) {
    const names = unscoped.slice(at, at + NPM_BULK);
    const answer = await json(downloads, `${DOWNLOADS}/${names.join(',')}`);
    if (names.length === 1) { if (answer !== null) weekly.set(names[0], answer.downloads ?? 0); continue; }
    for (const [name, counted] of Object.entries(answer ?? {})) if (counted !== null) weekly.set(name, counted.downloads ?? 0);
  }
  for (const text of NPM_SEARCHES) {
    for (let from = 0; from <= NPM_SEARCH_LAST; from += NPM_SEARCH_PAGE) {
      const query = new URLSearchParams({ text, size: String(NPM_SEARCH_PAGE), from: String(from), popularity: '1.0', quality: '0.0', maintenance: '0.0' });
      const page = await json(search, `https://registry.npmjs.org/-/v1/search?${query}`);
      const found = page?.objects ?? [];
      for (const one of found) if (wanted.has(one.package?.name) && !weekly.has(one.package.name)) weekly.set(one.package.name, one.downloads?.weekly ?? 0);
      if (found.length < NPM_SEARCH_PAGE) break;
    }
  }
  for (const name of packages) {
    if (weekly.has(name) || !worthAsking(name)) continue;
    const answer = await json(downloads, `${DOWNLOADS}/${name}`);
    weekly.set(name, answer?.downloads ?? 0);
  }
  return weekly;
}

const PYPI_TOP = 'https://hugovk.dev/top-pypi-packages/top-pypi-packages.min.json';
const DAYS_IN_DATASET = 30;
const DAYS_IN_WEEK = 7;

export const pypiName = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

/** The weekly downloads of the PyPI packages among the 15,000 most downloaded,
 *  from the dataset published of them. One left out has fewer than any there;
 *  pypistats.org would tell its count, and asks not to be asked for many. */
export async function pypiDownloads(read, packages) {
  const top = await json(read, PYPI_TOP);
  const monthly = new Map((top?.rows ?? []).map((row) => [pypiName(row.project), row.download_count]));
  if (monthly.size === 0) throw new Error('the dataset of PyPI downloads holds no rows');
  const weekly = new Map();
  for (const name of packages) {
    const counted = monthly.get(name);
    if (counted !== undefined) weekly.set(name, Math.round((counted * DAYS_IN_WEEK) / DAYS_IN_DATASET));
  }
  return weekly;
}

const QUERY_REPOSITORIES = 200;
const QUERY_CHARACTERS = 6_500;

const batchesOf = (repositories) => {
  const batches = [];
  let batch = [];
  let length = 0;
  for (const repository of repositories) {
    const term = `repo:${repository}`;
    if (batch.length === QUERY_REPOSITORIES || length + term.length + 1 > QUERY_CHARACTERS) { batches.push(batch); batch = []; length = 0; }
    batch.push(term);
    length += term.length + 1;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
};

/** What GitHub says of repositories, by `owner/name` in lowercase, up to 200
 *  to a search, which answers the 100 with the most stars: one it leaves out
 *  has fewer stars than those, or is not public. */
export async function githubRepositories(read, repositories) {
  const found = new Map();
  for (const batch of batchesOf(repositories)) {
    const answer = await json(read, `https://api.github.com/search/repositories?per_page=100&sort=stars&order=desc&q=${batch.join('+')}`);
    for (const item of answer?.items ?? []) {
      found.set(item.full_name.toLowerCase(), {
        owner: item.owner?.login ?? '', name: item.name, stars: item.stargazers_count ?? 0, homepage: item.homepage ?? '',
      });
    }
  }
  return found;
}

const IMAGE = /^image\/[a-z0-9.+-]+$/;
const LOGO_BYTES = 256 * 1024;

/** Whether an address answers an image the Host would keep as a logo. */
export async function drawable(read, address) {
  const answer = await read(address);
  return answer.kind === 'read' && answer.status === 200 && IMAGE.test(answer.type) && answer.bytes.length > 0 && answer.bytes.length <= LOGO_BYTES;
}

const LINK = /<link\b[^>]*>/gi;
const attributeOf = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find((value) => value !== undefined) ?? '';

/** The icons a site's front page names, the touch icon first, then its
 *  others, then where a browser looks when none is named. */
export async function siteIcons(read, site) {
  const page = await read(site);
  const html = page.kind === 'read' && page.status === 200 && page.type === 'text/html' ? page.bytes.toString('utf8') : '';
  const named = [...html.matchAll(LINK)].map(([tag]) => ({ rel: attributeOf(tag, 'rel').toLowerCase(), href: attributeOf(tag, 'href') }));
  const touch = named.filter(({ rel }) => rel.startsWith('apple-touch-icon'));
  const others = named.filter(({ rel }) => rel.split(/\s+/).includes('icon'));
  return [...touch, ...others, { href: '/apple-touch-icon.png' }, { href: '/favicon.ico' }]
    .flatMap(({ href }) => (URL.canParse(href, site) ? [new URL(href, site).href] : []))
    .filter((address) => address.startsWith('https://'));
}

const SKILLS_PAGE = 'https://www.skills.sh/';

/** The Skills skills.sh shows as its most installed, from its front page: its
 *  documented API needs a token, and its robots.txt keeps robots from its
 *  other addresses under /api/. */
export async function mostInstalledSkills(read) {
  const answer = await read(SKILLS_PAGE);
  if (answer.kind === 'unavailable') throw new Error(answer.reason);
  if (answer.status !== 200) throw new Error(`skills.sh answered ${answer.status}`);
  return answer.bytes.toString('utf8');
}
