#!/usr/bin/env node
// Builds the popularity lists the Host opens its MCP server and Skill
// directories on, popular/mcp-servers.json and popular/skills.json, from public
// sources, with no token. It takes about an hour, most of it waiting as GitHub
// and npm ask it to.
//
//   node bin/popular.mjs --root <registry checkout> [--only mcp-servers|skills] [--at <ISO-8601 UTC>] [--cache <directory>] [--print <count>]
//
// Each list is written only once it is whole: a source that fails leaves that
// list as it was, says why, and ends the run with 1. --cache keeps what was
// read for a day, so a run started again goes on from there. --print says the
// first of the ranking, to look at.
import { parseArgs } from 'node:util';
import { isRegistryRoot } from '../lib/record.mjs';
import { logoOf, npmPackages, packagesWorthAsking, pypiPackages, ranked, repositoriesToAsk, shortlist, skillsIn, writeServers, writeSkills } from '../lib/popular.mjs';
import { drawable, githubRepositories, listedServers, mostInstalledSkills, npmDownloads, pacedReader, pypiDownloads, siteIcons } from '../lib/popular-sources.mjs';

const { values } = parseArgs({ options: { root: { type: 'string' }, only: { type: 'string', default: '' }, at: { type: 'string' }, cache: { type: 'string', default: '' }, print: { type: 'string', default: '0' } } });
if (!values.root) { console.error('--root is needed'); process.exit(2); }
if (!isRegistryRoot(values.root)) { console.error(`${values.root} holds no Registry (no index.json and blocklist.json)`); process.exit(2); }
if (!['', 'mcp-servers', 'skills'].includes(values.only)) { console.error('--only is mcp-servers or skills'); process.exit(2); }
const builtAt = values.at ?? new Date().toISOString();
const reader = (everyMs) => pacedReader({ everyMs, cache: values.cache });
const say = (words) => console.log(`${new Date().toISOString()} ${words}`);

async function mcpServers() {
  const servers = await listedServers(reader(100));
  say(`the MCP Registry lists ${servers.length} active servers`);
  const asked = repositoriesToAsk(servers);
  const repositories = await githubRepositories(reader(6_500), asked);
  say(`GitHub told of ${repositories.size} of ${asked.length} repositories`);
  const worth = packagesWorthAsking(servers, repositories);
  const npmNames = npmPackages(servers);
  const npm = await npmDownloads({ search: reader(2_000), downloads: reader(1_000) }, npmNames, (name) => worth.has(name));
  say(`npm told of ${npm.size} of ${npmNames.length} packages`);
  const pypiNames = pypiPackages(servers);
  const pypi = await pypiDownloads(reader(0), pypiNames);
  say(`PyPI's counts hold ${pypi.size} of ${pypiNames.length} packages`);
  const images = pacedReader({ everyMs: 100, attempts: 2, cache: values.cache });
  const entries = [];
  for (const entry of shortlist(ranked(servers, { npm, pypi, repositories }))) {
    entries.push({ ...entry, icon: await logoOf(entry, (site) => siteIcons(images, site), (address) => drawable(images, address)) });
  }
  say(`${entries.length} servers are listed, ${entries.filter(({ icon }) => icon === '').length} with no logo to be found`);
  for (const [at, { server, score, downloads, stars, icon }] of entries.slice(0, Number(values.print)).entries()) {
    console.log([at + 1, score.toFixed(2), downloads, stars, server.name, server.title ?? '', icon].join('\t'));
  }
  writeServers(values.root, entries, builtAt);
}

async function skills() {
  const found = skillsIn(await mostInstalledSkills(reader(0)));
  writeSkills(values.root, found, builtAt);
  say(`${found.length} Skills are listed`);
}

let failed = false;
for (const [name, build] of [['skills', skills], ['mcp-servers', mcpServers]]) {
  if (values.only !== '' && values.only !== name) continue;
  try {
    await build();
  } catch (failure) {
    failed = true;
    console.error(`the list of ${name} was not built: ${failure.message}`);
  }
}
process.exit(failed ? 1 : 0);
