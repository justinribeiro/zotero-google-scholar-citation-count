const Scholar = require('../src/scholar');
const metrics = require('../src/metrics');
const { createItem } = require('./__data__/helpers');
const fixture = (name) => require('./__data__/gsResponse' + name).data;
const parse = (html, title) => Scholar.parse(html, title, metrics.normalize);
const title = 'Organizing for innovation in the digitized world';

test.each([
  'HasCitationJuly2023GSUpdate',
  'HasCitationJuly2023GSUpdateAltSearchCase',
])('%s returns 2468 for the matched work', (name) => {
  expect(parse(fixture(name), title)).toEqual({ count: 2468 });
});
test('old Scholar response and verification page', () => {
  expect(
    parse(
      fixture('HasCitation'),
      'Bridging research and practice: models for dissemination and implementation research',
    ),
  ).toEqual({ count: 1028 });
  expect(parse(fixture('HasRecaptcha'), title)).toEqual({ blocked: true });
  expect(parse('<title>Verifying...</title>', title)).toEqual({
    blocked: true,
  });
});
test('unrecognized, ambiguous and unrelated results do not become zero', () => {
  for (const name of ['NoCitation', 'HasPaperNoCitations', 'HasCitation'])
    expect(parse(fixture(name), title)).toEqual({});
  const row =
    '<div class="gs_r"><h3 class="gs_rt">Title</h3><a href="/scholar?cites=12">引用次数：2,468</a></div>';
  expect(parse(row, 'Title')).toEqual({ count: 2468 });
  expect(parse(row + row, 'Title')).toEqual({});
  expect(parse(row.replace('2,468', '未知'), 'Title')).toEqual({});
  expect(parse(row.replace('cites=12', 'cluster=12'), 'Title')).toEqual({});
});
test('Scholar query uses complete title, preference values and encoded author', () => {
  const item = createItem({
    title: '<i>Health</i> & Safety #2',
    date: '2019',
    creators: [{ lastName: 'O’Brien & Co' }],
  });
  const info = metrics.fields(item);
  const opts = { useSearchAuthorsMatch: true, useDateRangeMatch: true };
  let url = new URL(Scholar.query(info, item, (k) => opts[k]));
  expect(url.searchParams.get('q')).toBe('"Health & Safety #2"');
  expect(url.searchParams.get('as_sauthors')).toBe('O’Brien & Co');
  expect(url.searchParams.get('as_ylo')).toBe('2017');
  expect(url.searchParams.get('as_yhi')).toBe('2021');
  opts.useSearchTitleFuzzyMatch = true;
  expect(
    new URL(Scholar.query(info, item, (k) => opts[k])).searchParams.get('q'),
  ).toBe(info.title);
  expect(() => Scholar.query(info, item, () => 'file:///tmp')).toThrow();
});
test('legacy Extra variants retain their counts; missing data is blank', () => {
  for (const example of require('./__data__/extraFieldExtractorData')) {
    const got = metrics.legacy(example.string);
    expect(got.count ?? 0).toBe(example.expectedResult.citationCount);
  }
  expect(metrics.legacy('GSCC: NoCitationData')).toEqual({});
  const when = '2026-12-01T00:00:00.000Z';
  expect(
    Scholar.withCount('custom\nGSCC: 0000001\nDOI: 10.1/x', 4, '2025', when),
  ).toMatch(/^custom\nGSCC: 0000004 .*?\nDOI: 10.1\/x$/);
  expect(Scholar.withCount('', 0, '', when)).toContain('GSCC: 0000000');
});
