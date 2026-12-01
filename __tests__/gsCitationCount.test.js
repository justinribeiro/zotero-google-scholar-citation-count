const app = require('../src/gscc');
const metrics = require('../src/metrics');
const { createItem } = require('./__data__/helpers');
const doi = '10.1038/nature14539';
const cross = {
  DOI: doi,
  title: ['Deep learning'],
  author: [{ family: 'LeCun' }],
  published: { 'date-parts': [[2015]] },
  'container-title': ['Nature'],
  ISSN: ['0028-0836'],
  'is-referenced-by-count': 21,
  'reference-count': 30,
  publisher: 'Nature',
};
const alex = {
  doi: 'https://doi.org/' + doi,
  cited_by_count: 42,
  open_access: { oa_status: 'green' },
  primary_topic: { display_name: 'ML' },
  primary_location: { source: { display_name: 'Nature', issn: ['0028-0836'] } },
};
const snapshot = {
  year: 2025,
  rows: [
    [
      'Nature',
      '14764687, 00280836',
      'Q1',
      19.713,
      1495,
      'Multidisciplinary (Q1)',
      'United Kingdom',
      'Nature',
    ],
  ],
};
function item(data = {}) {
  const paper = createItem({
    title: 'Deep learning',
    DOI: doi,
    ISSN: '',
    date: '2015',
    publicationTitle: '',
    creators: [],
    extra: 'Original note',
    ...data,
  });
  paper.isRegularItem = () => true;
  paper.isEditable = () => true;
  paper.saveTx = jest.fn(async () => {});
  return paper;
}
function reply(data, status = 200, retry = '') {
  return {
    status,
    responseText: typeof data === 'string' ? data : JSON.stringify(data),
    getResponseHeader: () => retry,
  };
}
function respond(handler) {
  Zotero.HTTP.request = jest.fn(async (method, url) => handler(url));
}
const refresh = (...items) => app.processItems(items);
beforeEach(() => {
  Zotero.Prefs.get = () => undefined;
  Zotero.Prefs.set = jest.fn();
  Zotero.Libraries = { userLibraryID: 1 };
  app.init(snapshot);
  Zotero.HTTP = {};
  Zotero.logError = jest.fn();
  Zotero.Promise = { delay: jest.fn(async () => {}) };
  respond((url) =>
    url.includes('api.crossref.org') ? reply({ message: cross }) : reply(alex),
  );
});
test('DOI-only multi-source lookup saves once, preserves Extra and renders source-specific metrics', async () => {
  const paper = item({ title: '', extra: 'Original note\nGSCC:0000009' });
  expect((await refresh(paper, paper)).stats.updated).toBe(1);
  expect(Zotero.HTTP.request).toHaveBeenCalledTimes(2);
  expect(paper.saveTx).toHaveBeenCalledTimes(1);
  expect(paper.extra).toContain('Original note\nGSCC:0000009\n');
  expect(app.view(paper)).toMatchObject({
    gsccCount: 42,
    source: 'OpenAlex',
    crossref: 21,
    google: 9,
    quartile: 'Q1',
    hIndex: 1495,
    references: 30,
    topic: 'ML',
    oa: 'green',
    sjr: 19.713,
    categories: 'Multidisciplinary (Q1)',
  });
});
test('title search needs one confirmed candidate; respects authors, year, title, ambiguity', async () => {
  const paper = item({ DOI: '', creators: [{ lastName: 'LeCun' }] });
  let candidates = [
    { ...cross, title: ['Other'] },
    { ...cross, published: { 'date-parts': [[2010]] } },
    { ...cross, author: [{ family: 'Other' }] },
    cross,
  ];
  respond((url) =>
    url.includes('crossref')
      ? reply({ message: { items: candidates } })
      : reply(alex),
  );
  expect((await refresh(paper)).stats.updated).toBe(1);
  expect(Zotero.HTTP.request.mock.calls[0][1]).toContain(
    'query.bibliographic=',
  );
  const before = paper.extra;
  candidates = [cross, { ...cross, DOI: '10.1234/other' }];
  expect((await refresh(paper)).stats.missing).toBe(1);
  expect(paper.extra).toBe(before);
  candidates = [cross];
  const journalOnly = item({ DOI: '', publicationTitle: 'Nature' });
  expect((await refresh(journalOnly)).stats.updated).toBe(1);
  expect((await refresh(item({ DOI: '' }))).stats.missing).toBe(1);
});
test('metadata for a different DOI is rejected; item identity changes do not display stale data', async () => {
  const paper = item();
  await refresh(paper);
  paper.DOI = '10.1234/other';
  expect(app.view(paper).gsccCount).toBeUndefined();
  expect((await refresh(paper)).stats.missing).toBe(1);
  expect(paper.saveTx).toHaveBeenCalledTimes(1);
});
test('OpenAlex title fallback can resolve a work with no DOI after Crossref is unavailable', async () => {
  const paper = item({ DOI: '', creators: [{ lastName: 'LeCun' }] });
  const work = {
    ...alex,
    doi: null,
    id: 'https://openalex.org/W123',
    display_name: 'Deep learning',
    publication_year: 2015,
    authorships: [{ author: { display_name: 'Yann LeCun' } }],
  };
  let works = [work];
  respond((url) =>
    url.includes('crossref') ? reply('', 503) : reply({ results: works }),
  );
  expect((await refresh(paper)).stats.partial).toBe(1);
  expect(app.view(paper)).toMatchObject({ openalex: 42, quartile: 'Q1' });
  works = [work, { ...work, id: 'https://openalex.org/W999' }];
  const saved = paper.extra;
  expect((await refresh(paper)).stats.failed).toBe(1);
  expect(paper.extra).toBe(saved);
});
test('offline and ambiguous journals; conflicts must remain blank', async () => {
  const find = metrics.createJournalIndex({
    year: 2025,
    rows: [
      ...snapshot.rows,
      ['Nature', '11112222', 'Q2'],
      ['Other', '33334444', 'Q3'],
    ],
  });
  expect(find({ journal: 'Nature' })).toBeNull();
  expect(find({ issn: '0028-0836 3333-4444' })).toBeNull();
  expect(find({ issn: '0028-0836', journal: 'NA' }).quartile).toBe('Q1');
  expect(find({}, { openalex: { journal: 'Other' } }).quartile).toBe('Q3');
  expect(app.view(item({ ISSN: '1476-4687' })).quartile).toBe('Q1');
  expect(
    (await refresh(item({ title: '', DOI: '', publicationTitle: 'Nature' })))
      .stats.journalOnly,
  ).toBe(1);
  expect((await refresh(item({ title: '', DOI: '' }))).stats.missing).toBe(1);
  expect(Zotero.HTTP.request).not.toHaveBeenCalled();
});
test('429 honors cooldown; a healthy second provider still writes zero as a real count', async () => {
  const paper = item();
  respond((url) =>
    url.includes('crossref')
      ? reply('', 429, '120')
      : reply({ ...alex, cited_by_count: 0 }),
  );
  expect((await refresh(paper)).stats.partial).toBe(1);
  expect(app.view(paper)).toMatchObject({ gsccCount: 0, source: 'OpenAlex' });
  const next = await refresh(paper);
  expect(next.issues.join()).toContain('cooldown');
  expect(Zotero.HTTP.request).toHaveBeenCalledTimes(3);
});
test('missing counts, network failure and malformed reply retain previous values and timestamp', async () => {
  const paper = item();
  await refresh(paper);
  const old = metrics.readArticle(paper.extra, doi);
  respond((url) => {
    if (url.includes('openalex')) throw Error('offline');
    return reply({ message: { ...cross, 'is-referenced-by-count': null } });
  });
  expect((await refresh(paper)).stats.partial).toBe(1);
  expect(metrics.readArticle(paper.extra, doi).crossref.countUpdated).toBe(
    old.crossref.countUpdated,
  );
  const saved = paper.extra;
  respond(() => reply('not-json'));
  expect((await refresh(paper)).stats.failed).toBe(1);
  expect(paper.extra).toBe(saved);
  expect(app.view(paper).gsccCount).toBe(42);
});
test('skip non-writable and child items, roll back rejected save and continue', async () => {
  const bad = item(),
    good = item(),
    readOnly = item(),
    child = item();
  readOnly.isEditable = () => false;
  child.isRegularItem = () => false;
  bad.saveTx.mockRejectedValueOnce(Error('read only'));
  expect((await refresh(bad, good, readOnly, child)).stats).toMatchObject({
    failed: 1,
    updated: 1,
    skipped: 2,
  });
  expect(bad.extra).toBe('Original note');
  expect(app.view(child)).toEqual({});
});
test('queued refresh checks item identity before saving and survives shutdown', async () => {
  const paper = item();
  respond(() => {
    paper.DOI = '10.1234/changed';
    return reply({ message: cross });
  });
  expect((await refresh(paper)).stats.skipped).toBe(1);
  expect(paper.extra).toBe('Original note');
  app.shutdown();
  await refresh(item());
  expect(Zotero.HTTP.request).toHaveBeenCalledTimes(2);
});
test('manual Scholar can succeed; 403 and verification still offer the verification flow', async () => {
  const paper = item({
    title: 'Organizing for innovation in the digitized world',
  });
  const html = require('./__data__/gsResponseHasCitationJuly2023GSUpdate').data;
  respond(() => reply(html));
  const callback = jest.fn();
  expect(
    (await app.processItems([paper], 'scholar', callback)).stats.updated,
  ).toBe(1);
  expect(callback).toHaveBeenCalledWith(1, 1);
  expect(app.view(paper).google).toBe(2468);
  const saved = paper.extra;
  for (const res of [
    reply('', 403),
    reply('<title>Verifying...</title>'),
  ]) {
    app.init(snapshot);
    respond(() => res);
    const report = await app.processItems([paper, item()], 'scholar');
    expect(report.stats).toMatchObject({ failed: 1, skipped: 1 });
    expect(Zotero.HTTP.request).toHaveBeenCalledTimes(1);
    expect(paper.extra).toBe(saved);
  }
  app.init(snapshot);
  respond(() => reply('', 404));
  Zotero.Prefs.get = (key) =>
    key.endsWith('useRandomWait') ? true : undefined;
  expect(
    (await app.processItems([paper, item({ title: '' })], 'scholar')).stats,
  ).toMatchObject({ missing: 1, skipped: 1 });
  expect(Zotero.Promise.delay).toHaveBeenCalled();
});

test('Scholar 429 switches the current and remaining items to the APIs; cooldown skips Scholar on the next click', async () => {
  const legacy = 'GSCC: 0000031 2025-01-01T00:00:00Z 0';
  const paper = item({ extra: legacy });
  let scholarCalls = 0;
  respond((url) => {
    if (url.includes('api.crossref.org')) return reply({ message: cross });
    if (url.includes('api.openalex.org')) return reply({ ...alex, cited_by_count: 0 });
    scholarCalls++;
    return reply('', 429, '120');
  });
  Zotero.Prefs.get = key => key.endsWith('useRandomWait') || undefined;
  const progress = jest.fn();
  const first = await app.processItems([paper, item()], 'scholar', progress);
  expect(first.stats).toMatchObject({ updated: 2, failed: 0, skipped: 0 });
  expect(first.fallback).toEqual({ count: 2 });
  expect(first.verify).toBeUndefined();
  expect(progress.mock.calls).toEqual([[1, 2], [2, 2]]);
  expect(app.view(paper)).toMatchObject({ google: 31, gsccCount: 0, source: 'OpenAlex', crossref: 21 });
  expect(paper.extra).toContain(legacy);
  const second = await app.processItems([item({ title: '' })], 'scholar');
  expect(second.stats.updated).toBe(1);
  expect(second.fallback).toEqual({ count: 1 });
  expect(scholarCalls).toBe(1);
  expect(Zotero.Promise.delay).not.toHaveBeenCalled();

  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 121000);
  try {
    await app.processItems([paper], 'scholar');
    expect(scholarCalls).toBe(2);
  } finally { clock.mockRestore(); }
});

test('unsuccessful fallback keeps the previous count and reports zero retrieved', async () => {
  const before = 'Original note\nGSCC:0000009';
  const paper = item({ extra: before });
  respond(url => url.includes('scholar') ? reply('', 429) : reply('', 404));
  const report = await app.processItems([paper], 'scholar');
  expect(report.stats.missing).toBe(1);
  expect(report.fallback.count).toBe(0);
  expect(paper.extra).toBe(before);
  expect(paper.saveTx).not.toHaveBeenCalled();
});

test('automatic refresh includes old personal items and skips fresh counts, group items and opt-outs', async () => {
  const paper = item({ libraryID: 1 });
  const run = entries => app.processItems(entries, 'auto');
  let enabled = true;
  Zotero.Prefs.get = key => key.endsWith('useAutoCountUpdate') && enabled;
  expect((await run([item({libraryID: 2}), item({libraryID: 1, title: '', DOI: ''})])).stats.skipped).toBe(2);
  expect((await run([paper])).stats.updated).toBe(1);
  expect((await run([paper])).stats.skipped).toBe(1);
  expect(Zotero.HTTP.request).toHaveBeenCalledTimes(2);
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 86400000);
  try {
    expect((await run([paper])).stats.updated).toBe(1);
    enabled = false;
    expect((await run([paper])).stats.skipped).toBe(1);
  } finally { clock.mockRestore(); }
});

test('automatic refresh honors stored provider backoff after restarting and rechecks enablement before saving', async () => {
  const prefs = new Map([['extensions.zotero.gscc.useAutoCountUpdate', true]]);
  Zotero.Prefs.get = key => prefs.get(key);
  Zotero.Prefs.set = (key, value) => prefs.set(key, value);
  respond(() => reply('', 429, '120'));
  const paper = item({libraryID: 1});
  await app.processItems([paper], 'auto');
  const retryAt = app.autoResumeAt();
  expect(retryAt).toBeGreaterThan(Date.now());
  app.init(snapshot);
  expect(app.autoResumeAt()).toBe(retryAt);
  await app.processItems([paper], 'auto');
  expect(Zotero.HTTP.request).toHaveBeenCalledTimes(2);
  prefs.delete('extensions.zotero.gscc.retryAfterOpenAlex');
  app.init(snapshot);
  expect(app.autoResumeAt()).toBe(0);
  respond(() => {
    prefs.set('extensions.zotero.gscc.useAutoCountUpdate', false);
    return reply(alex);
  });
  expect((await app.processItems([paper], 'auto')).stats.skipped).toBe(1);
  expect(paper.saveTx).not.toHaveBeenCalled();
});
