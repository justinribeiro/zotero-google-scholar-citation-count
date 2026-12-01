'use strict';

var GSCC = (() => {
  const metrics =
    typeof module === 'undefined' ? ResearchMetrics : require('./metrics.js');
  const scholar =
    typeof module === 'undefined' ? Scholar : require('./scholar.js');
  const pref = (key) => Zotero.Prefs.get('extensions.zotero.gscc.' + key, true);
  const cooldown = new Map();
  let findJournal;
  let running = true;
  let tail = Promise.resolve();

  function setJournals(snapshot) {
    findJournal = metrics.createJournalIndex(snapshot);
  }

  function init(snapshot) {
    setJournals(snapshot);
    running = true;
    cooldown.clear();
    for (const source of ['OpenAlex', 'Crossref']) {
      const until = Number(pref('retryAfter' + source));
      if (until > Date.now()) cooldown.set(source, until);
    }
  }

  function deferSource(source, until) {
    cooldown.set(source, until);
    if (source !== 'Scholar') {
      Zotero.Prefs.set('extensions.zotero.gscc.retryAfter' + source, String(until), true);
    }
  }

  function autoResumeAt() {
    return Math.min(cooldown.get('OpenAlex') || 0, cooldown.get('Crossref') || 0);
  }

  async function request(url, source, type = 'json') {
    if ((cooldown.get(source) || 0) > Date.now()) throw new Error('cooldown');
    let xhr;
    try {
      xhr = await Zotero.HTTP.request('GET', url, {
        timeout: 10000,
        errorDelayMax: 0,
        successCodes: false,
        responseType: 'text',
      });
    } catch {
      deferSource(source, Date.now() + 30000);
      throw new Error('network');
    }
    if (xhr.status === 404) return null;
    if (xhr.status !== 200) {
      if ([403, 429].includes(xhr.status) || xhr.status >= 500) {
        const header = xhr.getResponseHeader('Retry-After');
        const until = /^\d+$/.test(header || '')
          ? Date.now() + Number(header) * 1000
          : Date.parse(header);
        deferSource(source, until > Date.now() ? until : Date.now() + 60000);
      }
      throw new Error('HTTP ' + xhr.status);
    }
    return type === 'json' ? JSON.parse(xhr.responseText) : xhr.responseText;
  }

  function view(item) {
    if (!item?.isRegularItem()) return {};
    const info = metrics.fields(item);
    const extra = item.getField('extra');
    const article = metrics.readArticle(extra, info.key);
    const gs = metrics.legacy(extra);
    const best = metrics.preferred(article, gs);
    const journal = findJournal(info, article);
    return {
      gsccCount: best.count,
      gsccCountUpdated: best.updated?.slice(0, 10),
      source: best.source,
      gsccRelevanceScore: gs.relevance,
      google: gs.count,
      googleDate: gs.updated?.slice(0, 10),
      openalex: article.openalex?.count,
      openalexDate: article.openalex?.countUpdated?.slice(0, 10),
      crossref: article.crossref?.count,
      crossrefDate: article.crossref?.countUpdated?.slice(0, 10),
      doi: info.doi || article.doi,
      references: article.crossref?.references,
      oa: article.openalex?.oa,
      topic: article.openalex?.topic,
      journal:
        journal?.title ||
        info.journal ||
        article.crossref?.journal ||
        article.openalex?.journal,
      quartile: journal?.quartile,
      sjr: journal?.score,
      hIndex: journal?.hIndex,
      year: journal?.year,
      categories: journal?.categories,
      country: journal?.country,
      publisher: journal?.publisher || article.crossref?.publisher,
    };
  }

  function editable(item) {
    return item?.isRegularItem() && !item.deleted && item.isEditable();
  }

  async function save(item, info, change) {
    if (!running || !editable(item) || metrics.fields(item).key !== info.key)
      return false;
    const original = item.getField('extra');
    const next = change(original);
    if (next !== original) {
      item.setField('extra', next);
      try {
        await item.saveTx();
      } catch (error) {
        if (item.getField('extra') === next) item.setField('extra', original);
        throw error;
      }
    }
    return true;
  }

  async function update(item, mode) {
    if (!editable(item)) return { status: 'skipped' };
    const info = metrics.fields(item);
    if (mode === 'auto') {
      if (!pref('useAutoCountUpdate') || item.libraryID !== Zotero.Libraries.userLibraryID ||
          (!info.title && !info.doi)) return { status: 'skipped' };
      const article = metrics.readArticle(item.getField('extra'), info.key);
      const lastCount = Date.parse(metrics.preferred(article, {}).updated);
      const age = Date.now() - lastCount;
      if (age >= 0 && age < 7 * 86400000) return { status: 'skipped' };
    }
    if (mode === 'scholar') {
      if (!info.title) return { status: 'skipped' };
      const url = scholar.query(info, item, pref);
      let parsed;
      try {
        parsed = scholar.parse(
          (await request(url, 'Scholar', 'text')) || '',
          info.title,
          metrics.normalize,
        );
      } catch (error) {
        if (error.message === 'HTTP 429' || error.message === 'cooldown') {
          return { switchToMetrics: true };
        }
        return {
          status: 'failed',
          issue: 'Scholar ' + error.message,
          stop: true,
          verify: error.message === 'HTTP 403' ? url : null,
        };
      }
      if (parsed.blocked)
        return {
          status: 'failed',
          issue: 'Scholar verification',
          verify: url,
          stop: true,
        };
      if (parsed.count === undefined) return { status: 'missing' };
      const saved = await save(item, info, (extra) =>
        scholar.withCount(
          extra,
          parsed.count,
          item.getField('date'),
          new Date().toISOString(),
        ),
      );
      return { status: saved ? 'updated' : 'skipped' };
    }
    const { result, issues } = await metrics.lookup(info, request);
    if (mode === 'auto' && !pref('useAutoCountUpdate')) return { status: 'skipped' };
    if (result.openalex || result.crossref) {
      const saved = await save(item, info, (extra) =>
        metrics.mergeArticle(extra, result),
      );
      const gotCount =
        result.openalex?.count != null || result.crossref?.count != null;
      return {
        countUpdated: saved && gotCount,
        status: !saved
          ? 'skipped'
          : issues.length || !gotCount
            ? 'partial'
            : 'updated',
        issue: issues.join(', '),
      };
    }
    return {
      status: issues.length
        ? 'failed'
        : findJournal(info)
          ? 'journalOnly'
          : 'missing',
      issue: issues.join(', '),
    };
  }

  async function batch(items, mode, progress) {
    const stats = {
      updated: 0,
      partial: 0,
      journalOnly: 0,
      missing: 0,
      failed: 0,
      skipped: 0,
    };
    const unique = [...new Set(items)];
    const issues = new Set();
    let fallback;
    if (mode === 'scholar' && cooldown.get('Scholar') > Date.now()) {
      mode = 'metrics';
      fallback = { count: 0 };
    }
    let verify;
    for (const [index, item] of unique.entries()) {
      if (!running) break;
      if (index && mode === 'scholar' && pref('useRandomWait')) {
        const min = Math.max(0, Number(pref('randomWaitMinMs')) || 0);
        const max = Math.max(min, Number(pref('randomWaitMaxMs')) || min);
        await Zotero.Promise.delay(min + Math.random() * (max - min));
        if (!running) break;
      }
      let result;
      try {
        result = await update(item, mode);
        if (result.switchToMetrics) {
          mode = 'metrics';
          fallback = { count: 0 };
          if (!running) break;
          result = await update(item, mode);
        }
      } catch (error) {
        Zotero.logError(error);
        result = { status: 'failed' };
      }
      stats[result.status]++;
      if (fallback && result.countUpdated) fallback.count++;
      if (result.issue) issues.add(result.issue);
      progress?.(index + 1, unique.length);
      if (result.stop) {
        stats.skipped += unique.length - index - 1;
        verify = result.verify;
        break;
      }
    }
    return { stats, issues: [...issues], fallback, verify };
  }

  function processItems(items, mode = 'metrics', progress) {
    const next = tail.then(() => batch(items, mode, progress));
    tail = next.catch((error) => Zotero.logError(error));
    return next;
  }

  return {
    init,
    setJournals,
    autoResumeAt,
    view,
    processItems,
    shutdown() {
      running = false;
    },
  };
})();
if (typeof module !== 'undefined') module.exports = GSCC;
