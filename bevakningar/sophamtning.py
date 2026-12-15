"""Sophämtning – varning kvällen före hämtning.

Kvällen före en dag då kalendern (papperskvarnen) har en händelse som heter
"Sophämtning …" eller "Trädgårdsavfall …":

  * läser Sonos-högtalarna upp ett meddelande med en ElevenLabs-röst,
  * blinkar IKEA-lamporna (Dirigera) medan meddelandet läses upp,
  * kommer en ntfy-notis som vanligt.

Det som spelades på Sonos och lampornas lägen återställs efteråt.

Inställningar i config.local.json (se README):
  "sophamtning_ical":   hemlig iCal-adress till kalendern papperskvarnen@gmail.com
  "elevenlabs_nyckel":  API-nyckel från elevenlabs.io
  "elevenlabs_rost":    röstens id (voice id) i ElevenLabs
  "dirigera_ip", "dirigera_token": fylls i av --parkoppla
Valfritt:
  "sophamtning_klockslag": "19:00"
  "sophamtning_volym": 30
  "sophamtning_hogtalare": ["Kök", "Vardagsrum"]   (standard: alla)
  "sophamtning_lampor": ["Taklampa kök"]          (standard: alla)
  "elevenlabs_modell": "eleven_multilingual_v2"
  "elevenlabs_reserv_rost": röst som prövas om den vanliga nekas (standard: George, en grundröst
                            som gratiskontot får använda)
Om ElevenLabs inte fungerar alls läses meddelandet upp med Piper (svensk röst, körs på Pi:n).

Kommandon:
  ./venv/bin/python bevakningar/sophamtning.py --installera      allt på en gång: frågar efter nycklar, parkopplar och testar
  ./venv/bin/python bevakningar/sophamtning.py --parkoppla [IP]  koppla Pi:n till Dirigera-navet
  ./venv/bin/python bevakningar/sophamtning.py --lista           visa lampor och högtalare
  ./venv/bin/python bevakningar/sophamtning.py --visa            visa kommande hämtningar
  ./venv/bin/python bevakningar/sophamtning.py --testa           kör hela varningen nu
"""

import datetime as dt
import hashlib
import http.server
import json
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from functools import partial
from pathlib import Path
from zoneinfo import ZoneInfo

NAMN = "Sophämtning"
INTERVALL_MINUTER = 5
AKTIV = True
BEHOVER_WEBBLASARE = False
PRIORITET = "default"

STOCKHOLM = ZoneInfo("Europe/Stockholm")
ROT = Path(__file__).resolve().parent.parent
KONFIG = ROT / "config.local.json"
TILLSTAND = ROT / "state" / "sophamtning.json"
LJUDMAPP = ROT / "state" / "sophamtning_ljud"
FONSTER_TIMMAR = 2          # hur länge efter klockslaget varningen får komma (t.ex. om Pi:n var avstängd)
NYCKELORD = ("sophämtning", "trädgårdsavfall")

PAKET = {"dirigera": "dirigera", "soco": "soco", "icalendar": "icalendar",
         "recurring_ical_events": "recurring-ical-events", "zeroconf": "zeroconf"}


def _sakerstall_paket():
    """Installerar de bibliotek som behövs i Pi:ns venv första gången."""
    saknas = []
    for modul, paket in PAKET.items():
        try:
            __import__(modul)
        except ImportError:
            saknas.append(paket)
    if saknas:
        subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", *saknas], check=True)


_sakerstall_paket()

import icalendar  # noqa: E402
import recurring_ical_events  # noqa: E402


# ---------- hjälp ----------

def logg(text):
    print(time.strftime("%H:%M:%S"), text, flush=True)


def las_konfig():
    return json.loads(KONFIG.read_text(encoding="utf-8"))


def spara_konfig(andringar):
    konfig = las_konfig()
    konfig.update(andringar)
    tmp = KONFIG.with_suffix(".tmp")
    tmp.write_text(json.dumps(konfig, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(KONFIG)


def las_tillstand():
    try:
        return json.loads(TILLSTAND.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def spara_tillstand(data):
    TILLSTAND.parent.mkdir(exist_ok=True)
    TILLSTAND.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


# ---------- kalendern ----------

def hamtningar(konfig, fran, dagar):
    """Returnerar {datum: [rubrik, …]} för sop- och trädgårdshämtningar."""
    url = konfig.get("sophamtning_ical")
    if not url:
        raise RuntimeError("sophamtning_ical saknas i config.local.json")
    with urllib.request.urlopen(url, timeout=60) as svar:
        kalender = icalendar.Calendar.from_ical(svar.read())
    resultat = {}
    for handelse in recurring_ical_events.of(kalender).between(fran, fran + dt.timedelta(days=dagar)):
        rubrik = str(handelse.get("SUMMARY", "")).strip()
        if not any(ord_ in rubrik.lower() for ord_ in NYCKELORD):
            continue
        start = handelse.get("DTSTART").dt
        datum = start.astimezone(STOCKHOLM).date() if isinstance(start, dt.datetime) else start
        resultat.setdefault(datum, [])
        if rubrik not in resultat[datum]:
            resultat[datum].append(rubrik)
    return dict(sorted(resultat.items()))


def fraktion(rubrik):
    """'Sophämtning: Glas och metall (Kärl 3)' -> 'glas och metall'."""
    text = re.sub(r"\(.*?\)", "", rubrik)
    if ":" in text:
        text = text.split(":", 1)[1]
    text = text.strip(" -–")
    if not text:
        text = rubrik.split(":")[0]
    return text[0].lower() + text[1:] if text else "soporna"


def lista_text(delar):
    return delar[0] if len(delar) == 1 else ", ".join(delar[:-1]) + " samt " + delar[-1]


def meddelande(rubriker):
    delar = [fraktion(r) for r in rubriker]
    karl = "kärlet" if len(delar) == 1 else "kärlen"
    return f"Hej! I morgon hämtas {lista_text(delar)}. Glöm inte att ställa ut {karl} i kväll."


# ---------- ElevenLabs ----------

RESERV_ROST = "JBFqnCBsd6RMkjVDRZzb"   # George – ElevenLabs grundröst, tillåten på gratiskontot
PIPER_MODELL = "sv_SE-nst-medium"
PIPER_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/sv/sv_SE/nst/medium/"


def _elevenlabs(nyckel, rost, modell, text):
    namn = hashlib.sha1(f"{rost}|{modell}|{text}".encode()).hexdigest()[:16] + ".mp3"
    fil = LJUDMAPP / namn
    if fil.exists():
        return fil
    req = urllib.request.Request(
        f"https://api.elevenlabs.io/v1/text-to-speech/{rost}?output_format=mp3_44100_128",
        data=json.dumps({"text": text, "model_id": modell}).encode(),
        headers={"xi-api-key": nyckel, "Content-Type": "application/json", "Accept": "audio/mpeg"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as svar:
        data = svar.read()
    tmp = fil.with_suffix(".tmp")
    tmp.write_bytes(data)
    tmp.replace(fil)
    return fil


def _piper(text):
    """Svensk talsyntes direkt på Pi:n – används om ElevenLabs inte går."""
    import wave
    try:
        __import__("piper")
    except ImportError:
        subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "piper-tts"], check=True)
    try:
        from piper_tts import PiperVoice
    except ImportError:
        from piper import PiperVoice
    modellmapp = ROT / "state" / "piper"
    modellmapp.mkdir(parents=True, exist_ok=True)
    for andelse in (".onnx", ".onnx.json"):
        mal = modellmapp / (PIPER_MODELL + andelse)
        if not mal.exists():
            with urllib.request.urlopen(PIPER_URL + PIPER_MODELL + andelse, timeout=120) as svar:
                tmp = mal.with_suffix(".tmp")
                tmp.write_bytes(svar.read())
                tmp.replace(mal)
    fil = LJUDMAPP / (hashlib.sha1(f"piper|{text}".encode()).hexdigest()[:16] + ".wav")
    if fil.exists():
        return fil
    rost = PiperVoice.load(str(modellmapp / (PIPER_MODELL + ".onnx")))
    tmp = fil.with_suffix(".tmp")
    with wave.open(str(tmp), "wb") as wav:
        if hasattr(rost, "synthesize_wav"):
            rost.synthesize_wav(text, wav)
        else:
            rost.synthesize(text, wav)
    tmp.replace(fil)
    return fil


def tal_fil(konfig, text, problem=None):
    """Gör en ljudfil av texten: vald röst, sedan reservrösten, sist Piper."""
    LJUDMAPP.mkdir(parents=True, exist_ok=True)
    problem = problem if problem is not None else []
    nyckel = konfig.get("elevenlabs_nyckel")
    modell = konfig.get("elevenlabs_modell", "eleven_multilingual_v2")
    roster = []
    for rost in (konfig.get("elevenlabs_rost"), konfig.get("elevenlabs_reserv_rost", RESERV_ROST)):
        if rost and rost not in roster:
            roster.append(rost)
    if nyckel:
        for rost in roster:
            try:
                return _elevenlabs(nyckel, rost, modell, text)
            except Exception as fel:
                logg(f"ElevenLabs med röst {rost}: {fel}")
                problem.append(f"ElevenLabs-rösten {rost}: {fel}")
    try:
        return _piper(text)
    except Exception as fel:
        problem.append(f"Piper: {fel}")
        raise RuntimeError("ingen talsyntes fungerade") from fel


# ---------- Sonos ----------

def sonos_grupper(konfig):
    import soco
    zoner = soco.discover(timeout=8) or set()
    if not zoner:
        raise RuntimeError("hittade inga Sonos-högtalare i nätverket")
    valda = konfig.get("sophamtning_hogtalare")
    if valda:
        valda_lagt = {v.lower() for v in valda}
        zoner = {z for z in zoner if z.player_name.lower() in valda_lagt}
        if not zoner:
            raise RuntimeError(f"hittade inga av högtalarna {valda}")
    return {z.group.coordinator for z in zoner}


def egen_ip(mot):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((mot, 1400))
        return s.getsockname()[0]
    finally:
        s.close()


class _TystHanterare(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def spela_upp(konfig, fil):
    """Spelar filen på valda Sonos-grupper och återställer det som spelades."""
    from soco.snapshot import Snapshot

    koordinatorer = list(sonos_grupper(konfig))
    volym = int(konfig.get("sophamtning_volym", 30))
    server = http.server.ThreadingHTTPServer(
        ("0.0.0.0", 0), partial(_TystHanterare, directory=str(fil.parent)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    adress = f"http://{egen_ip(koordinatorer[0].ip_address)}:{server.server_port}/{fil.name}"

    sparat = []
    try:
        for k in koordinatorer:
            bild = Snapshot(k, snapshot_queue=False)
            bild.snapshot()
            volymer = {m: m.volume for m in k.group.members}
            sparat.append((k, bild, volymer))
            for m in k.group.members:
                m.volume = volym
            k.play_uri(adress, title="Sophämtning")
        time.sleep(3)
        slut = time.time() + 60
        while time.time() < slut:
            lagen = [k.get_current_transport_info()["current_transport_state"] for k, _, _ in sparat]
            if all(l != "PLAYING" and l != "TRANSITIONING" for l in lagen):
                break
            time.sleep(1)
    finally:
        for k, bild, volymer in sparat:
            try:
                bild.restore(fade=False)
                for m, v in volymer.items():
                    m.volume = v
            except Exception as fel:
                logg(f"Kunde inte återställa {k.player_name}: {fel}")
        server.shutdown()


# ---------- IKEA Dirigera ----------

def dirigera_hub(konfig):
    import dirigera
    if not konfig.get("dirigera_ip") or not konfig.get("dirigera_token"):
        raise RuntimeError("Dirigera är inte parkopplad – kör --parkoppla")
    return dirigera.Hub(token=konfig["dirigera_token"], ip_address=konfig["dirigera_ip"])


def valda_lampor(konfig, hub):
    lampor = [l for l in hub.get_lights() if l.is_reachable and "isOn" in l.capabilities.can_receive]
    valda = konfig.get("sophamtning_lampor")
    if valda:
        valda_lagt = {v.lower() for v in valda}
        lampor = [l for l in lampor if (l.attributes.custom_name or "").lower() in valda_lagt]
    return lampor


ANROP_TIDSGRANS = 5      # sekunder per lampanrop
BLINK_PAUS = 1.5         # sekunder mellan varje växling


def _med_tidsgrans(funktion, *argument):
    """Kör ett anrop till navet men väntar högst ANROP_TIDSGRANS sekunder."""
    resultat = {}

    def kor():
        try:
            resultat["varde"] = funktion(*argument)
        except Exception as fel:
            resultat["fel"] = fel

    t = threading.Thread(target=kor, daemon=True)
    t.start()
    t.join(ANROP_TIDSGRANS)
    if t.is_alive():
        raise TimeoutError("navet svarade inte")
    if "fel" in resultat:
        raise resultat["fel"]
    return resultat.get("varde")


def blinka(konfig, stopp):
    """Blinkar lamporna en i taget tills stopp sätts och återställer sedan av/på.

    Returnerar namnen på lampor som inte gick att återställa."""
    hub = dirigera_hub(konfig)
    lampor = valda_lampor(konfig, hub)
    ursprung = {l.id: l.attributes.is_on for l in lampor}
    namn = {l.id: l.attributes.custom_name or l.id for l in lampor}

    def satt(lampa, pa):
        try:
            _med_tidsgrans(lampa.set_light, pa)
        except Exception as fel:
            logg(f"Lampa {namn[lampa.id]}: {fel}")

    try:
        vant = False
        borjan = time.time()
        while not stopp.is_set() and time.time() - borjan < 60:
            vant = not vant
            for l in lampor:
                satt(l, (not ursprung[l.id]) if vant else ursprung[l.id])
            stopp.wait(BLINK_PAUS)
    finally:
        # Återställ och kontrollera – upp till fyra varv
        kvar = list(lampor)
        for varv in range(4):
            time.sleep(1 if varv == 0 else 3)
            fel_lage = []
            for l in kvar:
                try:
                    aktuell = _med_tidsgrans(hub.get_light_by_id, l.id)
                    if aktuell.attributes.is_on != ursprung[l.id]:
                        satt(aktuell, ursprung[l.id])
                        fel_lage.append(aktuell)
                except Exception as fel:
                    logg(f"Kontroll av {namn[l.id]}: {fel}")
                    fel_lage.append(l)
            kvar = fel_lage
            if not kvar:
                break
        # sista kontrollen efter sista försöket
        ej_aterstallda = []
        for l in kvar:
            try:
                if _med_tidsgrans(hub.get_light_by_id, l.id).attributes.is_on != ursprung[l.id]:
                    ej_aterstallda.append(namn[l.id])
            except Exception:
                ej_aterstallda.append(namn[l.id])
    return ej_aterstallda


# ---------- själva varningen ----------

def varna(konfig, text):
    """Läser upp texten och blinkar samtidigt. Returnerar en lista med problem."""
    problem = []
    stopp = threading.Event()
    blinkresultat = {}

    def blinktrad():
        try:
            ej = blinka(konfig, stopp)
            if ej:
                problem.append("lamporna gick inte att återställa: " + ", ".join(ej))
        except Exception as fel:
            problem.append(f"lamporna: {fel}")

    trad = threading.Thread(target=blinktrad)
    trad.start()
    try:
        tal_problem = []
        try:
            fil = tal_fil(konfig, text, tal_problem)
        except Exception:
            problem.extend(tal_problem)
            raise
        if tal_problem:
            logg("Talsyntes med reserv: " + "; ".join(tal_problem))
        spela_upp(konfig, fil)
    except Exception as fel:
        problem.append(f"uppläsningen: {fel}")
        stopp.wait(8)  # blinka en stund ändå
    finally:
        stopp.set()
        trad.join()
    return problem


def klockslag(konfig):
    h, m = konfig.get("sophamtning_klockslag", "19:00").split(":")
    return dt.time(int(h), int(m))


def kontrollera(_webblasare):
    konfig = las_konfig()
    if not konfig.get("sophamtning_ical"):
        return []  # inte inställd än
    nu = dt.datetime.now(STOCKHOLM)
    start = dt.datetime.combine(nu.date(), klockslag(konfig), STOCKHOLM)
    if not (start <= nu < start + dt.timedelta(hours=FONSTER_TIMMAR)):
        return []
    tillstand = las_tillstand()
    if tillstand.get("senast") == nu.date().isoformat():
        return []

    imorgon = nu.date() + dt.timedelta(days=1)
    rubriker = hamtningar(konfig, imorgon, 1).get(imorgon, [])
    if "--test" in sys.argv:
        logg(f"Testläge – skulle ha varnat för: {rubriker or 'ingenting'}")
        return []
    tillstand["senast"] = nu.date().isoformat()
    spara_tillstand(tillstand)
    if not rubriker:
        return []

    text = meddelande(rubriker)
    problem = varna(konfig, text)
    notis = text.replace("Hej! ", "")
    if problem:
        notis += "\n(Fungerade inte: " + "; ".join(problem) + ")"
    return [{"id": f"sop-{imorgon.isoformat()}", "titel": "🗑️ Sophämtning i morgon", "text": notis}]


# ---------- kommandon ----------

def hitta_dirigera():
    from zeroconf import ServiceBrowser, Zeroconf
    hittade = []

    class Lyssnare:
        def add_service(self, zc, typ, namn):
            info = zc.get_service_info(typ, namn)
            if info and info.parsed_addresses():
                hittade.append(info.parsed_addresses()[0])

        def update_service(self, *a):
            pass

        def remove_service(self, *a):
            pass

    zc = Zeroconf()
    try:
        ServiceBrowser(zc, "_ihsp._tcp.local.", Lyssnare())
        time.sleep(5)
    finally:
        zc.close()
    return hittade[0] if hittade else None


def parkoppla(ip=None):
    from dirigera.hub.auth import ALPHABET, CODE_LENGTH, get_token, random_code, send_challenge
    ip = ip or hitta_dirigera()
    if not ip:
        print("Hittade inte Dirigera-navet automatiskt. Kör igen med navets IP-adress, t.ex. --parkoppla 192.168.1.50")
        return
    print(f"Dirigera-navet hittat på {ip}.")
    verifierare = random_code(ALPHABET, CODE_LENGTH)
    kod = send_challenge(ip, verifierare)
    input("Tryck nu på knappen på undersidan av Dirigera-navet och sedan Enter här (inom 60 sekunder) … ")
    token = get_token(ip, kod, verifierare)
    spara_konfig({"dirigera_ip": ip, "dirigera_token": token})
    print("Klart – Pi:n är kopplad till Dirigera. Prova med --lista.")


def installera():
    """Frågar efter det som behövs, sparar i config.local.json och parkopplar Dirigera."""
    konfig = las_konfig()
    print("Inställning av sophämtningsvarningen. Tryck bara Enter för att behålla ett befintligt värde.\n")
    fragor = [
        ("sophamtning_ical", "Hemlig iCal-adress för papperskvarnen-kalendern"),
        ("elevenlabs_nyckel", "ElevenLabs API-nyckel"),
        ("elevenlabs_rost", "ElevenLabs röst-id (voice id)"),
    ]
    andringar = {}
    for nyckel, fraga in fragor:
        finns = " [finns redan]" if konfig.get(nyckel) else ""
        svar = input(f"{fraga}{finns}: ").strip()
        if svar:
            andringar[nyckel] = svar
    if andringar:
        spara_konfig(andringar)
    if not las_konfig().get("dirigera_token") or input("Parkoppla Dirigera på nytt? (j/N) ").lower() == "j":
        parkoppla()
    print()
    visa()
    print()
    lista()
    if input("\nKöra ett test nu (lamporna blinkar och Sonos pratar)? (j/N) ").lower() == "j":
        testa()


def lista():
    konfig = las_konfig()
    try:
        hub = dirigera_hub(konfig)
        print("IKEA-lampor:")
        for l in hub.get_lights():
            print(f"  {l.attributes.custom_name!r:30} {'på' if l.attributes.is_on else 'av'}"
                  f"{'' if l.is_reachable else '  (nås inte)'}")
    except Exception as fel:
        print(f"IKEA: {fel}")
    try:
        import soco
        print("Sonos-högtalare:")
        for z in sorted(soco.discover(timeout=8) or [], key=lambda z: z.player_name):
            print(f"  {z.player_name}")
    except Exception as fel:
        print(f"Sonos: {fel}")


def visa():
    konfig = las_konfig()
    for datum, rubriker in hamtningar(konfig, dt.date.today(), 45).items():
        print(datum.isoformat(), "–", "; ".join(rubriker))
        print("    ", meddelande(rubriker))


def testa():
    konfig = las_konfig()
    text = "Hej! Det här är ett test av sophämtningsvarningen. I morgon hämtas glas och metall."
    problem = varna(konfig, text)
    print("Klart." if not problem else "Problem: " + "; ".join(problem))


if __name__ == "__main__":
    if "--installera" in sys.argv:
        installera()
    elif "--parkoppla" in sys.argv:
        i = sys.argv.index("--parkoppla")
        parkoppla(sys.argv[i + 1] if len(sys.argv) > i + 1 else None)
    elif "--lista" in sys.argv:
        lista()
    elif "--visa" in sys.argv:
        visa()
    elif "--testa" in sys.argv:
        testa()
    else:
        print(__doc__)
