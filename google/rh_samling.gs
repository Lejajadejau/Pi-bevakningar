/**
 * RH-samlingen – alla refererade hovrättsavgöranden (RH) i Google-dokument.
 *
 * Skriptet hämtar referaten från domstolarnas öppna API (Sök rättspraxis) och
 * skriver in dem i mappen "Claude RH-bevakning": ett dokument per år ("RH 1995"),
 * uppdelat i flera ("RH 1995 (del 2)") när ett dokument närmar sig Googles gräns
 * på cirka 1 020 000 tecken. För varje RH skrivs nummer, hovrätt, datum,
 * målnummer, domstolens rubrik, lagrum, sökord och hela referatet.
 *
 * Det är ett fristående skript (script.google.com), inte knutet till något dokument,
 * och det behöver varken nyckel eller webbapp.
 *
 * Kom igång: kör funktionen starta en gång och godkänn behörigheten. Sedan går
 * bygget av sig självt i omgångar var femte minut tills allt är inskrivet.
 * Därefter kollar skriptet en gång per dygn efter nya RH och lägger in dem
 * sist i årets dokument. Funktionen status visar hur långt bygget har kommit.
 */

const MAPP_ID = '1eSCyXwLzf-HbV8sOyKX8cbNGWWmSDREB';
const BAS = 'https://rattspraxis.etjanst.domstol.se';
const DOMSTOLAR = ['HSV', 'HGO', 'HSB', 'HVS', 'HNN', 'HON', 'HYOD']; // HYOD = Svea hovrätts hyresrättsliga avgöranden
const MAX_TECKEN = 850000;          // marginal till Googles gräns
const TIDSGRANS_MS = 4 * 60 * 1000; // en körning får ta högst 6 minuter
const SIDSTORLEK = 100;
const PER_OMGANG = 20;

// --- Det du kör själv -----------------------------------------------------------

function starta() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('fas')) p.setProperty('fas', 'index');
  _bytUtlosare('arbeta');
  arbeta();
}

function status() {
  const p = PropertiesService.getScriptProperties();
  const fas = p.getProperty('fas') || 'inte startat';
  let text = 'Fas: ' + fas;
  if (fas === 'index') text += ' (hovrätt ' + (Number(p.getProperty('ixDomstol') || 0) + 1) + ' av ' + DOMSTOLAR.length + ')';
  if (p.getProperty('antal')) text += ' – ' + (p.getProperty('pos') || 0) + ' av ' + p.getProperty('antal') + ' RH inskrivna';
  if (p.getProperty('senastFel')) text += '\nSenaste fel: ' + p.getProperty('senastFel');
  Logger.log(text);
  return text;
}

// --- Bygget (körs var femte minut tills det är klart) -----------------------------

function arbeta() {
  const las = LockService.getScriptLock();
  if (!las.tryLock(1000)) return; // förra omgången håller på
  const p = PropertiesService.getScriptProperties();
  try {
    const start = Date.now();
    if (p.getProperty('fas') === 'index') _indexera(p, start);
    if (p.getProperty('fas') === 'skriv') _skriv(p, start);
    if (p.getProperty('fas') === 'klar') _bytUtlosare('nya');
    p.deleteProperty('senastFel');
  } catch (e) {
    p.setProperty('senastFel', new Date().toISOString() + ' ' + String(e).slice(0, 300));
    throw e;
  } finally {
    las.releaseLock();
  }
}

/** Går igenom alla sidor hos varje hovrätt och noterar id, år och nummer för varje RH. */
function _indexera(p, start) {
  let d = Number(p.getProperty('ixDomstol') || 0);
  let sida = Number(p.getProperty('ixSida') || 0);
  let delar = Number(p.getProperty('ixDelar') || 0);
  while (d < DOMSTOLAR.length) {
    if (Date.now() - start > TIDSGRANS_MS) return;
    const lista = _hamtaSida(DOMSTOLAR[d], sida, true);
    const rader = lista.map(_indexrad).filter(Boolean);
    if (rader.length) {
      p.setProperty('ix_' + delar, JSON.stringify(rader));
      delar++;
    }
    if (lista.length < SIDSTORLEK) { d++; sida = 0; } else { sida++; }
    p.setProperties({ ixDomstol: String(d), ixSida: String(sida), ixDelar: String(delar) });
  }

  let alla = [];
  for (let i = 0; i < delar; i++) alla = alla.concat(JSON.parse(p.getProperty('ix_' + i)));
  const sedda = {};
  alla = alla.filter(function (r) {
    const k = r[1] + ':' + r[2];
    if (sedda[k]) return false;
    sedda[k] = true;
    return true;
  });
  alla.sort(function (a, b) { return a[1] - b[1] || a[2] - b[2]; });
  for (let i = 0; i * 100 < alla.length; i++) {
    p.setProperty('o_' + i, JSON.stringify(alla.slice(i * 100, i * 100 + 100)));
  }
  for (let i = 0; i < delar; i++) p.deleteProperty('ix_' + i);
  p.setProperties({ fas: 'skriv', antal: String(alla.length), pos: '0' });
}

/** Skriver in referaten i nummerordning, år för år. */
function _skriv(p, start) {
  const antal = Number(p.getProperty('antal'));
  let pos = Number(p.getProperty('pos') || 0);
  while (pos < antal && Date.now() - start < TIDSGRANS_MS) {
    const del = JSON.parse(p.getProperty('o_' + Math.floor(pos / 100)));
    const kvar = del.slice(pos % 100, pos % 100 + PER_OMGANG);
    const ar = kvar[0][1];
    const omgang = [];
    for (let i = 0; i < kvar.length && kvar[i][1] === ar; i++) omgang.push(kvar[i]);
    const svar = UrlFetchApp.fetchAll(omgang.map(function (r) {
      return { url: BAS + '/api/v1/publiceringar/' + r[0], muteHttpExceptions: true };
    }));
    const fall = svar.map(function (s, i) {
      if (s.getResponseCode() !== 200) {
        throw new Error('Kunde inte hämta RH ' + omgang[i][1] + ':' + omgang[i][2] + ' (HTTP ' + s.getResponseCode() + ')');
      }
      return JSON.parse(s.getContentText('UTF-8'));
    });
    pos += _laggTill(p, ar, fall);
    p.setProperty('pos', String(pos));
  }
  if (pos >= antal) p.setProperty('fas', 'klar');
}

// --- Den dagliga påfyllningen ----------------------------------------------------

function nya() {
  const las = LockService.getScriptLock();
  if (!las.tryLock(1000)) return;
  const p = PropertiesService.getScriptProperties();
  try {
    const perAr = {};
    DOMSTOLAR.forEach(function (kod) {
      _hamtaSida(kod, 0, false).forEach(function (f) {
        const r = _indexrad(f);
        if (!r) return;
        const klara = JSON.parse(p.getProperty('klar_' + r[1]) || '[]');
        if (klara.indexOf(r[2]) >= 0) return;
        (perAr[r[1]] = perAr[r[1]] || []).push(f);
      });
    });
    Object.keys(perAr).sort().forEach(function (ar) {
      let lista = perAr[ar].sort(function (a, b) { return _indexrad(a)[2] - _indexrad(b)[2]; });
      while (lista.length) lista = lista.slice(_laggTill(p, Number(ar), lista));
    });
    p.deleteProperty('senastFel');
  } catch (e) {
    p.setProperty('senastFel', new Date().toISOString() + ' ' + String(e).slice(0, 300));
    throw e;
  } finally {
    las.releaseLock();
  }
}

// --- Hämtning ------------------------------------------------------------------

function _hamtaSida(kod, sida, aldstForst) {
  const url = BAS + '/api/v1/publiceringar?domstolkod=' + kod + '&pagesize=' + SIDSTORLEK +
    '&page=' + sida + '&sortorder=publiceringstid&asc=' + (aldstForst ? 'true' : 'false');
  const svar = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (svar.getResponseCode() !== 200) {
    throw new Error('Domstolarnas API svarade HTTP ' + svar.getResponseCode() + ' för ' + kod + ', sida ' + sida);
  }
  const data = JSON.parse(svar.getContentText('UTF-8'));
  return Array.isArray(data) ? data : (data.publiceringLista || data.content || []);
}

/** [id, år, nummer] för ett RH-referat, annars null. */
function _indexrad(f) {
  const lista = f.referatNummerLista || [];
  for (let i = 0; i < lista.length; i++) {
    const m = /^RH\s+(\d{4}):(\d+)/.exec(lista[i]);
    if (m) return [f.id, Number(m[1]), Number(m[2])];
  }
  return null;
}

// --- Skrivning i dokumenten ------------------------------------------------------

/** Skriver så många av fallen som ryms i årets aktuella dokument. Returnerar antalet. */
function _laggTill(p, ar, fall) {
  const block = fall.map(_block);
  let info = JSON.parse(p.getProperty('dok_' + ar) || 'null');
  if (!info || (info.tecken > 0 && info.tecken + block[0].tecken > MAX_TECKEN)) {
    info = _nyttDokument(ar, info ? info.del + 1 : 1);
  }
  const dok = DocumentApp.openById(info.id);
  const kropp = dok.getBody();
  const nummer = [];
  for (let i = 0; i < block.length; i++) {
    if (i > 0 && info.tecken + block[i].tecken > MAX_TECKEN) break;
    block[i].rader.forEach(function (r) { kropp.appendParagraph(r[1]).setHeading(r[0]); });
    info.tecken += block[i].tecken;
    nummer.push(block[i].nr);
  }
  dok.saveAndClose();
  fall.slice(0, nummer.length).forEach(function (f) { _regNytt(p, 'rh', 'RH ' + ar + ':' + _indexrad(f)[2], f, ''); });
  const klara = JSON.parse(p.getProperty('klar_' + ar) || '[]').concat(nummer);
  const andring = {};
  andring['dok_' + ar] = JSON.stringify(info);
  andring['klar_' + ar] = JSON.stringify(klara);
  p.setProperties(andring);
  return nummer.length;
}

function _nyttDokument(ar, del) {
  const namn = 'RH ' + ar + (del > 1 ? ' (del ' + del + ')' : '');
  const dok = DocumentApp.create(namn);
  const kropp = dok.getBody();
  kropp.getParagraphs()[0].setText(namn);
  kropp.getParagraphs()[0].setHeading(DocumentApp.ParagraphHeading.TITLE);
  kropp.appendParagraph('Rättsfall från hovrätterna ' + ar + ', i nummerordning. Hämtat från domstolarnas ' +
    'öppna data (Sök rättspraxis). Rubrik och referat är domstolarnas egen text.')
    .setHeading(DocumentApp.ParagraphHeading.NORMAL);
  dok.saveAndClose();
  DriveApp.getFileById(dok.getId()).moveTo(DriveApp.getFolderById(MAPP_ID));
  return { id: dok.getId(), del: del, tecken: 0 };
}

/** Ett RH som rader [rubriknivå, text] plus antal tecken. */
function _block(f) {
  const H = DocumentApp.ParagraphHeading;
  const rad = _indexrad(f);
  const rader = [[H.HEADING1, 'RH ' + rad[1] + ':' + rad[2]]];
  const meta = [(f.domstol && f.domstol.domstolNamn) || 'Hovrätt'];
  if (f.avgorandedatum) meta.push('avgörandedatum ' + f.avgorandedatum);
  if ((f.malNummerLista || []).length) meta.push('mål ' + f.malNummerLista.join(', '));
  rader.push([H.NORMAL, meta.join(' · ')]);
  if (f.sammanfattning) rader.push([H.NORMAL, 'Rubrik: ' + _ren(f.sammanfattning)]);
  const lagrum = (f.lagrumLista || []).map(function (l) { return l.referens; }).filter(Boolean);
  if (lagrum.length) rader.push([H.NORMAL, 'Lagrum: ' + lagrum.join('; ')]);
  if ((f.nyckelordLista || []).length) rader.push([H.NORMAL, 'Sökord: ' + f.nyckelordLista.join('; ')]);
  if ((f.forarbeteLista || []).length) rader.push([H.NORMAL, 'Förarbeten: ' + f.forarbeteLista.join('; ')]);
  const litteratur = (f.litteraturLista || []).map(function (l) {
    return [l.forfattare, l.titel].filter(Boolean).join(', ');
  }).filter(Boolean);
  if (litteratur.length) rader.push([H.NORMAL, 'Litteratur: ' + litteratur.join('; ')]);
  rader.push([H.NORMAL, 'Källa: ' + BAS + '/sok/publicering/' + f.id]);
  _textrader(f.innehall || '').forEach(function (r) { rader.push(r); });
  let tecken = 0;
  rader.forEach(function (r) { tecken += r[1].length + 1; });
  return { nr: rad[2], rader: rader, tecken: tecken };
}

/** Gör om referatets HTML till rader. Rubriker i referatet hamnar en nivå under RH-numret. */
function _textrader(html) {
  const H = DocumentApp.ParagraphHeading;
  const niva = { 1: H.HEADING2, 2: H.HEADING3, 3: H.HEADING4, 4: H.HEADING5, 5: H.HEADING6, 6: H.HEADING6 };
  const text = html
    .replace(/\r/g, '')
    .replace(/<h([1-6])\b[^>]*>/gi, '\n\u0001$1')
    .replace(/<\/h[1-6]>|<\/?p\b[^>]*>|<br\s*\/?>|<\/?(div|li|tr|table|ul|ol|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  const rader = [];
  text.split('\n').forEach(function (rad) {
    let h = H.NORMAL;
    if (rad.charAt(0) === '\u0001') { h = niva[rad.charAt(1)] || H.NORMAL; rad = rad.slice(2); }
    rad = _ren(rad);
    if (rad) rader.push([h, rad]);
  });
  return rader;
}

function _ren(s) {
  return String(s)
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(Number(n)); })
    .replace(/&amp;/g, '&')
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

// --- Utlösare ------------------------------------------------------------------

/** Byter RH-samlingens utlösare (bygget var 5:e minut eller påfyllningen dagligen). Rör inte HD-samlingens. */
function _bytUtlosare(funktion) {
  const egna = ScriptApp.getProjectTriggers().filter(function (u) {
    return u.getHandlerFunction() === 'arbeta' || u.getHandlerFunction() === 'nya';
  });
  if (egna.length === 1 && egna[0].getHandlerFunction() === funktion) return;
  egna.forEach(function (u) { ScriptApp.deleteTrigger(u); });
  const ny = ScriptApp.newTrigger(funktion).timeBased();
  if (funktion === 'arbeta') ny.everyMinutes(5).create();
  else ny.everyDays(1).atHour(6).create();
}

// --- Komplettering ---------------------------------------------------------------

/**
 * Kontrollerar samlingarna mot API:et och köar det som saknas, så att bygget skriver in det.
 * API:ets sidbläddring kan hoppa över poster när många har samma publiceringstid. Därför
 * hämtas listan här i båda riktningarna tills antalet stämmer med API:ets eget totalantal.
 * Saknade RH läggs sist i årets dokument; saknade NJA-referat hamnar i en ny del för året.
 */
function kompletteraRh() {
  const p = PropertiesService.getScriptProperties();
  const rader = [];
  DOMSTOLAR.forEach(function (kod) {
    _allaPoster(kod).forEach(function (f) { const r = _indexrad(f); if (r) rader.push(r); });
  });
  const saknade = _koaSaknade(p, rader, '', 'klar_');
  if (saknade) _bytUtlosare('arbeta');
  Logger.log('RH: ' + rader.length + ' referat i API:et, ' + saknade + ' saknades i samlingen.');
}

function kompletteraHd() {
  const p = PropertiesService.getScriptProperties();
  const rader = [];
  _allaPoster('HDO').forEach(function (f) { const r = _hdIndexrad(f); if (r) rader.push(r); });
  const saknade = _koaSaknade(p, rader, 'hd_', 'hd_klar_');
  if (saknade) _hdUtlosare('hdArbeta');
  Logger.log('HD: ' + rader.length + ' referat i API:et, ' + saknade + ' saknades i samlingen.');
}

/** Alla publiceringar från en domstol (bara id och referatnummer), kontrollerat mot totalantalet. */
function _allaPoster(kod, medUppgifter) {
  const poster = {};
  let total = null;
  for (let varv = 0; varv < 6; varv++) {
    for (let sida = 0; sida < 300; sida++) {
      const svar = UrlFetchApp.fetch(BAS + '/api/v1/publiceringar?domstolkod=' + kod + '&pagesize=100&page=' + sida +
        '&sortorder=publiceringstid&asc=' + (varv % 2 === 0 ? 'true' : 'false'), { muteHttpExceptions: true });
      if (svar.getResponseCode() !== 200) throw new Error('API:et svarade HTTP ' + svar.getResponseCode() + ' för ' + kod);
      const huvuden = svar.getHeaders();
      Object.keys(huvuden).forEach(function (h) { if (h.toLowerCase() === 'x-total-count') total = Number(huvuden[h]); });
      const lista = JSON.parse(svar.getContentText('UTF-8'));
      lista.forEach(function (f) {
        poster[f.id] = !medUppgifter ? { id: f.id, referatNummerLista: f.referatNummerLista } :
          { id: f.id, referatNummerLista: f.referatNummerLista, domstol: f.domstol, avgorandedatum: f.avgorandedatum,
            malNummerLista: f.malNummerLista, benamning: f.benamning, sammanfattning: f.sammanfattning,
            lagrumLista: f.lagrumLista, nyckelordLista: f.nyckelordLista };
      });
      if (lista.length < 100) break;
    }
    if (total !== null && Object.keys(poster).length >= total) break;
  }
  const antal = Object.keys(poster).length;
  if (total === null) throw new Error('API:et angav inget totalantal för ' + kod);
  if (antal < total) throw new Error('Fick bara ' + antal + ' av ' + total + ' poster för ' + kod);
  return Object.keys(poster).map(function (k) { return poster[k]; });
}

/** Lägger de rader som inte finns i klar-listorna som ny arbetslista. Returnerar antalet. */
function _koaSaknade(p, rader, prefix, klarPrefix) {
  const klara = {};
  const sedda = {};
  const saknade = rader.filter(function (r) {
    const k = r[1] + ':' + r[2];
    if (sedda[k]) return false;
    sedda[k] = true;
    if (!klara[r[1]]) klara[r[1]] = JSON.parse(p.getProperty(klarPrefix + r[1]) || '[]');
    return klara[r[1]].indexOf(r[2]) < 0;
  });
  if (!saknade.length) return 0;
  saknade.sort(function (a, b) { return a[1] - b[1] || a[2] - b[2]; });
  for (let i = 0; i * 100 < saknade.length; i++) {
    p.setProperty(prefix + 'o_' + i, JSON.stringify(saknade.slice(i * 100, i * 100 + 100)));
  }
  const andring = {};
  andring[prefix + 'antal'] = String(saknade.length);
  andring[prefix + 'pos'] = '0';
  andring[prefix + 'fas'] = 'skriv';
  p.setProperties(andring);
  return saknade.length;
}

// --- Lagen.nu: notisfall och referat som saknas i API:et -----------------------------

const LN_LISTA_ID = '19RxCbP04yq-ExFBwsxhTX3EAd0v_EkXk'; // Word-listan "Rättsfall från HD och RH till och med år 2022"
const LN_BAS = 'https://lagen.nu/dom/';

/**
 * Läser Word-listan och köar det som inte finns i samlingarna: HD:s notisfall (som API:et inte
 * har alls) och enstaka referat som saknas där. Texterna hämtas sedan från lagen.nu av
 * lagenArbeta. Notisfallen hamnar i egna dokument ("NJA 2022 notisfall") i HD-mappen.
 * Kör den först när kompletteringen av RH och HD är klar.
 */
function lagenForbered() {
  const p = PropertiesService.getScriptProperties();
  const blob = DriveApp.getFileById(LN_LISTA_ID).getBlob().setContentType('application/zip');
  let xml = '';
  Utilities.unzip(blob).forEach(function (d) { if (d.getName() === 'word/document.xml') xml = d.getDataAsString('UTF-8'); });
  const klara = {};
  function finns(nyckel, nr) {
    if (!klara[nyckel]) klara[nyckel] = JSON.parse(p.getProperty(nyckel) || '[]');
    return klara[nyckel].indexOf(nr) >= 0;
  }
  const ko = [];
  const sedda = {};
  const udda = {};
  xml.split(/<\/w:p>/).forEach(function (stycke) {
    const s = stycke.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    let m, e = null;
    if ((m = /^NJA (\d{4}) not\.? ?(\d+)$/.exec(s))) { if (!finns('ln_klar_not_' + m[1], Number(m[2]))) e = ['not', Number(m[1]), Number(m[2])]; }
    else if ((m = /^NJA (\d{4}) s\.? ?(\d+)$/.exec(s))) { if (!finns('hd_klar_' + m[1], Number(m[2]))) e = ['nja', Number(m[1]), Number(m[2])]; }
    else if ((m = /^RH (\d{4}):(\d+)$/.exec(s))) { if (!finns('klar_' + m[1], Number(m[2]))) e = ['rh', Number(m[1]), Number(m[2])]; }
    else if (/^NJA \d{4} not/.test(s) && s.length < 40) udda[s] = 1;
    if (e && !sedda[e.join()]) { sedda[e.join()] = true; ko.push(e); }
  });
  ko.sort(function (a, b) { return a[0].localeCompare(b[0]) || a[1] - b[1] || a[2] - b[2]; });
  for (let i = 0; i * 150 < ko.length; i++) p.setProperty('ln_o_' + i, JSON.stringify(ko.slice(i * 150, i * 150 + 150)));
  p.setProperties({ ln_antal: String(ko.length), ln_pos: '0', ln_fas: ko.length ? 'skriv' : 'klar' });
  p.deleteProperty('ln_fel');
  if (ko.length) _lnUtlosare(true);
  const antal = { not: 0, nja: 0, rh: 0 };
  ko.forEach(function (e) { antal[e[0]]++; });
  Logger.log('Köat från lagen.nu: ' + antal.not + ' notisfall, ' + antal.nja + ' NJA-referat, ' + antal.rh + ' RH. Notisfall i annat format: ' +
    Object.keys(udda).length + ' ' + Object.keys(udda).slice(0, 15).join(' | '));
}

function lagenStatus() {
  const p = PropertiesService.getScriptProperties();
  const text = 'Lagen.nu: ' + (p.getProperty('ln_fas') || 'inte startat') + ' – ' + (p.getProperty('ln_pos') || 0) + ' av ' +
    (p.getProperty('ln_antal') || 0) + '. Kunde inte hämtas: ' + (p.getProperty('ln_fel') || 'inga');
  Logger.log(text);
  return text;
}

/** Hämtar de köade fallen från lagen.nu och skriver in dem. Körs var femte minut tills kön är tom. */
function lagenArbeta() {
  const las = LockService.getScriptLock();
  if (!las.tryLock(1000)) return;
  const p = PropertiesService.getScriptProperties();
  try {
    if (p.getProperty('ln_fas') !== 'skriv') { _lnUtlosare(false); return; }
    const start = Date.now();
    const antal = Number(p.getProperty('ln_antal'));
    let pos = Number(p.getProperty('ln_pos') || 0);
    const fel = [];
    let oppen = null;
    function stang() {
      if (!oppen) return;
      oppen.dok.saveAndClose();
      const a = { ln_pos: String(oppen.efter) };
      a[oppen.mal.dok] = JSON.stringify(oppen.info);
      a[oppen.mal.klar] = JSON.stringify(JSON.parse(p.getProperty(oppen.mal.klar) || '[]').concat(oppen.nr));
      p.setProperties(a);
      oppen = null;
    }
    while (pos < antal && Date.now() - start < 200000) {
      const del = JSON.parse(p.getProperty('ln_o_' + Math.floor(pos / 150)));
      const omgang = del.slice(pos % 150, pos % 150 + 4);
      const svar = UrlFetchApp.fetchAll(omgang.map(function (e) { return { url: _lnUrl(e), muteHttpExceptions: true }; }));
      for (let k = 0; k < omgang.length; k++) {
        const e = omgang[k];
        const kod = svar[k].getResponseCode();
        const rader = kod === 200 ? _lnRader(svar[k].getContentText('UTF-8'), _lnEtikett(e), _lnUrl(e)) : null;
        pos++;
        if (!rader) {
          fel.push(_lnEtikett(e) + ' (' + kod + ')');
          if (oppen) oppen.efter = pos;
          continue;
        }
        let tecken = 0;
        rader.forEach(function (r) { tecken += r[1].length + 1; });
        const mal = _lnMal(e);
        if (oppen && (oppen.mal.dok !== mal.dok || oppen.info.tecken + tecken > MAX_TECKEN)) stang();
        if (!oppen) {
          let info = JSON.parse(p.getProperty(mal.dok) || 'null');
          if (!info || (info.tecken > 0 && info.tecken + tecken > MAX_TECKEN)) info = _lnNyttDokument(mal, info ? info.del + 1 : 1);
          const dok = DocumentApp.openById(info.id);
          oppen = { mal: mal, info: info, dok: dok, kropp: dok.getBody(), nr: [], efter: pos };
        }
        rader.forEach(function (r) { oppen.kropp.appendParagraph(r[1]).setHeading(r[0]); });
        oppen.info.tecken += tecken;
        oppen.nr.push(e[2]);
        oppen.efter = pos;
      }
      Utilities.sleep(400); // snällt mot lagen.nu
    }
    stang();
    p.setProperty('ln_pos', String(pos));
    if (fel.length) p.setProperty('ln_fel', ((p.getProperty('ln_fel') || '') + ' ' + fel.join('; ')).trim().slice(0, 8000));
    if (pos >= antal) { p.setProperty('ln_fas', 'klar'); _lnUtlosare(false); }
  } finally {
    las.releaseLock();
  }
}

function _lnEtikett(e) {
  if (e[0] === 'not') return 'NJA ' + e[1] + ' not ' + e[2];
  if (e[0] === 'nja') return 'NJA ' + e[1] + ' s. ' + e[2];
  return 'RH ' + e[1] + ':' + e[2];
}

function _lnUrl(e) {
  if (e[0] === 'not') return LN_BAS + 'nja/' + e[1] + '_not_' + e[2];
  if (e[0] === 'nja') return LN_BAS + 'nja/' + e[1] + 's' + e[2];
  return LN_BAS + 'rh/' + e[1] + ':' + e[2];
}

/** Vilket dokument ett fall hör till och var det bokförs. */
function _lnMal(e) {
  if (e[0] === 'not') return { dok: 'ln_dok_not_' + e[1], klar: 'ln_klar_not_' + e[1], namn: 'NJA ' + e[1] + ' notisfall', mapp: HD_MAPP_ID,
    ingress: 'Högsta domstolens notisfall i NJA ' + e[1] + '. Texterna är hämtade från lagen.nu, eftersom domstolarnas öppna data saknar notisfallen.' };
  if (e[0] === 'nja') return { dok: 'hd_dok_' + e[1], klar: 'hd_klar_' + e[1], namn: 'NJA ' + e[1], mapp: HD_MAPP_ID,
    ingress: 'Högsta domstolens avgöranden refererade i NJA ' + e[1] + '. Den här delen är hämtad från lagen.nu.' };
  return { dok: 'dok_' + e[1], klar: 'klar_' + e[1], namn: 'RH ' + e[1], mapp: MAPP_ID,
    ingress: 'Rättsfall från hovrätterna ' + e[1] + '. Den här delen är hämtad från lagen.nu.' };
}

function _lnNyttDokument(mal, del) {
  const namn = mal.namn + (del > 1 ? ' (del ' + del + ')' : '');
  const dok = DocumentApp.create(namn);
  const kropp = dok.getBody();
  kropp.getParagraphs()[0].setText(namn);
  kropp.getParagraphs()[0].setHeading(DocumentApp.ParagraphHeading.TITLE);
  kropp.appendParagraph(mal.ingress).setHeading(DocumentApp.ParagraphHeading.NORMAL);
  dok.saveAndClose();
  DriveApp.getFileById(dok.getId()).moveTo(DriveApp.getFolderById(mal.mapp));
  return { id: dok.getId(), del: del, tecken: 0 };
}

/** Gör om en rättsfallssida från lagen.nu till rader. Returnerar null om sidan inte är rätt fall. */
function _lnRader(html, etikett, url) {
  const H = DocumentApp.ParagraphHeading;
  const i = html.indexOf('<main');
  const j = html.indexOf('</main>');
  if (i < 0 || j < i) return null;
  const main = html.slice(i, j).replace(/<(aside|script|style|svg|nav|button)\b[\s\S]*?<\/\1>/gi, '');
  const rubrik = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(main);
  if (!rubrik || _ren(rubrik[1]).replace(/\./g, '') !== etikett.replace(/\./g, '')) return null;
  const rader = [[H.HEADING1, etikett]];
  const meta = [];
  const dl = /<dl class="meta">([\s\S]*?)<\/dl>/i.exec(main);
  if (dl) {
    const par = /<dt>([\s\S]*?)<\/dt>\s*<dd>([\s\S]*?)<\/dd>/gi;
    let m;
    while ((m = par.exec(dl[1]))) if (_ren(m[1]) !== 'Källa') meta.push(_ren(m[1]) + ' ' + _ren(m[2]));
  }
  if (meta.length) rader.push([H.NORMAL, meta.join(' · ')]);
  const sam = /<p class="sammanfattning">([\s\S]*?)<\/p>/i.exec(main);
  if (sam && _ren(sam[1])) rader.push([H.NORMAL, 'Rubrik: ' + _ren(sam[1])]);
  const sokord = /<p class="sokord">([\s\S]*?)<\/p>/i.exec(main);
  if (sokord) rader.push([H.NORMAL, _ren(sokord[1].replace(/<\/span>/i, ': ').replace(/<\/a>/gi, '; ')).replace(/[;·\s]+$/, '').replace(/; · /g, '; ')]);
  rader.push([H.NORMAL, 'Källa: ' + url]);
  const slut = main.indexOf('</header>');
  const text = (slut < 0 ? main : main.slice(slut + 9)).replace(/<p class="sokord">[\s\S]*?<\/p>/i, '');
  _textrader(text).forEach(function (r) { rader.push(r); });
  return rader;
}

/** Lägger upp eller tar bort utlösaren för lagenArbeta. Rör inte de andra. */
function _lnUtlosare(pa) {
  const egna = ScriptApp.getProjectTriggers().filter(function (u) { return u.getHandlerFunction() === 'lagenArbeta'; });
  if (pa && egna.length === 1) return;
  egna.forEach(function (u) { ScriptApp.deleteTrigger(u); });
  if (pa) ScriptApp.newTrigger('lagenArbeta').timeBased().everyMinutes(5).create();
}

// --- Register: nummer, rubrik, lagrum och sökord för alla rättsfall --------------------

const UH_MAPP_ID = '1Qbbab3zf7CfIx5KSLT7CgCMpg2cZbzMn'; // Universalhjälpen
const REG_TITEL = { hd: 'Register NJA-referat', rh: 'Register RH', not: 'Register NJA notisfall' };
const REG_INGRESS = 'Register över rättsfall: nummer, domstol, datum, målnummer, domstolens rubrik, lagrum och sökord. ' +
  'Hela texterna finns i samlingarna Claude HD-samling och Claude RH-bevakning.';

/**
 * Bygger registret i mappen "Rättsfallsregister" i Universalhjälpen. Körs en gång per del.
 * Därefter läggs nya rättsfall in i registret samtidigt som de läggs in i samlingarna.
 * Körs en del om skapas nya dokument; de gamla får då tas bort för hand.
 */
function registerByggRh() {
  const p = PropertiesService.getScriptProperties();
  const poster = [];
  const finns = {};
  DOMSTOLAR.forEach(function (kod) {
    _allaPoster(kod, true).forEach(function (f) {
      const r = _indexrad(f);
      if (!r || finns[r[1] + ':' + r[2]]) return;
      finns[r[1] + ':' + r[2]] = true;
      poster.push({ ar: r[1], nr: r[2], etikett: 'RH ' + r[1] + ':' + r[2], rader: _regRader(f, '') });
    });
  });
  _regFranLagen(p, 'klar_', 'rh', finns, poster);
  Logger.log('Register RH: ' + poster.length + ' rättsfall i ' + _regBygg(p, 'rh', poster) + ' dokument.');
}

function registerByggHd() {
  const p = PropertiesService.getScriptProperties();
  const poster = [];
  const finns = {};
  _allaPoster('HDO', true).forEach(function (f) {
    const r = _hdIndexrad(f);
    if (!r || finns[r[1] + ':' + r[2]]) return;
    finns[r[1] + ':' + r[2]] = true;
    poster.push({ ar: r[1], nr: r[2], etikett: 'NJA ' + r[1] + ' s. ' + r[2], rader: _regRader(f, r[3] ? 'NJA ' + r[1] + ':' + r[3] : '') });
  });
  _regFranLagen(p, 'hd_klar_', 'nja', finns, poster);
  Logger.log('Register NJA-referat: ' + poster.length + ' rättsfall i ' + _regBygg(p, 'hd', poster) + ' dokument.');
}

/** Notisfallen läses ur notisdokumenten i HD-samlingen (de hämtades från lagen.nu). */
function registerByggNotiser() {
  const p = PropertiesService.getScriptProperties();
  const H = DocumentApp.ParagraphHeading;
  const poster = [];
  const filer = DriveApp.getFolderById(HD_MAPP_ID).searchFiles('title contains "notisfall"');
  while (filer.hasNext()) {
    let post = null;
    DocumentApp.openById(filer.next().getId()).getBody().getParagraphs().forEach(function (stycke) {
      const text = stycke.getText();
      const m = /^NJA (\d{4}) not (\d+)$/.exec(text);
      if (stycke.getHeading() === H.HEADING1 && m) {
        post = { ar: Number(m[1]), nr: Number(m[2]), etikett: text, rader: [], klar: false };
        poster.push(post);
      } else if (post && !post.klar && text) {
        post.rader.push(text.replace(/^Källa: /, ''));
        if (/^Källa: /.test(text)) post.klar = true;
      }
    });
  }
  Logger.log('Register NJA notisfall: ' + poster.length + ' notisfall i ' + _regBygg(p, 'not', poster) + ' dokument.');
}

/** Rättsfall som finns i samlingen men inte i API:et (hämtade från lagen.nu) läggs till i registret. */
function _regFranLagen(p, klarPrefix, typ, finns, poster) {
  p.getKeys().forEach(function (k) {
    if (k.indexOf(klarPrefix) !== 0 || !/^\d{4}$/.test(k.slice(klarPrefix.length))) return;
    const ar = Number(k.slice(klarPrefix.length));
    JSON.parse(p.getProperty(k)).forEach(function (nr) {
      if (finns[ar + ':' + nr]) return;
      const e = [typ, ar, nr];
      const svar = UrlFetchApp.fetch(_lnUrl(e), { muteHttpExceptions: true });
      const rader = svar.getResponseCode() === 200 ? _lnRader(svar.getContentText('UTF-8'), _lnEtikett(e), _lnUrl(e)) : null;
      if (!rader) return;
      const kort = [];
      for (let i = 1; i < rader.length; i++) {
        kort.push(rader[i][1].replace(/^Källa: /, ''));
        if (/^Källa: /.test(rader[i][1])) break;
      }
      finns[ar + ':' + nr] = true;
      poster.push({ ar: ar, nr: nr, etikett: _lnEtikett(e), rader: kort });
    });
  });
}

/** Uppgifterna om ett rättsfall från API:et, som textrader. */
function _regRader(f, extra) {
  const meta = [(f.domstol && f.domstol.domstolNamn) || ''];
  if (f.avgorandedatum) meta.push(f.avgorandedatum);
  if ((f.malNummerLista || []).length) meta.push('mål ' + f.malNummerLista.join(', '));
  if (extra) meta.push(extra);
  const benamning = _ren(f.benamning || '');
  if (benamning) meta.push(benamning);
  const rader = [meta.filter(Boolean).join(' · ')];
  if (f.sammanfattning) rader.push(_ren(f.sammanfattning));
  const lagrum = (f.lagrumLista || []).map(function (l) { return l.referens; }).filter(Boolean);
  if (lagrum.length) rader.push('Lagrum: ' + lagrum.join('; '));
  if ((f.nyckelordLista || []).length) rader.push('Sökord: ' + f.nyckelordLista.join('; '));
  rader.push(BAS + '/sok/publicering/' + f.id);
  return rader;
}

/** Skriver registerdokumenten för en del. Returnerar antalet dokument. */
function _regBygg(p, slag, poster) {
  poster.sort(function (a, b) { return a.ar - b.ar || a.nr - b.nr; });
  let html = [], tecken = 0, forsta = null, del = 0, info = null;
  function skriv(sista, oppet) {
    del++;
    const namn = REG_TITEL[slag] + ' ' + forsta + '–' + (oppet ? '' : sista);
    info = { id: _regSkapa(p, namn, html.join('\n')), del: del, tecken: tecken };
    html = []; tecken = 0; forsta = null;
  }
  poster.forEach(function (x, i) {
    let t = x.etikett.length + 2;
    x.rader.forEach(function (r) { t += r.length + 1; });
    if (html.length && tecken + t > MAX_TECKEN) skriv(poster[i - 1].ar, false);
    if (forsta === null) forsta = x.ar;
    html.push('<h3>' + _regEsc(x.etikett) + '</h3>' + x.rader.map(function (r) { return '<p>' + _regEsc(r) + '</p>'; }).join(''));
    tecken += t;
  });
  if (html.length) skriv(poster[poster.length - 1].ar, true);
  p.setProperty('reg_' + slag, JSON.stringify(info));
  return del;
}

/** Lägger ett nytt rättsfall sist i registret. Gör ingenting om registret inte är byggt; fel stoppar inte samlingen. */
function _regNytt(p, slag, etikett, f, extra) {
  try {
    let info = JSON.parse(p.getProperty('reg_' + slag) || 'null');
    if (!info) return;
    const rader = _regRader(f, extra);
    let tecken = etikett.length + 2;
    rader.forEach(function (r) { tecken += r.length + 1; });
    if (info.tecken + tecken > MAX_TECKEN) {
      const ar = /\d{4}/.exec(etikett)[0];
      info = { id: _regSkapa(p, REG_TITEL[slag] + ' ' + ar + '–', ''), del: info.del + 1, tecken: 0 };
    }
    const dok = DocumentApp.openById(info.id);
    const kropp = dok.getBody();
    kropp.appendParagraph(etikett).setHeading(DocumentApp.ParagraphHeading.HEADING3);
    rader.forEach(function (r) { kropp.appendParagraph(r).setHeading(DocumentApp.ParagraphHeading.NORMAL); });
    dok.saveAndClose();
    info.tecken += tecken;
    p.setProperty('reg_' + slag, JSON.stringify(info));
  } catch (e) {
    p.setProperty('reg_senastFel', new Date().toISOString() + ' ' + etikett + ' ' + String(e).slice(0, 200));
  }
}

function _regEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Skapar ett registerdokument i mappen Rättsfallsregister (som skapas vid behov). Returnerar dokumentets id. */
function _regSkapa(p, namn, html) {
  let mapp = p.getProperty('reg_mapp');
  if (!mapp) {
    mapp = DriveApp.getFolderById(UH_MAPP_ID).createFolder('Rättsfallsregister').getId();
    p.setProperty('reg_mapp', mapp);
  }
  const grans = 'grans' + Utilities.getUuid().replace(/-/g, '');
  const meta = { name: namn, mimeType: 'application/vnd.google-apps.document', parents: [mapp] };
  const kropp = Utilities.newBlob(
    '--' + grans + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
    '\r\n--' + grans + '\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n' +
    '<html><head><meta charset="UTF-8"></head><body><p style="font-size:20pt">' + _regEsc(namn) + '</p><p>' + REG_INGRESS + '</p>' +
    html + '</body></html>\r\n--' + grans + '--').getBytes();
  const svar = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'post',
    contentType: 'multipart/related; boundary=' + grans,
    payload: kropp,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  });
  if (svar.getResponseCode() !== 200) {
    throw new Error('Drive tog inte emot dokumentet ' + namn + ' (HTTP ' + svar.getResponseCode() + '): ' + svar.getContentText().slice(0, 200));
  }
  return JSON.parse(svar.getContentText()).id;
}
