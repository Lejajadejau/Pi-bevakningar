"""Hovrätterna – nya refererade avgöranden (RH).

Läser domstolarnas öppna API för "Sök rättspraxis"
(https://rattspraxis.etjanst.domstol.se/api/v1/publiceringar) för de sex
hovrätterna och plockar ut publiceringar med ett RH-nummer. Notisen innehåller
RH-numret, hovrätten och domstolens egen rubrik. Ingen AI-sammanfattning görs.

Hela referatet läggs in i samlingen i Drive-mappen "Claude RH-bevakning" av ett
Apps Script i Google-kontot (google/rh_samling.gs), som hämtar texten själv en
gång per dygn. Pi:n skickar alltså bara notisen.

Fristående kommando:
  ./venv/bin/python bevakningar/rh_avgoranden.py --senaste
        visar de fem senast publicerade RH-referaten
"""

import json
import re
import urllib.parse
import urllib.request

NAMN = "RH – nytt referat"
INTERVALL_MINUTER = 24 * 60  # en gång per dygn
AKTIV = True
BEHOVER_WEBBLASARE = False
PRIORITET = "default"

# Bara referat publicerade från och med bevakningens start räknas som nya.
STARTTID = "2026-12-04T00:00:00"

BAS = "https://rattspraxis.etjanst.domstol.se"
API = BAS + "/api/v1/publiceringar"
LANK = BAS + "/sok/publicering/{id}"
MAPP = "https://drive.google.com/drive/folders/1eSCyXwLzf-HbV8sOyKX8cbNGWWmSDREB"

DOMSTOLAR = ["HSV", "HGO", "HSB", "HVS", "HNN", "HON", "HYOD"]  # HYOD = Svea hovrätts hyresrättsliga avgöranden
PER_DOMSTOL = 30
RH = re.compile(r"^RH\s+\d{4}:\d+")


def _hamta_publiceringar(kod, antal=PER_DOMSTOL):
    parametrar = urllib.parse.urlencode({
        "domstolkod": kod,
        "pagesize": antal,
        "sortorder": "publiceringstid",
        "asc": "false",
    })
    req = urllib.request.Request(f"{API}?{parametrar}", headers={"User-Agent": "pi-bevakningar"})
    with urllib.request.urlopen(req, timeout=60) as svar:
        data = json.loads(svar.read().decode("utf-8"))
    if isinstance(data, dict):  # tål om API:et skulle börja svara med ett omslag
        data = data.get("publiceringLista") or data.get("content") or []
    return data


def _rh_nummer(p):
    for ref in p.get("referatNummerLista") or []:
        if RH.match(ref):
            return ref
    return None


def _senaste():
    """Alla RH-referat bland de senaste publiceringarna, nyast först."""
    referat = []
    for kod in DOMSTOLAR:
        for p in _hamta_publiceringar(kod):
            nummer = _rh_nummer(p)
            if nummer:
                referat.append((nummer, p))
    referat.sort(key=lambda r: r[1].get("publiceringstid") or "", reverse=True)
    return referat


def _notistext(nummer, p):
    hovratt = (p.get("domstol") or {}).get("domstolNamn") or "Hovrätt"
    rubrik = " ".join((p.get("sammanfattning") or "").split()) or "(Ingen rubrik inlagd.)"
    if len(rubrik) > 900:
        rubrik = rubrik[:900].rsplit(" ", 1)[0] + " …"
    mal = ", ".join(p.get("malNummerLista") or [])
    rader = [f"{nummer} – {hovratt}", rubrik]
    rader.append(f"Avgjort {p.get('avgorandedatum') or 'okänt datum'}" + (f", mål {mal}." if mal else "."))
    rader.append("Referatet läggs in i mappen Claude RH-bevakning inom ett dygn.\n")
    return "\n".join(rader)


def kontrollera(webblasare):
    return [
        {"id": "rh-" + p["id"], "titel": f"⚖️ {nummer}", "text": _notistext(nummer, p),
         "url": LANK.format(id=p["id"])}
        for nummer, p in _senaste()
        if (p.get("publiceringstid") or "") >= STARTTID
    ]


def _main():
    senaste = _senaste()
    if not senaste:
        print("Hittade inga RH-referat i API:et.")
        return
    for nummer, p in senaste[:5]:
        print(_notistext(nummer, p))
        print(LANK.format(id=p["id"]))
        print("-" * 60)


if __name__ == "__main__":
    _main()
