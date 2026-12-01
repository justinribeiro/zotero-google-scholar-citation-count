const background = require('../src/background');

const setting = 'extensions.zotero.gscc.useAutoCountUpdate';
let prefs, rows, notify, changed, engine, stop;
const advance = (ms) => jest.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  jest.useFakeTimers();
  prefs = new Map([[setting, true]]);
  rows = Array.from({ length: 23 }, (_, i) => i + 1);
  Zotero.Libraries = { userLibraryID: 1 };
  Zotero.Prefs = {
    get: (k) => prefs.get(k),
    set: (k, v) => prefs.set(k, v),
    registerObserver: (k, fn) => {
      changed = fn;
      return 'pref';
    },
    unregisterObserver: jest.fn(),
  };
  Zotero.Notifier = {
    registerObserver: (observer) => {
      notify = observer.notify;
      return 'notifier';
    },
    unregisterObserver: jest.fn(),
  };
  Zotero.ItemTypes = {
    getID: (name) => ({ attachment: 1, note: 2, annotation: 3 })[name],
  };
  Zotero.Items = {
    getAsync: async (ids) => ids.map((id) => ({ id })).reverse(),
    loadDataTypes: jest.fn(async () => {}),
  };
  Zotero.DB = {
    columnQueryAsync: jest.fn(async (_sql, [lib, cursor, ...rest]) =>
      rows.filter((id) => id > cursor).slice(0, rest.at(-1)),
    ),
  };
  Zotero.logError = jest.fn();
  engine = { autoResumeAt: () => 0, processItems: jest.fn(async () => {}) };
  stop = background.start(engine);
});
afterEach(() => {
  stop();
  jest.useRealTimers();
});

test('bounded startup pages resume after restart, new additions wake the idle scanner, and daily sweeps revisit old IDs', async () => {
  await advance(3000);
  expect(engine.processItems).toHaveBeenCalledTimes(10);
  expect(engine.processItems).toHaveBeenLastCalledWith([{ id: 10 }], 'auto');
  stop();
  stop = background.start(engine);
  await advance(3000);
  expect(engine.processItems).toHaveBeenNthCalledWith(11, [{ id: 11 }], 'auto');
  await advance(5000);
  expect(engine.processItems).toHaveBeenCalledTimes(23);
  stop();
  stop = background.start(engine);
  await advance(3000);
  expect(engine.processItems).toHaveBeenCalledTimes(23);
  rows.push(24, 25);
  notify('modify', 'item', [1]);
  await advance(3000);
  expect(engine.processItems).toHaveBeenCalledTimes(23);
  notify('add', 'item', [24, 25]);
  notify('add', 'item', [24]);
  await advance(3000);
  expect(engine.processItems).toHaveBeenCalledTimes(25);
  await advance(86400000);
  expect(engine.processItems).toHaveBeenNthCalledWith(26, [{ id: 1 }], 'auto');
});

test('on rate limits keep the failed cursor pending and wait even when more items are added', async () => {
  let until = 0;
  engine.autoResumeAt = () => until;
  engine.processItems.mockImplementation(async ([item]) => {
    if (item.id === 2 && !until) until = Date.now() + 30000;
  });
  await advance(3000);
  expect(engine.processItems).toHaveBeenCalledTimes(2);
  notify('add', 'item', [30]);
  await advance(29000);
  expect(engine.processItems).toHaveBeenCalledTimes(2);
  await advance(1000);
  expect(engine.processItems).toHaveBeenNthCalledWith(3, [{ id: 2 }], 'auto');
});

test('disabled settings do no work; a scan error is retried and shutdown removes observers', async () => {
  prefs.set(setting, false);
  changed();
  await advance(30000);
  expect(Zotero.DB.columnQueryAsync).not.toHaveBeenCalled();
  prefs.set(setting, true);
  changed();
  Zotero.DB.columnQueryAsync.mockRejectedValueOnce(new Error('busy'));
  await advance(3000);
  expect(Zotero.logError).toHaveBeenCalledTimes(1);
  await advance(60000);
  expect(engine.processItems).toHaveBeenCalledTimes(10);
  stop();
  await advance(60000);
  expect(engine.processItems).toHaveBeenCalledTimes(10);
  expect(Zotero.Notifier.unregisterObserver).toHaveBeenCalledWith('notifier');
  expect(Zotero.Prefs.unregisterObserver).toHaveBeenCalledWith('pref');
});
