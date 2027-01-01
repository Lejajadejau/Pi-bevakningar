"""Vinterträdgården, Storhogna Högfjällshotell – lediga middagsbord för 5.

Tisdag–torsdag 5–7 januari 2027, starttid senast 19.30. Sällskapet är 10
personer som ska boka två bord för 5 (två bokningar), så bevakningen söker
på 5 personer. ResDiary visar bara att minst ett bord är ledigt, inte hur
många. Läser samma öppna API som restaurangens bokningssida och bokar inget.
Datum som passerat hoppas över, så efter den 7 januari händer inget mer.
"""

import json
import urllib.parse
import urllib.request
from datetime import date, datetime

NAMN = "Vinterträdgården – bord för 5"
INTERVALL_MINUTER = 5
AKTIV = True
BEHOVER_WEBBLASARE = False
PRIORITET = "high"

DATUM = ["2027-01-05", "2027-01-06", "2027-01-07"]
ANTAL = 5
TIDIGAST = "16:00"
SENAST = "19:30"

# Middagen ("3-rättersmiddag") bokas under detta id. Tider utan det syns i API:et
# (t.ex. 17.00 och frukosttider) men går inte att välja på bokningssidan.
MIDDAG_ID = 267329

RESTAURANG = urllib.parse.quote("Vinterträdgården")
API = f"https://booking.resdiary.com/api/Restaurant/{RESTAURANG}/AvailabilitySearch"
BOKA = f"https://booking.resdiary.com/widget/Standard/{RESTAURANG}/65507"
DAGAR = ["mån", "tis", "ons", "tors", "fre", "lör", "sön"]


def hamta(datum):
    fraga = urllib.parse.urlencode({
        "date": datum, "covers": ANTAL, "channelCode": "ONLINE",
        "areaId": 0, "availabilityType": "Reservation",
    })
    req = urllib.request.Request(
        f"{API}?{fraga}",
        headers={"User-Agent": "Mozilla/5.0 (X11; Linux aarch64) pi-bevakningar",
                 "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as svar:
        data = json.loads(svar.read().decode("utf-8"))
    if "TimeSlots" not in data:
        raise RuntimeError("ResDiary svarade utan tider – sidan kan ha ändrats.")
    return [t["TimeSlot"][11:16] for t in data["TimeSlots"]
            if any(p.get("Id") == MIDDAG_ID if isinstance(p, dict) else p == MIDDAG_ID
                   for p in t.get("AvailablePromotions") or [])]


def kontrollera(webblasare):
    fynd = []
    for datum in DATUM:
        if datum < date.today().isoformat():
            continue
        d = datetime.strptime(datum, "%Y-%m-%d")
        for tid in hamta(datum):
            if TIDIGAST <= tid <= SENAST:
                fynd.append({
                    "id": f"vintertradgarden-{datum}-{tid}",
                    "text": f"{DAGAR[d.weekday()]} {d.day}/{d.month} kl. {tid.replace(':', '.')}",
                    "url": BOKA,
                })
    return fynd


if __name__ == "__main__":
    for f in kontrollera(None):
        print(f["text"])
    print("Klart.")
