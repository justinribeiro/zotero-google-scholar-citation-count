'use strict';

var Scholar = (() => {
  function query(info, item, pref) {
    const base = new URL(
      pref('defaultGsApiEndpoint') || 'https://scholar.google.com',
    );
    if (!['https:', 'http:'].includes(base.protocol))
      throw new Error('Invalid Scholar URL');
    const url = new URL('scholar', base.href.replace(/\/?$/, '/'));
    url.searchParams.set('hl', 'en');
    url.searchParams.set(
      'q',
      pref('useSearchTitleFuzzyMatch') ? info.title : '"' + info.title + '"',
    );
    url.searchParams.set('as_occt', 'title');
    url.searchParams.set('num', '3');
    if (pref('useSearchAuthorsMatch')) {
      const authors = item
        .getCreators()
        .slice(0, 5)
        .map((a) => a.lastName || a.name)
        .filter(Boolean);
      if (authors.length)
        url.searchParams.set('as_sauthors', authors.join(' '));
    }
    if (info.year && pref('useDateRangeMatch')) {
      url.searchParams.set('as_ylo', Number(info.year) - 2);
      url.searchParams.set('as_yhi', Number(info.year) + 2);
    }
    return url.href;
  }

  function parse(html, title, normalize) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (
      doc.querySelector(
        '#captcha-form,.g-recaptcha,script[src*="recaptcha/api.js?onload"]',
      ) ||
      /verifying|just a moment|unusual traffic/i.test(doc.title)
    )
      return { blocked: true };
    const target = normalize(title);
    const rows = [...doc.querySelectorAll('.gs_r')].filter((row) => {
      const heading = row.querySelector('.gs_rt');
      return (
        heading &&
        normalize(
          heading.querySelector('a')?.textContent || heading.textContent,
        ) === target
      );
    });
    if (rows.length !== 1) return {};
    for (const link of rows[0].querySelectorAll('a[href]')) {
      const href = link.getAttribute('href');
      if (!/[?&]cites=\d+(?:&|$)/.test(href)) continue;
      const number = link.textContent.match(/\d(?:[\d,.\s\u202f]*\d)?/g);
      if (number?.length === 1) {
        const value = Number(number[0].replace(/\D/g, ''));
        if (Number.isSafeInteger(value)) return { count: value };
      }
    }
    return {};
  }

  function withCount(extra, value, date, updated) {
    const weeks = (Date.parse(updated) - Date.parse(date)) / (7 * 86400000);
    const score = weeks > 0 ? (value / Math.ceil(weeks)).toFixed(2) : '0';
    const line =
      'GSCC: ' + String(value).padStart(7, '0') + ' ' + updated + ' ' + score;
    return /^GSCC:.*$/m.test(extra)
      ? extra.replace(/^GSCC:.*$/m, line)
      : line + (extra ? '\n' + extra : '');
  }

  return { query, parse, withCount };
})();
if (typeof module !== 'undefined') module.exports = Scholar;
