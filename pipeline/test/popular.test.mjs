import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MCP_SERVERS, SKILLS, logoOf, packagesWorthAsking, provesRepository, ranked, readList, repositoriesToAsk, shortlist, skillsIn, writeServers, writeSkills } from '../lib/popular.mjs';
import { askedWait, drawable, githubRepositories, listedServers, npmDownloads, pacedReader, pypiDownloads, siteIcons } from '../lib/popular-sources.mjs';

const server = (name, { npm = [], pypi = [], repository = '', icons = [] } = {}) => ({
  name, repository: { url: repository }, icons,
  packages: [...npm.map((identifier) => ({ registryType: 'npm', identifier })), ...pypi.map((identifier) => ({ registryType: 'pypi', identifier }))],
});
const repo = (owner, name, stars, homepage = '') => [`${owner}/${name}`.toLowerCase(), { owner, name, stars, homepage }];
const counts = ({ npm = [], pypi = [], repositories = [] }) => ({ npm: new Map(npm), pypi: new Map(pypi), repositories: new Map(repositories) });
const named = (ranking) => ranking.map((one) => one.server.name);
const answering = (answers) => async (address) => {
  const found = Object.entries(answers).find(([start]) => address.startsWith(start))?.[1];
  if (found === undefined) return { kind: 'read', status: 404, type: '', bytes: Buffer.alloc(0) };
  const body = typeof found === 'function' ? found(address) : found;
  return { kind: 'read', status: 200, type: body.type ?? 'application/json', bytes: Buffer.from(body.bytes ?? JSON.stringify(body)) };
};

test('a repository or package that holds far more than its MCP server does not win by its count', () => {
  const servers = [
    server('io.github.big/framework', { repository: 'https://github.com/big/framework', npm: ['framework'] }),
    server('io.github.small/notes-mcp', { repository: 'https://github.com/small/notes-mcp' }),
  ];
  const ranking = ranked(servers, counts({ npm: [['framework', 100_000]], repositories: [repo('big', 'framework', 90_000), repo('small', 'notes-mcp', 2_000)] }));
  assert.deepEqual(named(ranking), ['io.github.small/notes-mcp', 'io.github.big/framework']);
  assert.deepEqual(ranking.map(({ downloads, stars }) => [downloads, stars]), [[0, 2_000], [1_000, 900]]);
});

test('the larger of the two counts is the score, and what several servers name is shared among them', () => {
  const both = server('io.github.a/one-mcp', { npm: ['one-mcp'], repository: 'https://github.com/a/one-mcp' });
  const [scored] = ranked([both], counts({ npm: [['one-mcp', 999]], repositories: [repo('a', 'one-mcp', 10)] }));
  assert.equal(scored.score, 3);
  const twins = [server('io.github.a/x', { npm: ['shared-mcp'] }), server('io.github.a/y', { npm: ['shared-mcp'] })];
  assert.deepEqual(ranked(twins, counts({ npm: [['shared-mcp', 100]] })).map(({ downloads }) => downloads), [50, 50]);
});

test('stars count only where the server\'s name proves the repository is its publisher\'s', () => {
  const [, theirs] = repo('acme', 'mcp', 5_000, 'https://docs.acme.dev/start');
  assert.equal(provesRepository('io.github.Acme/mcp', theirs), true);
  assert.equal(provesRepository('io.github.mallory/mcp', theirs), false);
  assert.equal(provesRepository('dev.acme/mcp', theirs), true);
  assert.equal(provesRepository('dev.notacme/mcp', theirs), false);
  assert.equal(provesRepository('app.vercel/mcp', { ...theirs, homepage: 'https://acme.vercel.app' }), false, 'a domain anybody has a site under proves nothing');
  const borrowed = server('io.github.mallory/mcp', { repository: 'https://github.com/acme/mcp' });
  assert.deepEqual(ranked([borrowed], counts({ repositories: [['acme/mcp', theirs]] })), []);
  assert.deepEqual(repositoriesToAsk([borrowed, server('dev.acme/mcp', { repository: 'https://github.com/Acme/mcp.git' })]), ['acme/mcp']);
});

test('a publisher has at most five servers on the list', () => {
  const servers = Array.from({ length: 8 }, (_, at) => server(`io.github.a/s${at}`, { npm: [`mcp-${at}`] })).concat(server('io.github.b/s', { npm: ['mcp-b'] }));
  const ranking = ranked(servers, counts({ npm: [...Array.from({ length: 8 }, (_, at) => [`mcp-${at}`, 1_000 - at]), ['mcp-b', 1]] }));
  assert.deepEqual(named(shortlist(ranking)), ['s0', 's1', 's2', 's3', 's4'].map((name) => `io.github.a/${name}`).concat('io.github.b/s'));
  assert.equal(shortlist(ranking, 3).length, 3);
});

test('a logo is the one the MCP Registry names, else the proven account\'s, else the site\'s own, and only one that answers an image', async () => {
  const drawn = (...good) => async (address) => good.includes(address);
  const icons = [{ src: 'http://plain.example/a.png' }, { src: 'https://acme.dev/dark.png', theme: 'dark' }, { src: 'https://acme.dev/logo.png' }];
  const entry = { server: server('dev.acme/mcp', { icons }), repository: repo('acme', 'mcp', 1)[1] };
  const site = async (address) => { assert.equal(address, 'https://acme.dev/'); return ['https://acme.dev/touch.png']; };
  assert.equal(await logoOf(entry, site, drawn('https://acme.dev/logo.png', 'https://acme.dev/dark.png')), 'https://acme.dev/logo.png');
  assert.equal(await logoOf(entry, site, drawn('https://github.com/acme.png?size=128')), 'https://github.com/acme.png?size=128');
  assert.equal(await logoOf(entry, site, drawn('https://acme.dev/touch.png')), 'https://acme.dev/touch.png');
  assert.equal(await logoOf(entry, site, drawn()), '');
  const read = answering({ 'https://acme.dev/a': { type: 'image/png', bytes: 'x' }, 'https://acme.dev/b': { type: 'text/html', bytes: 'x' }, 'https://acme.dev/c': { type: 'image/png', bytes: 'x'.repeat(300 * 1024) } });
  assert.deepEqual(await Promise.all(['a', 'b', 'c', 'd'].map((name) => drawable(read, `https://acme.dev/${name}`))), [true, false, false, false]);
  const page = answering({ 'https://acme.dev/': { type: 'text/html', bytes: '<link rel="icon" href="/i.svg"><link rel=apple-touch-icon href="t.png"><link rel="icon" href="http://x.example/i.png">' } });
  assert.deepEqual(await siteIcons(page, 'https://acme.dev/'), ['https://acme.dev/t.png', 'https://acme.dev/i.svg', 'https://acme.dev/apple-touch-icon.png', 'https://acme.dev/favicon.ico']);
});

test('skills.sh\'s front page is read for its Skills from GitHub, the most installed first, and a page without them is an error', () => {
  const page = (value) => `<script>self.__next_f.push(${JSON.stringify([1, value])})</script>`;
  const skills = [{ source: 'a/b', skillId: 'x', installs: 1 }, { source: 'a/b', skillId: 'y ] "', installs: 5 }, { source: 'site.example', skillId: 'z', installs: 9 }];
  const text = `0:{"initialSkills":${JSON.stringify(skills)},"more":[]}`;
  assert.deepEqual(skillsIn(page(text.slice(0, 40)) + page(text.slice(40))), [{ repository: 'a/b', name: 'y ] "', installs: 5 }, { repository: 'a/b', name: 'x', installs: 1 }]);
  assert.throws(() => skillsIn('<html></html>'), /holds no list of Skills/);
});

test('a list too short, or under half the one before it, is refused and the one before stays', () => {
  const root = mkdtempSync(join(tmpdir(), 'popular-'));
  try {
    const servers = (count) => Array.from({ length: count }, (_, at) => ({ server: server(`io.github.a/s${at}`), icon: '' }));
    const skills = (count) => Array.from({ length: count }, (_, at) => ({ repository: 'a/b', name: `s${at}`, installs: 1 }));
    assert.throws(() => writeServers(root, servers(99), 'now'), /only 99 were found/);
    writeServers(root, servers(300), 'first');
    assert.throws(() => writeServers(root, servers(140), 'second'), /only 140 were found, where the list before holds 300/);
    assert.equal(readList(root, MCP_SERVERS).builtAt, 'first');
    writeSkills(root, skills(500), 'first');
    assert.throws(() => writeSkills(root, skills(200), 'second'), /only 200/);
    writeSkills(root, skills(400), 'third');
    assert.deepEqual([readList(root, SKILLS).builtAt, readList(root, SKILLS).skills.length], ['third', 400]);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('a source is asked no sooner than its pace, waits as long as a refusal says, and fails with its reason when it never answers', async () => {
  let clock = 0;
  const waits = [];
  const answers = [new Response('', { status: 429, headers: { 'retry-after': '7' } }), new Response('ok'), new Response('ok')];
  const read = pacedReader({ everyMs: 1_000, fetch: async (_, init) => { assert.equal(init.headers.Authorization, undefined); return answers.shift(); }, wait: async (ms) => { waits.push(ms); clock += ms; }, now: () => clock });
  clock = 5_000;
  await Promise.all([read('https://a.example/1'), read('https://a.example/2')]);
  assert.deepEqual(waits, [0, 7_000, 0, 1_000]);
  assert.equal(askedWait(new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '20' }), 5_000), 15_000);
  const refused = await pacedReader({ everyMs: 0, fetch: async () => new Response('', { status: 503 }), wait: async () => {}, now: () => 0 })('https://a.example/3');
  assert.deepEqual(refused, { kind: 'unavailable', reason: 'a.example could not be read: it answered 503' });
});

test('the sources are read as they answer: active servers over every page, packages asked for in bulk or only where worth it, repositories by search', async () => {
  const official = (status) => ({ 'io.modelcontextprotocol.registry/official': { status } });
  const pages = { '': { servers: [{ server: server('a/one'), _meta: official('active') }, { server: server('a/gone'), _meta: official('deleted') }], metadata: { nextCursor: 'n' } }, n: { servers: [{ server: server('a/two'), _meta: official('active') }], metadata: {} } };
  assert.deepEqual((await listedServers(answering({ 'https://registry.modelcontextprotocol.io/': (address) => pages[new URL(address).searchParams.get('cursor') ?? ''] }))).map(({ name }) => name), ['a/one', 'a/two']);
  const asked = [];
  const downloads = async (address) => { asked.push(address.split('last-week/')[1]); return answering({ 'https://api.npmjs.org/': address.includes('@') ? { downloads: 5 } : { 'x-mcp': { downloads: 9 }, 'y-mcp': null } })(address); };
  const search = answering({ 'https://registry.npmjs.org/': { objects: [{ package: { name: '@a/found' }, downloads: { weekly: 7 } }] } });
  const weekly = await npmDownloads({ search, downloads }, ['x-mcp', 'y-mcp', '@a/found', '@a/worth', '@a/other'], (name) => name === '@a/worth');
  assert.deepEqual([[...weekly], asked], [[['x-mcp', 9], ['@a/found', 7], ['@a/worth', 5]], ['x-mcp,y-mcp', '@a/worth']]);
  const pypi = await pypiDownloads(answering({ 'https://hugovk.dev/': { rows: [{ project: 'Big_MCP', download_count: 300 }] } }), ['big-mcp', 'none']);
  assert.deepEqual([...pypi], [['big-mcp', 70]]);
  const found = await githubRepositories(answering({ 'https://api.github.com/search/repositories': { items: [{ full_name: 'Acme/MCP', name: 'MCP', owner: { login: 'Acme' }, stargazers_count: 60 }] } }), ['acme/mcp']);
  assert.equal(found.get('acme/mcp').stars, 60);
  assert.deepEqual([...packagesWorthAsking([server('io.github.acme/mcp', { npm: ['@acme/mcp'], repository: 'https://github.com/acme/mcp' }), server('io.github.b/mcp', { npm: ['@b/mcp'] })], found)], ['@acme/mcp']);
});
