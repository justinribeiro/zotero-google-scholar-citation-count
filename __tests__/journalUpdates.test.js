const updates = require('../src/journalUpdates');
const engine = require('../src/gscc');
const { createItem } = require('./__data__/helpers');

const header =
  'Type;Title;Issn;SJR Best Quartile;SJR;H index;Categories;Country;Publisher;Total Docs. (2025)';
const csv =
  header +
  '\r\njournal;"Energy Advances";27531457;Q1;1,2;10;"Energy (Q1); Engineering (Q2)";UK;"RSC";42\r\n';
const old = {
  year: 2024,
  rows: [
    ['Energy Advances', '27531457', 'Q2', 1, 8, 'Energy (Q2)', 'UK', 'RSC'],
  ],
};
const week = 7 * 86400000;
let prefs, stop, paper;
beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-01T00:00:00Z') });
  prefs = new Map();
  Zotero.Prefs = {
    get: (k) => prefs.get(k),
    set: (k, v) => prefs.set(k, v),
    clear: (k) => prefs.delete(k),
  };
  global.PathUtils = {
    profileDir: '/profile',
    join: (...parts) => parts.join('/'),
  };
  global.IOUtils = {
    exists: jest.fn(async () => false),
    writeJSON: jest.fn(),
    readJSON: jest.fn(),
  };
  Zotero.HTTP = { request: jest.fn() };
  Zotero.debug = jest.fn();
  paper = createItem({
    ISSN: '2753-1457',
    title: 'Existing paper',
    date: '2023',
    extra: '',
    creators: [],
  });
  paper.isRegularItem = () => true;
  engine.init(old);
});
afterEach(() => {
  stop?.();
  jest.useRealTimers();
});

test('refreshes the same item after a new edition and loads the cached edition on restart', async () => {
  const http = Zotero.HTTP.request;
  http
    .mockResolvedValueOnce({ status: 206, responseText: header + '\r\n' })
    .mockResolvedValueOnce({ status: 200, responseText: csv });
  expect(engine.view(paper)).toMatchObject({ quartile: 'Q2', year: 2024 });
  stop = updates.start(2024, 1, engine.setJournals);
  await jest.advanceTimersByTimeAsync(3000);
  expect(engine.view(paper)).toMatchObject({ quartile: 'Q1', year: 2025 });
  const [path, stored, options] = IOUtils.writeJSON.mock.calls[0];
  expect(options.tmpPath).toBe(path + '.tmp');
  IOUtils.exists.mockResolvedValue(true);
  IOUtils.readJSON.mockResolvedValue(stored);
  expect(await updates.load(old)).toEqual(stored);
  expect(await updates.load({ ...old, year: 2026 })).toMatchObject({
    year: 2026,
  });
  stop();
  stop = updates.start(2025, 1, engine.setJournals);
  await jest.advanceTimersByTimeAsync(week - 1);
  expect(http).toHaveBeenCalledTimes(2);
  http.mockResolvedValueOnce({ status: 206, responseText: header + '\n' });
  await jest.advanceTimersByTimeAsync(1);
  expect(IOUtils.writeJSON).toHaveBeenCalledTimes(1);
});

test('handles official export failure by checking the annual mirror and verifying the download', async () => {
  const listing = {
    responseText: JSON.stringify([
      { type: 'file', name: 'scimagojr 2024 (1).csv' },
      {
        type: 'file',
        name: 'scimagojr 2025.csv',
        size: new TextEncoder().encode(csv).length,
      },
    ]),
  };
  const http = Zotero.HTTP.request;
  http
    .mockRejectedValueOnce(new Error('403'))
    .mockResolvedValueOnce(listing)
    .mockResolvedValueOnce({ status: 200, responseText: csv });
  stop = updates.start(2024, 1, engine.setJournals);
  await jest.advanceTimersByTimeAsync(3000);
  expect(http.mock.calls[2][1]).toMatch(/scimagojr%202025\.csv$/);
  expect(engine.view(paper).quartile).toBe('Q1');
});

test('a bad response or cache preserves the old table and retries; stopping cancels a pending update', async () => {
  const http = Zotero.HTTP.request;
  IOUtils.exists.mockResolvedValue(true);
  IOUtils.readJSON.mockResolvedValue({ year: 2025, rows: [] });
  expect(await updates.load(old)).toBe(old);
  http
    .mockResolvedValueOnce({ status: 200, responseText: '<html>error</html>' })
    .mockRejectedValueOnce(new Error('offline'));
  stop = updates.start(2024, 1, engine.setJournals);
  await jest.advanceTimersByTimeAsync(3000);
  expect(engine.view(paper).quartile).toBe('Q2');
  let finish;
  http.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await jest.advanceTimersByTimeAsync(86400000);
  stop();
  finish({ status: 200, responseText: csv });
  await jest.advanceTimersByTimeAsync(0);
  expect(IOUtils.writeJSON).not.toHaveBeenCalled();
});

test('invalid, truncated, filtered or mislabeled exports are rejected', () => {
  const parse = (text, minimum = 1) => updates.parseExport(text, 2025, minimum);
  expect(() => parse(csv.replace('2025', '2024'))).toThrow();
  expect(() => parse(csv.replace('Country', 'Region'))).toThrow();
  expect(() => parse(csv.replace(';42\r\n', ''))).toThrow();
  expect(() => parse(csv.replace('1,2', 'unknown'))).toThrow();
  expect(() => parse(csv, 5)).toThrow();
  expect(parse(csv.replace('Q1;1,2', 'Q3;1,2')).rows[0][2]).toBe('Q3');
  expect(parse(csv.replace('RSC', 'A ""B;C""\nD')).rows[0][7]).toBe(
    'A "B;C"\nD',
  );
});
