'use strict';

let plugin;
let engineReady;
let rankYear;
let registration;
let active = false;
let stopBackground;
let stopJournalUpdates;
const sectionRefreshers = new Map();
const menus = [];
const columns = [];
let section;
const columnFields = {
  gsccCount: 'count',
  quartile: 'journal-quartile',
};

function install() {}
function uninstall() {}

async function showUpdate(
  items,
  mode = 'metrics',
  win = Zotero.getMainWindow(),
) {
  if (!active || !items.length || !win) return;
  const progress = new Zotero.ProgressWindow({ window: win });
  const label = await win.document.l10n.formatValue('gscc-working');
  progress.changeHeadline(label);
  progress.show();
  try {
    const { stats, issues, fallback, verify } = await GSCC.processItems(
      items,
      mode,
      (done, total) => {
        if (active) progress.changeHeadline(label + ' ' + done + '/' + total);
      },
    );
    if (!active) return;
    progress.changeHeadline(
      await win.document.l10n.formatValue('gscc-finished'),
    );
    progress.addDescription(
      await win.document.l10n.formatValue('gscc-summary', stats),
    );
    if (fallback) {
      progress.addDescription(
        await win.document.l10n.formatValue('gscc-scholar-fallback', fallback),
      );
    }
    if (issues.length) {
      if (fallback) Zotero.debug('[Research Metrics] ' + issues.join(' · '));
      else progress.addDescription(issues.join(' · '));
    }
    if (
      verify &&
      win.confirm(await win.document.l10n.formatValue('gscc-verify'))
    )
      Zotero.openInViewer(verify);
  } catch (error) {
    Zotero.logError(error);
    progress.changeHeadline(await win.document.l10n.formatValue('gscc-error'));
  } finally {
    progress.startCloseTimer(9000);
  }
}

function collectionItems(rows) {
  const collections = rows
    .filter((row) => row.isCollection())
    .map((row) => row.ref);
  const seen = new Set();
  const items = new Set();
  while (collections.length) {
    const collection = collections.pop();
    if (seen.has(collection.id)) continue;
    seen.add(collection.id);
    for (const item of collection.getChildItems()) items.add(item);
    collections.push(...collection.getChildCollections());
  }
  return [...items];
}

function renderDetails({ body, item, doc }) {
  const data = GSCC.view(item);
  body.replaceChildren();
  const fields = {
    source: 'source',
    journal: 'journal',
    quartile: 'quartile',
    sjr: 'sjr',
    hIndex: 'h-index',
    categories: 'categories',
    publisher: 'publisher',
    country: 'country',
    openalex: 'openalex',
    crossref: 'crossref',
    google: 'google',
    gsccRelevanceScore: 'relevance',
    references: 'references',
    oa: 'oa',
    topic: 'topic',
    doi: 'doi',
  };
  const html = (tag) =>
    doc.createElementNS('http://www.w3.org/1999/xhtml', tag);
  const list = html('dl');
  list.style.cssText =
    'display:grid;grid-template-columns:auto 1fr;gap:.4em .8em;margin:.4em 0;overflow-wrap:anywhere';
  for (const [field, label] of Object.entries(fields)) {
    if (data[field] == null || data[field] === '') continue;
    const term = html('dt');
    term.style.fontWeight = '600';
    doc.l10n.setAttributes(term, 'gscc-field-' + label, {
      year: String(rankYear),
    });
    const value = html('dd');
    value.style.margin = '0';
    const date = field === 'source' ? data.gsccCountUpdated : data[field + 'Date'];
    value.textContent = String(data[field]) + (date ? ' (' + date + ')' : '');
    list.append(term, value);
  }
  if (!list.childElementCount) doc.l10n.setAttributes(list, 'gscc-empty');
  body.append(list);
}

async function register(win) {
  const labels = await Promise.all(
    Object.values(columnFields).map((k) =>
      win.document.l10n.formatValue('gscc-field-' + k, {
        year: String(rankYear),
      }),
    ),
  );
  if (!active) return;
  const pluginID = plugin.id;
  for (const [index, key] of Object.keys(columnFields).entries()) {
    columns.push(
      Zotero.ItemTreeManager.registerColumn({
        dataKey: key,
        label: labels[index],
        pluginID,
        dataProvider: (item) => String(GSCC.view(item)[key] ?? ''),
        zoteroPersist: ['width', 'hidden', 'sortDirection'],
      }),
    );
  }

  const icon = plugin.rootURI + 'icons/favicon.png';
  section = Zotero.ItemPaneManager.registerSection({
    paneID: 'research-metrics',
    pluginID,
    header: { l10nID: 'gscc-panel', icon },
    sidenav: { l10nID: 'gscc-panel', icon },
    onInit: ({ body, refresh }) => sectionRefreshers.set(body, refresh),
    onDestroy: ({ body }) => sectionRefreshers.delete(body),
    onItemChange: ({ item, setEnabled }) =>
      setEnabled(Boolean(item?.isRegularItem())),
    onRender: renderDetails,
  });
  menus.push(
    Zotero.MenuManager.registerMenu({
      menuID: 'research-metrics-items',
      pluginID,
      target: 'main/library/item',
      menus: [
        ['gscc-update', 'metrics'],
        ['gscc-menuitem', 'scholar'],
      ].map(([l10nID, mode]) => ({
        menuType: 'menuitem',
        l10nID,
        icon,
        onShowing: (event, ctx) =>
          ctx.setEnabled(
            ctx.items.some((i) => i.isRegularItem() && i.isEditable()),
          ),
        onCommand: (event, ctx) =>
          showUpdate(ctx.items, mode, event.target.ownerGlobal),
      })),
    }),
  );
  menus.push(
    Zotero.MenuManager.registerMenu({
      menuID: 'research-metrics-collections',
      pluginID,
      target: 'main/library/collection',
      menus: [
        {
          menuType: 'menuitem',
          l10nID: 'gscc-collection',
          icon,
          onShowing: (event, ctx) =>
            ctx.setVisible(
              ctx.collectionTreeRows.some((row) => row.isCollection()),
            ),
          onCommand: (event, ctx) =>
            showUpdate(
              collectionItems(ctx.collectionTreeRows),
              'metrics',
              event.target.ownerGlobal,
            ),
        },
      ],
    }),
  );
  stopBackground = BackgroundUpdates.start(GSCC);
}

async function startup(data) {
  plugin = data;
  active = true;
  for (const file of ['metrics.js', 'scholar.js', 'gscc.js', 'background.js', 'journalUpdates.js']) {
    Services.scriptloader.loadSubScript(data.rootURI + file);
  }
  engineReady = Zotero.File.getResourceAsync(data.rootURI + 'sjr.json').then(
    async (text) => {
      const snapshot = await JournalUpdates.load(JSON.parse(text));
      if (!active) return;
      rankYear = snapshot.year;
      GSCC.init(snapshot);
      stopJournalUpdates = JournalUpdates.start(rankYear, snapshot.rows.length, async (newer) => {
        GSCC.setJournals(newer);
        rankYear = newer.year;
        Zotero.ItemTreeManager.refreshColumns();
        await Promise.all([...sectionRefreshers.values()].map(refresh => refresh()));
      });
    },
  );
  Zotero.PreferencePanes.register({
    pluginID: data.id,
    src: data.rootURI + 'prefs.xhtml',
  });
  await engineReady;
  for (const win of Zotero.getMainWindows())
    await onMainWindowLoad({ window: win });
}

async function onMainWindowLoad({ window }) {
  if (!active) return;
  window.MozXULElement.insertFTLIfNeeded('gscc.ftl');
  window.MozXULElement.insertFTLIfNeeded('research-metrics.ftl');
  await engineReady;
  if (active) await (registration ||= register(window));
}

function shutdown() {
  active = false;
  GSCC.shutdown();
  stopBackground?.();
  stopJournalUpdates?.();
  sectionRefreshers.clear();
  if (section) Zotero.ItemPaneManager.unregisterSection(section);
  for (const id of menus.splice(0))
    if (id) Zotero.MenuManager.unregisterMenu(id);
  for (const id of columns.splice(0))
    if (id) Zotero.ItemTreeManager.unregisterColumn(id);
  registration = null;
}
