// `translations.json` as Frontier reads it: languages, each holding the same
// tokens, each token text or the plural forms its language picks between.
// The English texts of `contributions.json` stay there, and every other
// language that names one of them here, as `contributions.…`, names them all.

const PLACE = 'contributions.';
const ENGLISH = 'en';
const NAMED = ['title', 'description'];
const FIELD = ['label', 'description', 'placeholder', 'noneLabel', 'emptyHint'];

// Where contributions.json holds text: its section and part, the texts of
// each entry there, and the member that lists an entry's Fields.
const PARTS = [
  ['', 'dependencies', ['reason']],
  ['surface', 'panels', NAMED, 'fields'], ['surface', 'fileEditors', ['title']], ['surface', 'deckPresets', NAMED], ['surface', 'badges', ['title', 'text', 'description']],
  ['surface', 'modals', ['title']], ['surface', 'actions', NAMED, 'input'], ['surface', 'optionSources', ['title']],
  ['host', 'methods', NAMED], ['host', 'notifier', NAMED],
  ['worker', 'runtime', ['title'], 'options'], ['worker', 'daemon', NAMED], ['worker', 'workloads', NAMED], ['worker', 'speechTranscriber', NAMED], ['worker', 'speechSynthesizer', NAMED],
  ['agents', 'skills', ['title']], ['agents', 'definitions', NAMED], ['agents', 'mcpServers', NAMED, 'fields'],
];
const SINGLE = new Set(['notifier', 'runtime', 'daemon', 'speechTranscriber', 'speechSynthesizer']);

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isWritten = (value) => typeof value === 'string' && value.trim() !== '';
const isForms = (value) => isObject(value) && Object.keys(value).length > 0 && Object.values(value).every((form) => typeof form === 'string');
const keyed = (list, key) => (Array.isArray(list) ? list.filter((entry) => isObject(entry) && typeof entry[key] === 'string' && entry[key] !== '') : []);
const written = (entry, names, at) => names.filter((name) => isWritten(entry[name])).map((name) => `${at}.${name}`);

function targetsIn(node, at) {
  if (!isObject(node)) return [];
  const within = targetsIn(node.content, at);
  if (isWritten(node.target)) return [...within, `${at}.${node.target.trim()}.title`];
  return Array.isArray(node.children) ? [...within, ...node.children.flatMap((child) => targetsIn(child, at))] : within;
}

/** The tokens of every text a contributions.json holds. */
export function contributedTokens(contributions) {
  const tokens = written(contributions, NAMED, 'contributions');
  for (const [section, part, names, fields] of PARTS) {
    const held = (section === '' ? contributions : contributions[section])?.[part];
    const at = `${PLACE}${part}`;
    const entries = SINGLE.has(part) ? (isObject(held) ? [[held, at]] : []) : keyed(held, 'id').map((entry) => [entry, `${at}.${entry.id}`]);
    for (const [entry, place] of entries) {
      tokens.push(...written(entry, names, place));
      if (part === 'deckPresets') tokens.push(...targetsIn(entry.layout, `${place}.targets`));
      for (const field of fields === undefined ? [] : keyed(entry[fields], 'key')) {
        const fieldAt = `${place}.${fields}.${field.key}`;
        tokens.push(...written(field, FIELD, fieldAt));
        for (const choice of keyed(field.choices, 'value')) tokens.push(...written(choice, ['label', 'description'], `${fieldAt}.choices.${choice.value}`));
      }
    }
  }
  return [...new Set(tokens)];
}

function pluralsOf(language) {
  try {
    return Intl.PluralRules.supportedLocalesOf(language).length === 0 ? null : new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  } catch {
    return null;
  }
}

const placedIn = (text) => [...new Set((typeof text === 'string' ? [text] : Object.values(text)).flatMap((form) => [...form.matchAll(/\{([a-z][A-Za-z0-9_]*)\}/g)].map(([, name]) => name)))].sort();

/** What Frontier refuses in a translations.json, the first of it, or null. */
export function translationsProblem(translations, contributions) {
  if (!isObject(translations) || !Object.values(translations).every((texts) => isObject(texts) && Object.values(texts).every((text) => typeof text === 'string' || isForms(text)))) {
    return 'translations.json is not an object of languages, each an object of tokens to text or to plural forms of text';
  }
  const languages = Object.entries(translations);
  const known = contributedTokens(contributions);
  for (const [language, texts] of languages) {
    const held = Object.keys(texts).filter((token) => token.startsWith(PLACE));
    if (language === ENGLISH && held.length > 0) return `translations.json: the token "${held[0]}" is in the language "${ENGLISH}", whose text contributions.json holds itself`;
    const unknown = held.find((token) => !known.includes(token));
    if (unknown !== undefined) return `translations.json: the token "${unknown}" in the language "${language}" names no text of contributions.json`;
    const plural = held.find((token) => typeof texts[token] !== 'string');
    if (plural !== undefined) return `translations.json: the token "${plural}" in the language "${language}" is not text, which every text of contributions.json is`;
    const missing = held.length === 0 ? undefined : known.find((token) => !held.includes(token));
    if (missing !== undefined) return `translations.json: the token "${missing}" is missing from the language "${language}", which holds other texts of contributions.json`;
  }
  const tokens = [...new Set(languages.flatMap(([, texts]) => Object.keys(texts)))].filter((token) => !token.startsWith(PLACE));
  const measure = Object.hasOwn(translations, ENGLISH) ? ENGLISH : languages[0]?.[0];
  for (const [language, texts] of languages) {
    const picked = pluralsOf(language);
    if (picked === null) return `translations.json: the language "${language}" is no language tag`;
    for (const token of tokens) {
      if (!Object.hasOwn(texts, token)) return `translations.json: the token "${token}" is missing from the language "${language}", which other languages have`;
      const text = texts[token];
      const wrong = typeof text === 'string' ? undefined : [...Object.keys(text).filter((form) => !picked.includes(form)), ...picked.filter((form) => !Object.hasOwn(text, form))][0];
      if (wrong !== undefined) return `translations.json: the token "${token}" in the language "${language}" has the wrong plural forms at "${wrong}"; ${language} picks ${picked.join(', ')}`;
      const measured = translations[measure][token];
      if (measured !== undefined && placedIn(text).join() !== placedIn(measured).join()) return `translations.json: the token "${token}" places other values in the language "${language}" than in "${measure}"`;
    }
  }
  return null;
}
