'use strict';

// The cursor is a local item ID. Each page is read after the preceding page
// finishes, so a large library never has to be loaded into memory at startup.
var BackgroundUpdates = {
  start(engine) {
    const prefix = 'extensions.zotero.gscc.';
    const setting = prefix + 'useAutoCountUpdate';
    const checkpoint = prefix + 'backgroundScan';
    const day = 86400000;
    const pageSize = 10;
    const state = { cursor: 0, nextSweep: 0 };
    try {
      const saved = JSON.parse(Zotero.Prefs.get(checkpoint, true) || '{}');
      for (const key of Object.keys(state)) {
        if (Number.isSafeInteger(saved[key]) && saved[key] >= 0)
          state[key] = saved[key];
      }
    } catch {
      /* An unreadable checkpoint starts a fresh scan. */
    }

    let active = true;
    let busy = false;
    let wakeRequested = false;
    let timer;
    let scheduledAt = Infinity;
    const enabled = () => active && Zotero.Prefs.get(setting, true);
    const persist = () =>
      Zotero.Prefs.set(checkpoint, JSON.stringify(state), true);

    async function scan() {
      const backoff = engine.autoResumeAt() - Date.now();
      if (backoff > 0) return backoff;
      if (state.nextSweep && state.nextSweep <= Date.now()) {
        state.cursor = state.nextSweep = 0;
        persist();
      }
      const ids = await Zotero.DB.columnQueryAsync(
        'SELECT itemID FROM items WHERE libraryID=? AND itemID>? ' +
          'AND itemTypeID NOT IN (?, ?, ?) AND itemID NOT IN (SELECT itemID FROM deletedItems) ' +
          'ORDER BY itemID LIMIT ?',
        [
          Zotero.Libraries.userLibraryID,
          state.cursor,
          Zotero.ItemTypes.getID('attachment'),
          Zotero.ItemTypes.getID('note'),
          Zotero.ItemTypes.getID('annotation'),
          pageSize,
        ],
      );
      if (!enabled()) return 0;
      const page = ids.length ? await Zotero.Items.getAsync(ids) : [];
      await Zotero.Items.loadDataTypes(page, ['itemData', 'creators']);
      const byID = new Map(page.map((item) => [item.id, item]));
      for (const id of ids) {
        if (!enabled()) return 0;
        const item = byID.get(id);
        if (item) await engine.processItems([item], 'auto');
        if (!enabled()) return 0;
        const wait = engine.autoResumeAt() - Date.now();
        // Leave the interrupted item pending until one of the two sources is available.
        if (wait > 0) return wait;
        state.cursor = id;
        persist();
      }
      if (!enabled()) return 0;
      if (ids.length === pageSize) return 5000;
      if (!state.nextSweep) {
        state.nextSweep = Date.now() + day;
        persist();
      }
      return state.nextSweep - Date.now();
    }

    function cancelTimer() {
      clearTimeout(timer);
      timer = undefined;
      scheduledAt = Infinity;
    }

    function schedule(delay) {
      if (!enabled()) return;
      delay = Math.max(0, Math.min(delay, day));
      if (Date.now() + delay >= scheduledAt) return;
      cancelTimer();
      scheduledAt = Date.now() + delay;
      timer = setTimeout(tick, delay);
    }

    async function tick() {
      cancelTimer();
      if (!enabled()) return;
      busy = true;
      wakeRequested = false;
      let delay = 60000;
      try {
        delay = await scan();
      } catch (error) {
        Zotero.logError(error);
      } finally {
        busy = false;
        schedule(wakeRequested ? Math.min(delay, 3000) : delay);
      }
    }

    function wake() {
      if (!enabled()) cancelTimer();
      else if (busy) wakeRequested = true;
      else schedule(3000);
    }
    const prefObserver = Zotero.Prefs.registerObserver(setting, wake, true);
    const notifier = Zotero.Notifier.registerObserver(
      {
        notify(event, type) {
          if (event === 'add' && type === 'item') wake();
        },
      },
      ['item'],
    );
    wake();
    return function stop() {
      active = false;
      cancelTimer();
      Zotero.Prefs.unregisterObserver(prefObserver);
      Zotero.Notifier.unregisterObserver(notifier);
    };
  },
};
if (typeof module !== 'undefined') module.exports = BackgroundUpdates;
