'use strict';

var JournalUpdates = (() => {
  const latest = 'https://www.scimagojr.com/journalrank.php?out=xls';
  const mirror = 'bastianaravenaulagos/DATOS_SCIMAGO_REVISTAS';
  const interval = 7 * 86400000;
  const nextCheck = 'extensions.zotero.gscc.nextJournalCheck';

  function edition(text) {
    const header = text.slice(0, 2048).split(/\r?\n/, 1)[0];
    const match = /(?:^|;)"?Total Docs\. \((\d{4})\)"?(?:;|$)/.exec(header);
    if (!match || Number(match[1]) > new Date().getUTCFullYear())
      throw new Error('Unrecognized SJR edition');
    return Number(match[1]);
  }

  function validate(snapshot, minimum) {
    if (
      !Number.isInteger(snapshot?.year) ||
      snapshot.year > new Date().getUTCFullYear() ||
      !Array.isArray(snapshot.rows) ||
      snapshot.rows.length < minimum ||
      !snapshot.rows.every(
        (row) =>
          Array.isArray(row) &&
          row.length === 8 &&
          typeof row[0] === 'string' &&
          row[0].trim() &&
          typeof row[1] === 'string' &&
          /^Q[1-4]$/.test(row[2]) &&
          Number.isFinite(row[3]) &&
          row[3] >= 0 &&
          Number.isSafeInteger(row[4]) &&
          row[4] >= 0 &&
          row.slice(5).every((value) => typeof value === 'string'),
      )
    ) {
      throw new Error('Incomplete or invalid SJR journal index');
    }
    return snapshot;
  }

  function parseExport(csv, expectedYear, minimum) {
    if (edition(csv) !== expectedYear)
      throw new Error('SJR export year mismatch');
    const end = csv.indexOf('\n');
    const header = csv
      .slice(0, end)
      .trim()
      .split(';')
      .map((s) => s.replace(/^"|"$/g, ''));
    const names = [
      'Title',
      'Issn',
      'SJR Best Quartile',
      'SJR',
      'H index',
      'Categories',
      'Country',
      'Publisher',
    ];
    const indices = names.map((name) => header.lastIndexOf(name));
    const type = header.indexOf('Type');
    if (end < 0 || type < 0 || indices.includes(-1))
      throw new Error('Invalid SJR export header');

    // Quoted CSV fields can contain semicolons, doubled quotes and line breaks.
    // A few publisher names also have unescaped quotes. As in Python's csv
    // reader, keep the text after the closing quote up to the next delimiter.
    const field =
      /(?:"((?:[^"]|"")*)"([^;\r\n]*)|([^";\r\n][^;\r\n]*|))(;|\r?\n|$)/gy;
    field.lastIndex = end + 1;
    const rows = [];
    let record = [];
    while (field.lastIndex < csv.length) {
      const match = field.exec(csv);
      if (!match || !match[0].length)
        throw new Error('Malformed SJR CSV field');
      record.push(
        match[1] === undefined
          ? match[3]
          : match[1].replace(/""/g, '"') + match[2],
      );
      if (match[4] === ';') continue;
      if (record.length !== header.length)
        throw new Error('Incomplete SJR CSV row');
      if (record[type] === 'journal' && /^Q[1-4]$/.test(record[indices[2]])) {
        const row = indices.map((i) => record[i]);
        row[3] = row[3].trim() ? Number(row[3].replace(',', '.')) : NaN;
        row[4] = row[4].trim() ? Number(row[4]) : NaN;
        rows.push(row);
      }
      record = [];
    }
    if (record.length) throw new Error('Truncated SJR export');
    return validate({ year: expectedYear, rows }, minimum);
  }

  function get(url, headers) {
    return Zotero.HTTP.request('GET', url, {
      headers,
      responseType: 'text',
      timeout: 45000,
      errorDelayMax: 0,
      successCodes: [200, 206],
    });
  }

  async function download(year, minimum) {
    try {
      const probe = await get(latest, { Range: 'bytes=0-2047' });
      const available = edition(probe.responseText);
      if (available <= year) return null;
      const full = probe.status === 200 ? probe : await get(latest);
      if (full.status !== 200) throw new Error('Partial SJR export');
      return parseExport(full.responseText, available, minimum);
    } catch (error) {
      Zotero.debug('[Research Metrics] SJR export: ' + error);
    }
    const listing = await get(
      'https://api.github.com/repos/' + mirror + '/contents',
    );
    const files = JSON.parse(listing.responseText);
    let candidate;
    for (const file of files) {
      const match = /^scimagojr[ -](\d{4})(?: \(\d+\))?\.csv$/i.exec(file.name);
      const available = match && Number(match[1]);
      if (
        file.type === 'file' &&
        available > year &&
        available <= new Date().getUTCFullYear() &&
        (!candidate || available > candidate.year)
      )
        candidate = { name: file.name, year: available, size: file.size };
    }
    if (!candidate) return null;
    const full = await get(
      'https://raw.githubusercontent.com/' +
        mirror +
        '/main/' +
        encodeURIComponent(candidate.name),
    );
    if (
      full.status !== 200 ||
      new TextEncoder().encode(full.responseText).length !== candidate.size
    )
      throw new Error('Incomplete SJR mirror download');
    return parseExport(full.responseText, candidate.year, minimum);
  }

  function cachePath() {
    return PathUtils.join(PathUtils.profileDir, 'research-metrics-sjr.json');
  }

  async function load(bundled) {
    try {
      const path = cachePath();
      if (await IOUtils.exists(path)) {
        const cached = await IOUtils.readJSON(path);
        if (cached.year > bundled.year)
          return validate(cached, bundled.rows.length * 0.9);
      }
    } catch (error) {
      Zotero.debug('[Research Metrics] SJR cache: ' + error);
      Zotero.Prefs.clear(nextCheck, true);
    }
    return bundled;
  }

  function start(year, count, apply) {
    let stopped = false;
    let timer;
    async function check() {
      let delay = interval;
      try {
        // Reject partial or filtered exports before replacing the last good edition.
        const newer = await download(year, Math.ceil(count * 0.9));
        if (stopped) return;
        if (newer) {
          const path = cachePath();
          await IOUtils.writeJSON(path, newer, { tmpPath: path + '.tmp' });
          if (stopped) return;
          year = newer.year;
          count = newer.rows.length;
          await apply(newer);
        }
      } catch (error) {
        Zotero.debug('[Research Metrics] SJR update: ' + error);
        delay = 86400000;
      }
      if (!stopped) {
        Zotero.Prefs.set(nextCheck, String(Date.now() + delay), true);
        timer = setTimeout(check, delay);
      }
    }
    const due = Number(Zotero.Prefs.get(nextCheck, true)) || 0;
    timer = setTimeout(
      check,
      Math.max(3000, Math.min(interval, due - Date.now())),
    );
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  return { load, start, parseExport };
})();
if (typeof module !== 'undefined') module.exports = JournalUpdates;
