'use strict';

// Loaded into the Zotero bootstrap scope and used directly in the tests.
var ResearchMetrics = (() => {
  const marker = /^ZM Metrics v1: (.*)$/m;

  function plain(value) {
    const text = String(value || '');
    return (
      /<[a-z/]|&(?:#\w+|\w+);/i.test(text)
        ? new DOMParser().parseFromString(text, 'text/html').body.textContent
        : text
    ).trim();
  }

  function normalize(value) {
    return plain(value)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  function doi(value) {
    const id = String(value || '')
      .trim()
      .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '');
    return /^10\.\d{4,9}\/\S+$/i.test(id) ? id.toLowerCase() : '';
  }

  function fields(item) {
    const field = (key) => item.getField(key) || '';
    const title = plain(field('title'));
    const identifier =
      doi(field('DOI')) ||
      doi(field('url')) ||
      doi(field('extra').match(/^DOI:\s*(\S+)/im)?.[1]);
    const journal = field('publicationTitle');
    const year = String(field('year')).match(/\b\d{4}\b/)?.[0] || '';
    const creators = item.getCreators();
    const author = normalize(creators[0]?.lastName || creators[0]?.name);
    const key =
      identifier ||
      JSON.stringify([normalize(title), year, author, normalize(journal)]);
    return {
      doi: identifier,
      title,
      journal,
      year,
      author,
      issn: field('ISSN'),
      key,
    };
  }

  function createJournalIndex(snapshot) {
    const byISSN = new Map();
    const byTitle = new Map();
    function add(index, key, record) {
      if (key)
        index.set(
          key,
          index.has(key) && index.get(key) !== record ? null : record,
        );
    }
    function issns(value) {
      return (
        String(value || '')
          .toUpperCase()
          .match(/\b\d{4}-?\d{3}[\dX]\b/g)
          ?.map((s) => s.replace('-', '')) || []
      );
    }
    for (const [
      title,
      ids,
      quartile,
      score,
      hIndex,
      categories,
      country,
      publisher,
    ] of snapshot.rows) {
      const record = {
        title,
        quartile,
        score,
        hIndex,
        categories,
        country,
        publisher,
        year: snapshot.year,
      };
      add(byTitle, normalize(title), record);
      for (const id of issns(ids)) add(byISSN, id, record);
    }
    function byIds(value) {
      const matches = new Set(
        issns(value)
          .filter((k) => byISSN.has(k))
          .map((k) => byISSN.get(k)),
      );
      return matches.size > 1 ? null : [...matches][0];
    }
    return (info, article = {}) => {
      // Conflicting local identifiers stay unresolved. Prefer a local venue to remotely supplied metadata.
      const local = byIds(info.issn);
      if (local !== undefined) return local;
      const titled = byTitle.get(normalize(info.journal));
      if (titled !== undefined) return titled;
      for (const record of [article.crossref, article.openalex]) {
        if (!record) continue;
        const remote = byIds(record.issn);
        if (remote !== undefined) return remote;
        const named = byTitle.get(normalize(record.journal));
        if (named !== undefined) return named;
      }
      return null;
    };
  }

  function matches(info, title, years, authors, journal) {
    const name = normalize(title);
    if (!name || name !== normalize(info.title)) return false;
    if (info.year && years.length && !years.includes(info.year)) return false;
    const authorMatch =
      info.author &&
      authors.some((author) =>
        (' ' + normalize(author) + ' ').includes(' ' + info.author + ' '),
      );
    if (info.author && authors.length && !authorMatch) return false;
    if (
      authorMatch ||
      (info.year &&
        years.includes(info.year) &&
        info.journal &&
        normalize(info.journal) === normalize(journal))
    )
      return true;
    return (
      !info.author &&
      !info.journal &&
      (name.split(' ').length >= 8 ||
        (name.match(/\p{Script=Han}/gu) || []).length >= 18)
    );
  }

  function unique(rows, identifier) {
    return rows.length && new Set(rows.map(identifier)).size === 1
      ? rows[0]
      : null;
  }

  function count(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  async function lookup(info, request, stamp = new Date().toISOString()) {
    const result = { key: info.key };
    const issues = [];
    async function get(url, source) {
      try {
        return await request(url, source);
      } catch (error) {
        issues.push(source + ' ' + error.message);
        return null;
      }
    }
    let id = info.doi;
    async function crossref() {
      const base = 'https://api.crossref.org/works';
      let work;
      if (id) {
        work = (await get(base + '/' + encodeURIComponent(id), 'Crossref'))
          ?.message;
      } else {
        const query = new URLSearchParams({
          'query.bibliographic': [info.title, info.author, info.year]
            .filter(Boolean)
            .join(' '),
          rows: '5',
        });
        const data = await get(base + '?' + query, 'Crossref');
        const candidates = (data?.message?.items || []).filter(
          (w) =>
            doi(w.DOI) &&
            matches(
              info,
              w.title?.[0],
              [w.published, w['published-print'], w['published-online']]
                .map((d) => String(d?.['date-parts']?.[0]?.[0] || ''))
                .filter(Boolean),
              (w.author || []).map((a) => a.family || a.name),
              w['container-title']?.[0],
            ),
        );
        work = unique(candidates, (w) => doi(w.DOI));
      }
      if (!work || !doi(work.DOI) || (id && doi(work.DOI) !== id)) return;
      id = doi(work.DOI);
      result.crossref = {
        updated: stamp,
        journal: work['container-title']?.[0],
        issn: work.ISSN,
        references: work['reference-count'],
        publisher: work.publisher,
      };
      if (count(work['is-referenced-by-count']))
        result.crossref.count = work['is-referenced-by-count'];
    }
    async function openalex() {
      const select =
        'id,doi,cited_by_count,open_access,primary_location,primary_topic';
      const base = 'https://api.openalex.org/works';
      let work;
      if (id) {
        work = await get(
          base +
            '/https://doi.org/' +
            encodeURIComponent(id) +
            '?select=' +
            select,
          'OpenAlex',
        );
        if (!work || doi(work.doi) !== id) return;
      } else {
        const query = new URLSearchParams({
          search: info.title,
          per_page: '5',
          select: select + ',display_name,publication_year,authorships',
        });
        const data = await get(base + '?' + query, 'OpenAlex');
        const candidates = (data?.results || []).filter(
          (w) =>
            w.id &&
            matches(
              info,
              w.display_name,
              w.publication_year ? [String(w.publication_year)] : [],
              (w.authorships || []).map((a) => a.author?.display_name),
              w.primary_location?.source?.display_name,
            ),
        );
        work = unique(candidates, (w) => w.id);
        if (!work) return;
        id = doi(work.doi);
      }
      const source = work.primary_location?.source;
      result.openalex = {
        id: work.id,
        updated: stamp,
        oa: work.open_access?.oa_status,
        topic: work.primary_topic?.display_name,
        journal: source?.display_name,
        issn: source?.issn,
      };
      if (count(work.cited_by_count))
        result.openalex.count = work.cited_by_count;
    }
    if (id) await Promise.all([crossref(), openalex()]);
    else if (info.title) {
      await crossref();
      await openalex();
    }
    result.doi = id;
    return { result, issues };
  }

  function readArticle(extra, key) {
    try {
      const value = JSON.parse(extra.match(marker)[1]);
      if (value?.key === key) return value;
    } catch {}
    return {};
  }

  function mergeArticle(extra, result) {
    let previous = readArticle(extra, result.key);
    if (
      previous.doi !== result.doi ||
      (!result.doi && previous.openalex?.id !== result.openalex?.id)
    )
      previous = {};
    const merged = { ...previous, key: result.key, doi: result.doi };
    for (const source of ['crossref', 'openalex']) {
      const record = result[source];
      if (!record) continue;
      const old = previous[source];
      const validFields = Object.fromEntries(
        Object.entries(record).filter(([, v]) => v != null),
      );
      merged[source] = { ...old, ...validFields };
      // A metadata-only response must not give an older citation count today's date.
      if (count(record.count)) merged[source].countUpdated = record.updated;
    }
    const line = 'ZM Metrics v1: ' + JSON.stringify(merged);
    return marker.test(extra)
      ? extra.replace(marker, () => line)
      : (extra ? extra + '\n' : '') + line;
  }

  function legacy(extra) {
    const m = extra.match(
      /^GSCC:[ \t]*(\d+)(?:[ \t]+(\S+))?(?:[ \t]+([\d.]+))?[ \t]*$/m,
    );
    return m
      ? { count: Number(m[1]), updated: m[2] || '', relevance: m[3] || '' }
      : {};
  }

  function preferred(article, scholar) {
    const options = [
      ['OpenAlex', article.openalex],
      ['Crossref', article.crossref],
      ['Google Scholar', scholar],
    ].filter(([, data]) => count(data?.count));
    options.sort(([, a], [, b]) =>
      (b.countUpdated || b.updated || '').localeCompare(
        a.countUpdated || a.updated || '',
      ),
    );
    const [source, data] = options[0] || ['', {}];
    return {
      source,
      count: data.count,
      updated: data.countUpdated || data.updated,
    };
  }
  return {
    fields,
    normalize,
    createJournalIndex,
    lookup,
    readArticle,
    mergeArticle,
    legacy,
    preferred,
  };
})();
if (typeof module !== 'undefined') module.exports = ResearchMetrics;
