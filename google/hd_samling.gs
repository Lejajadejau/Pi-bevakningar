/**
 * HD-samlingen – alla NJA-referat (1981 och framåt) i Google-dokument.
 *
 * Ligger i samma Apps Script-projekt som rh_samling.gs (RH-samlingen) och
 * använder dess hjälpfunktioner _textrader och _ren. Referaten hämtas från
 * domstolarnas öppna API och skrivs in i mappen "Claude HD-samling": ett
 * dokument per år ("NJA 1995"), uppdelat i flera ("NJA 1995 (del 2)") när ett
 * dokument närmar sig Googles gräns på cirka 1 020 000 tecken.
 *
 * Bygget skapar varje dokument i ett svep genom att ladda upp det som HTML till
 * Drive, vilket går mycket fortare än att skriva stycke för stycke. Avgöranden
 * som ännu inte har refererats i NJA finns bara som PDF i API:et och tas inte
 * med; de täcks av HD-bevakningen på Pi:n.
 *
 * Kom igång: kör hdStarta en gång. hdStatus visar hur långt bygget har kommit.
 * När bygget är klart kollar hdNya en gång per dygn efter nya referat.
 */

const HD_MAPP_ID = '1VzWVsrqJNb_q1JEzHnR-erEdZdmb5JzG';
const HD_BAS = 'https://rattspraxis.etjanst.domstol.se';
const HD_MAX_TECKEN = 850000;
const HD_TIDSGRANS_MS = 210 * 1000; // inget nytt dokument påbörjas efter 3,5 minuter
const HD_PER_OMGANG = 10;

// --- Det du kör själv -----------------------------------------------------------

function hdStarta() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('hd_fas')) p.setProperty('hd_fas', 'index');
  _hdUtlosare('hdArbeta');
  hdArbeta();
}

function hdStatus() {
  const p = PropertiesService.getScriptProperties();
  let text = 'Fas: ' + (p.getProperty('hd_fas') || 'inte startat');
  if (p.getProperty('hd_antal')) text += ' – ' + (p.getProperty('hd_pos') || 0) + ' av ' + p.getProperty('hd_antal') + ' referat inskrivna';
  if (p.getProperty('hd_senastFel')) text += '\nSenaste fel: ' + p.getProperty('hd_senastFel');
  Logger.log(text);
  return text;
}

// --- Bygget ---------------------------------------------------------------------

function hdArbeta() {
  const las = LockService.getScriptLock();
  if (!las.tryLock(1000)) return;
  const p = PropertiesService.getScriptProperties();
  try {
    const start = Date.now();
    if (p.getProperty('hd_fas') === 'index') _hdIndexera(p, start);
    if (p.getProperty('hd_fas') === 'skriv') _hdSkriv(p, start);
    if (p.getProperty('hd_fas') === 'klar') _hdUtlosare('hdNya');
    p.deleteProperty('hd_senastFel');
  } catch (e) {
    p.setProperty('hd_senastFel', new Date().toISOString() + ' ' + String(e).slice(0, 300));
    throw e;
  } finally {
    las.releaseLock();
  }
}

function _hdIndexera(p, start) {
  let sida = Number(p.getProperty('hd_ixSida') || 0);
  let delar = Number(p.getProperty('hd_ixDelar') || 0);
  let klart = false;
  while (!klart) {
    if (Date.now() - start > HD_TIDSGRANS_MS) return;
    const lista = _hdHamtaSida(sida, true);
    const rader = lista.map(_hdIndexrad).filter(Boolean);
    if (rader.length) {
      p.setProperty('hd_ix_' + delar, JSON.stringify(rader));
      delar++;
    }
    klart = lista.length < 100;
    sida++;
    p.setProperties({ hd_ixSida: String(sida), hd_ixDelar: String(delar) });
  }

  let alla = [];
  for (let i = 0; i < delar; i++) alla = alla.concat(JSON.parse(p.getProperty('hd_ix_' + i)));
  const sedda = {};
  alla = alla.filter(function (r) {
    const k = r[1] + ':' + r[2];
    if (sedda[k]) return false;
    sedda[k] = true;
    return true;
  });
  alla.sort(function (a, b) { return a[1] - b[1] || a[2] - b[2]; });
  // Gör plats först: skriptets egenskaper rymmer bara 500 kB. Går något fel härefter börjar indexeringen om.
  p.setProperties({ hd_ixSida: '0', hd_ixDelar: '0' });
  for (let i = 0; i < delar; i++) p.deleteProperty('hd_ix_' + i);
  _hdRensaRh(p);
  for (let i = 0; i * 100 < alla.length; i++) {
    p.setProperty('hd_o_' + i, JSON.stringify(alla.slice(i * 100, i * 100 + 100)));
  }
  p.setProperties({ hd_fas: 'skriv', hd_antal: String(alla.length), hd_pos: '0' });
}

/** Bygger ett dokument i taget: hämtar referat tills dokumentet är fullt eller året slut. */
function _hdSkriv(p, start) {
  const antal = Number(p.getProperty('hd_antal'));
  let pos = Number(p.getProperty('hd_pos') || 0);
  const delar = {};
  function rad(i) {
    const n = Math.floor(i / 100);
    if (!delar[n]) delar[n] = JSON.parse(p.getProperty('hd_o_' + n));
    return delar[n][i % 100];
  }

  while (pos < antal && Date.now() - start < HD_TIDSGRANS_MS) {
    const ar = rad(pos)[1];
    const forra = JSON.parse(p.getProperty('hd_dok_' + ar) || 'null');
    const del = forra ? forra.del + 1 : 1;
    const namn = 'NJA ' + ar + (del > 1 ? ' (del ' + del + ')' : '');
    const html = [_hdHuvud(namn, ar)];
    const sidor = [];
    let tecken = 0;
    let i = pos;
    let fullt = false;
    while (i < antal && !fullt && rad(i)[1] === ar) {
      const omgang = [];
      for (let j = i; j < antal && j < i + HD_PER_OMGANG && rad(j)[1] === ar; j++) omgang.push(rad(j));
      const svar = UrlFetchApp.fetchAll(omgang.map(function (r) {
        return { url: HD_BAS + '/api/v1/publiceringar/' + r[0], muteHttpExceptions: true };
      }));
      for (let k = 0; k < svar.length; k++) {
        if (svar[k].getResponseCode() !== 200) {
          throw new Error('Kunde inte hämta NJA ' + omgang[k][1] + ' s. ' + omgang[k][2] + ' (HTTP ' + svar[k].getResponseCode() + ')');
        }
        const b = _hdHtml(JSON.parse(svar[k].getContentText('UTF-8')), omgang[k]);
        if (sidor.length && tecken + b.tecken > HD_MAX_TECKEN) { fullt = true; break; }
        html.push(b.html);
        tecken += b.tecken;
        sidor.push(omgang[k][2]);
        i++;
      }
    }
    html.push('</body></html>');
    const id = _hdSkapaDokument(namn, html.join('\n'));
    const andring = { hd_pos: String(i) };
    andring['hd_dok_' + ar] = JSON.stringify({ id: id, del: del, tecken: tecken });
    andring['hd_klar_' + ar] = JSON.stringify(JSON.parse(p.getProperty('hd_klar_' + ar) || '[]').concat(sidor));
    p.setProperties(andring);
    pos = i;
  }
  if (pos >= antal) {
    p.setProperty('hd_fas', 'klar');
    for (let i = 0; i * 100 < antal; i++) p.deleteProperty('hd_o_' + i);
  }
}

/** Tar bort RH-byggets arbetslistor när det bygget är klart; de behövs inte längre. */
function _hdRensaRh(p) {
  if (p.getProperty('fas') !== 'klar') return;
  p.getKeys().forEach(function (k) { if (/^(o|ix)_\d+$/.test(k)) p.deleteProperty(k); });
}

// --- Den dagliga påfyllningen ----------------------------------------------------

function hdNya() {
  const las = LockService.getScriptLock();
  if (!las.tryLock(30000)) return;
  const p = PropertiesService.getScriptProperties();
  try {
    const perAr = {};
    _hdHamtaSida(0, false).forEach(function (f) {
      const r = _hdIndexrad(f);
      if (!r) return;
      const klara = JSON.parse(p.getProperty('hd_klar_' + r[1]) || '[]');
      if (klara.indexOf(r[2]) >= 0) return;
      (perAr[r[1]] = perAr[r[1]] || []).push(f);
    });
    Object.keys(perAr).sort().forEach(function (ar) {
      perAr[ar].sort(function (a, b) { return _hdIndexrad(a)[2] - _hdIndexrad(b)[2]; })
        .forEach(function (f) { _hdLaggTill(p, Number(ar), f); });
    });
    p.deleteProperty('hd_senastFel');
  } catch (e) {
    p.setProperty('hd_senastFel', new Date().toISOString() + ' ' + String(e).slice(0, 300));
    throw e;
  } finally {
    las.releaseLock();
  }
}

/** Lägger ett nytt referat sist i årets dokument (nytt dokument om det gamla är fullt). */
function _hdLaggTill(p, ar, f) {
  const H = DocumentApp.ParagraphHeading;
  const r = _hdIndexrad(f);
  const rader = [[H.HEADING1, 'NJA ' + r[1] + ' s. ' + r[2]]];
  _hdMeta(f, r).forEach(function (t) { rader.push([H.NORMAL, t]); });
  _textrader(f.innehall || '').forEach(function (x) { rader.push(x); });
  let tecken = 0;
  rader.forEach(function (x) { tecken += x[1].length + 1; });

  let info = JSON.parse(p.getProperty('hd_dok_' + ar) || 'null');
  if (!info || (info.tecken > 0 && info.tecken + tecken > HD_MAX_TECKEN)) {
    const del = info ? info.del + 1 : 1;
    const namn = 'NJA ' + ar + (del > 1 ? ' (del ' + del + ')' : '');
    info = { id: _hdSkapaDokument(namn, _hdHuvud(namn, ar) + '</body></html>'), del: del, tecken: 0 };
  }
  const dok = DocumentApp.openById(info.id);
  const kropp = dok.getBody();
  rader.forEach(function (x) { kropp.appendParagraph(x[1]).setHeading(x[0]); });
  dok.saveAndClose();
  _regNytt(p, 'hd', 'NJA ' + r[1] + ' s. ' + r[2], f, r[3] ? 'NJA ' + r[1] + ':' + r[3] : '');
  info.tecken += tecken;
  const andring = {};
  andring['hd_dok_' + ar] = JSON.stringify(info);
  andring['hd_klar_' + ar] = JSON.stringify(JSON.parse(p.getProperty('hd_klar_' + ar) || '[]').concat([r[2]]));
  p.setProperties(andring);
}

// --- Hämtning ------------------------------------------------------------------

function _hdHamtaSida(sida, aldstForst) {
  const url = HD_BAS + '/api/v1/publiceringar?domstolkod=HDO&pagesize=100&page=' + sida +
    '&sortorder=publiceringstid&asc=' + (aldstForst ? 'true' : 'false');
  const svar = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (svar.getResponseCode() !== 200) {
    throw new Error('Domstolarnas API svarade HTTP ' + svar.getResponseCode() + ' för HD, sida ' + sida);
  }
  const data = JSON.parse(svar.getContentText('UTF-8'));
  return Array.isArray(data) ? data : (data.publiceringLista || data.content || []);
}

/** [id, år, sida, löpnummer] för ett NJA-referat, annars null. */
function _hdIndexrad(f) {
  const lista = f.referatNummerLista || [];
  let rad = null;
  let lop = '';
  for (let i = 0; i < lista.length; i++) {
    const m = /^NJA\s+(\d{4})\s+s\.\s*(\d+)/.exec(lista[i]);
    if (m) rad = [f.id, Number(m[1]), Number(m[2])];
    const n = /^NJA\s+\d{4}:(\d+)/.exec(lista[i]);
    if (n) lop = n[1];
  }
  if (rad) rad.push(lop);
  return rad;
}

// --- Dokumenten -----------------------------------------------------------------

function _hdEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _hdHuvud(namn, ar) {
  return '<html><head><meta charset="UTF-8"></head><body>' +
    '<p style="font-size:26pt">' + _hdEsc(namn) + '</p>' +
    '<p>Högsta domstolens avgöranden refererade i NJA ' + ar + ', i sidordning. Hämtat från domstolarnas ' +
    'öppna data (Sök rättspraxis). Rubrik och referat är domstolens egen text.</p>';
}

/** Uppgifterna under rubriken, som textrader. */
function _hdMeta(f, r) {
  const rader = [];
  const meta = ['Högsta domstolen'];
  if (f.avgorandedatum) meta.push('avgörandedatum ' + f.avgorandedatum);
  if ((f.malNummerLista || []).length) meta.push('mål ' + f.malNummerLista.join(', '));
  if (r[3]) meta.push('NJA ' + r[1] + ':' + r[3]);
  rader.push(meta.join(' · '));
  const benamning = _ren(f.benamning || '');
  if (benamning) rader.push('Benämning: ' + benamning);
  if (f.sammanfattning) rader.push('Rubrik: ' + _ren(f.sammanfattning));
  const lagrum = (f.lagrumLista || []).map(function (l) { return l.referens; }).filter(Boolean);
  if (lagrum.length) rader.push('Lagrum: ' + lagrum.join('; '));
  if ((f.nyckelordLista || []).length) rader.push('Sökord: ' + f.nyckelordLista.join('; '));
  if ((f.forarbeteLista || []).length) rader.push('Förarbeten: ' + f.forarbeteLista.join('; '));
  const litteratur = (f.litteraturLista || []).map(function (l) {
    return [l.forfattare, l.titel].filter(Boolean).join(', ');
  }).filter(Boolean);
  if (litteratur.length) rader.push('Litteratur: ' + litteratur.join('; '));
  rader.push('Källa: ' + HD_BAS + '/sok/publicering/' + f.id);
  return rader;
}

/** Ett referat som HTML plus ungefärligt antal tecken. Rubriker i referatet flyttas ned en nivå. */
function _hdHtml(f, r) {
  const meta = _hdMeta(f, r);
  const text = String(f.innehall || '')
    .replace(/<(\/?)h([1-5])\b/gi, function (m, snedstreck, n) { return '<' + snedstreck + 'h' + (Number(n) + 1); })
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<\/?(figure|figcaption|script|style)\b[^>]*>/gi, '');
  const html = '<h1>NJA ' + r[1] + ' s. ' + r[2] + '</h1>\n' +
    meta.map(function (t) { return '<p>' + _hdEsc(t) + '</p>'; }).join('\n') + '\n' + text;
  return { html: html, tecken: meta.join(' ').length + text.replace(/<[^>]+>/g, '').length + 50 };
}

/** Skapar ett Google-dokument i mappen genom att ladda upp HTML till Drive. Returnerar dokumentets id. */
function _hdSkapaDokument(namn, html) {
  const grans = 'grans' + Utilities.getUuid().replace(/-/g, '');
  const meta = { name: namn, mimeType: 'application/vnd.google-apps.document', parents: [HD_MAPP_ID] };
  const kropp = Utilities.newBlob(
    '--' + grans + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
    '\r\n--' + grans + '\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n' + html +
    '\r\n--' + grans + '--').getBytes();
  const svar = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'post',
    contentType: 'multipart/related; boundary=' + grans,
    payload: kropp,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  });
  if (svar.getResponseCode() !== 200) {
    throw new Error('Drive tog inte emot dokumentet ' + namn + ' (HTTP ' + svar.getResponseCode() + '): ' +
      svar.getContentText().slice(0, 200));
  }
  return JSON.parse(svar.getContentText()).id;
}

// --- Utlösare ------------------------------------------------------------------

/** Byter HD-samlingens utlösare (bygget var 5:e minut eller påfyllningen dagligen). Rör inte RH-samlingens. */
function _hdUtlosare(funktion) {
  const egna = ScriptApp.getProjectTriggers().filter(function (u) {
    return u.getHandlerFunction() === 'hdArbeta' || u.getHandlerFunction() === 'hdNya';
  });
  if (egna.length === 1 && egna[0].getHandlerFunction() === funktion) return;
  egna.forEach(function (u) { ScriptApp.deleteTrigger(u); });
  const ny = ScriptApp.newTrigger(funktion).timeBased();
  if (funktion === 'hdArbeta') ny.everyMinutes(5).create();
  else ny.everyDays(1).atHour(7).create();
}
