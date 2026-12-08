# Pi-bevakningar

Automatiska bevakningar som körs på en Raspberry Pi och skickar pushnotiser
till mobilen via appen **ntfy** när något nytt dyker upp.

- `bevaka.py` – motorn. Kör de bevakningar som är på tur och minns vad som redan rapporterats.
- `bevakningar/` – en fil per bevakning. Nya filer här plockas upp automatiskt.
- `kor.sh` – hämtar senaste versionen från GitHub och kör motorn (körs var femte minut).
- `installera.sh` – engångsinstallation på Pi:n.

Pi:n hämtar ändringar från GitHub automatiskt, så nya bevakningar börjar gälla
inom fem minuter utan att någon rör Pi:n.

## Installation på Pi:n (en gång)

Kräver Raspberry Pi OS **64-bit**. Kontrollera med `uname -m` – det ska stå `aarch64`.

**1. Skapa en nyckel som ger Pi:n läsrätt till arkivet**

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/pi_bevakningar
cat ~/.ssh/pi_bevakningar.pub
```

Kopiera raden som skrivs ut. Gå på GitHub till arkivet → **Settings → Deploy keys →
Add deploy key**. Klistra in raden, döp den till `raspberry`, och låt *Allow write
access* vara **avbockad**. Spara.

**2. Hämta arkivet**

```bash
cat >> ~/.ssh/config <<'EOF'
Host github-bevakningar
  HostName github.com
  User git
  IdentityFile ~/.ssh/pi_bevakningar
  IdentitiesOnly yes
EOF
git clone github-bevakningar:Lejajadejau/pi-bevakningar.git ~/pi-bevakningar
```

Svara `yes` om den frågar om GitHubs fingeravtryck.

**3. Installera**

```bash
cd ~/pi-bevakningar
bash installera.sh
```

Det tar några minuter. När den är klar skrivs ett **ntfy-ämne** ut,
t.ex. `bevakning-3fa9…`.

**4. Prenumerera i ntfy-appen**

Öppna ntfy på mobilen → **+** → skriv in ämnet exakt → Subscribe.
Ämnet fungerar som ett lösenord: den som känner till det kan läsa notiserna,
så dela det inte.

## Bra att kunna

| Vad | Kommando |
|---|---|
| Testa alla bevakningar nu, utan notiser | `cd ~/pi-bevakningar && ./kor.sh --alla --test` |
| Köra alla bevakningar nu, med notiser | `./kor.sh --alla` |
| Skicka en testnotis | `curl -d "Test" ntfy.sh/DITT-ÄMNE` |
| Se loggen | `journalctl -u pi-bevakningar -n 50` |
| Pausa allt | `sudo systemctl stop pi-bevakningar.timer` |
| Starta igen | `sudo systemctl start pi-bevakningar.timer` |

En enskild bevakning pausas genom att sätta `AKTIV = False` i dess fil.

## Skriva en ny bevakning

Lägg en fil i `bevakningar/`:

```python
NAMN = "Läsbart namn"
INTERVALL_MINUTER = 60
AKTIV = True
BEHOVER_WEBBLASARE = False   # True ger en Chromium-webbläsare (Playwright)

def kontrollera(webblasare):
    # Returnera en lista med fynd. Bara fynd med nytt id ger notis.
    return [{"id": "unik-nyckel", "text": "Kort text i notisen", "url": "https://..."}]
```

Om en bevakning går fel skickas högst en varningsnotis per dygn.

## HD-bevakningen och Google-dokumentet

`bevakningar/hd_avgoranden.py` kollar en gång per dygn domstolarnas öppna API
(Sök rättspraxis) efter nya avgöranden från Högsta domstolen. Bara prejudikat
räknas – prövningstillstånd och senare NJA-referat hoppas över.

För varje nytt avgörande hämtas hela avgörandet som PDF och sammanfattas av
Claude via Anthropics API (eller Googles Gemini om bara en Gemini-nyckel finns) (fråga, bakgrund, HD:s bedömning, utgång, betydelse, skiljaktiga).
Notisen får en kort sammanfattning och hela sammanfattningen skrivs in överst i
Google-dokumentet *Claude HD-bevakning* via ett litet Apps Script i dokumentet
(`google/hd_dokument.gs`). Varje avgörande sammanfattas bara en gång.

Inställningar på Pi:n, i `config.local.json`:

```json
"hd_dokument_url": "webbapp-adressen från Apps Script (slutar med /exec)",
"hd_dokument_nyckel": "samma hemliga nyckel som i skriptet",
"claude_nyckel": "API-nyckel från platform.claude.com (sk-ant-usr-… eller sk-ant-api…)",
"claude_arbetsyta": "valfritt, arbetsytans id (wrkspc_…) om nyckeln inte är knuten till en arbetsyta",
"claude_modell": "valfritt, standard claude-opus-5-5"
```

Sedan 16 november 2026 är `claude_nyckel` nyckeln *raspberry* i papperskvarnen-kontots Console-organisation
(Johan's Individual Org), där Max-abonnemangets månadskrediter ingår. Den tidigare nyckeln (wellanjohan-kontot,
med köpta krediter) ligger kvar som `claude_nyckel_reserv` i `config.local.json`.

Utan nyckel används HD:s egen korta sammanfattning. Om något går fel
kommer notisen ändå, Pi:n försöker igen nästa dygn och varnar högst en gång per dygn.

| Vad | Kommando |
|---|---|
| Visa de tre senaste HD-avgörandena | `./venv/bin/python bevakningar/hd_avgoranden.py --senaste` |
| Prova sammanfattning av det senaste | `./venv/bin/python bevakningar/hd_avgoranden.py --testa` |
| Fyll på dokumentet med alla avgöranden sedan ett datum | `./venv/bin/python bevakningar/hd_avgoranden.py --fyll-pa 2026-09-01` |

### När dokumentet blir fullt

Ett Google-dokument rymmer högst cirka 1 020 000 tecken (ungefär 110 avgöranden).
Pi:n räknar tecknen och skickar en notis vid 80 % och 95 %. Överenskommet: vid
80 %-varningen byggs automatiskt dokumentbyte in – Apps Script skapar ett nytt
dokument i samma Drive-mapp (t.ex. "Claude HD-bevakning 2") när det gamla är fullt,
och Pi:n skickar en notis om att det nya ska läggas till som källa i NotebookLM.

## RH-bevakningen och RH-samlingen

`bevakningar/rh_avgoranden.py` kollar en gång per dygn domstolarnas öppna API efter
nya refererade hovrättsavgöranden (RH) från de sex hovrätterna. Notisen innehåller
RH-numret, hovrätten och domstolens egen rubrik. Ingen AI-sammanfattning görs och
inga inställningar behövs i `config.local.json`.

Samlingen med alla RH (1993 och framåt, hela referaten) ligger i Drive-mappen
*Claude RH-bevakning*, ett Google-dokument per år. Den byggs och fylls på av ett
fristående Apps Script i Google-kontot (`google/rh_samling.gs`), som hämtar texten
direkt från API:et en gång per dygn. Pi:n skickar alltså bara notisen.

| Vad | Kommando |
|---|---|
| Visa de fem senaste RH-referaten | `./venv/bin/python bevakningar/rh_avgoranden.py --senaste` |

I Apps Script: `starta` sätter igång bygget (körs en gång), `status` visar hur långt det har kommit.

### HD-samlingen

I samma Apps Script-projekt ligger `google/hd_samling.gs`, som på samma sätt samlar alla
NJA-referat (1981 och framåt) i Drive-mappen *Claude HD-samling*, ett eller flera dokument
per år. `hdStarta` sätter igång bygget, `hdStatus` visar läget, och därefter kollar skriptet
en gång per dygn efter nya referat. Avgöranden som ännu inte refererats i NJA finns bara som
PDF i API:et och tas inte med där; de täcks av HD-bevakningen ovan.

## Helgtips

`bevakningar/helgtips.py` skickar varje lördag cirka kl. 09 en notis med 6–8 helgtips
för Stockholm i stil med DN På Stan, anpassade efter vädret. Claude söker själv fram
vad som händer just den helgen (Anthropics API med webbsökning, nyckeln `claude_nyckel`).
Tipsen sparas också i `state/helgtips/`. Kostnad: några kronor per helg.

| Vad | Kommando |
|---|---|
| Ta fram tips för kommande helg nu (ingen notis) | `./venv/bin/python bevakningar/helgtips.py --testa` |

## Flygfynd

`bevakningar/flygfynd.py` letar efter riktigt billiga helgresor i Europa för familjen:
ut lördag förmiddag (05–12), hem söndag eftermiddag (14.30–21), från Arlanda eller Skavsta,
fyra vuxenbiljetter. Notis kommer **bara** när totalpriset för alla fyra tur och retur
ligger under gränsen (standard 4 000 kr). Annars hörs ingenting.

Priserna kommer från Google Flights via SerpApi. En sökning per helg ger de billigaste
resmålen i Europa; de som ser billiga ut kontrolleras sedan med en riktig sökning för fyra
personer med rätt tider. Varje helg de närmaste cirka två månaderna kollas var tredje dag,
med högst två fördjupade kontroller per dygn – ungefär 100–140 sökningar i månaden, så att
gratisnivån (250) räcker även för Fitouflyg. Bevakningen pausar själv om kontot börjar ta slut.

Inställningar i `config.local.json` (nyckeln ska **aldrig** in i arkivet, det är offentligt):

```json
"serpapi_nyckel": "nyckeln från serpapi.com",
"flygfynd_grans_kr": 4000,
"flygfynd_direkt": true
```

| Vad | Kommando |
|---|---|
| Testa mot nästa helg (ingen notis) | `./venv/bin/python bevakningar/flygfynd.py --testa` |

Priserna är Googles uppgifter vid sökningen och kan ha ändrats när man bokar.

## Fitouflyg

`bevakningar/fitouflyg.py` bevakar flyg mellan Arlanda/Skavsta och flygplatserna runt
Fitou: Barcelona, Perpignan, Montpellier och Béziers. Det finns **inget pristak** –
notis kommer när priset är *relativt sett* lågt: när Google Flights bedömer nivån som
låg eller under det normala prisspannet, eller när priset ligger minst 15 % under vad
bevakningen själv brukar se för samma resa.

- **Långhelger och lov** – tur och retur, första till sista lediga dagen. Långhelgerna
  räknas ut automatiskt (påsk, Kristi himmelfärd med klämdag, 1 maj, nationaldagen,
  trettondagen). Infaller nationaldagen på en helg söks både fre–sön och lör–mån.
  Loven och skolavslutningen följer Stockholms stad: en gång i månaden läser Pi:n stadens
  sida om terminer och lov och låter Claude plocka ut datumen (`claude_nyckel`, kostar
  under en krona). Nya läsår kommer alltså med av sig själva. `data/lov_stockholm.json`
  är grunden om hämtningen inte fungerar; saknas ett år helt gäller sportlov v.9 och
  höstlov v.44. Vanliga
  helger söks inte. Notis direkt när en långhelg är billig, och igen om priset sjunker.
- **Sommaren** – dagen efter skolavslutningen till 15 augusti, enkelresor ner och hem
  var för sig, var tredje dag. Sammanfattning varje söndag med de billigaste dagarna.

Priser per vuxen. SerpApi-kontot delas med Flygfynd: Fitouflyg tar högst 70 sökningar
i månaden (`"fitou_max_per_manad"` i `config.local.json`) och lämnar alltid minst 40
kvar på kontot.

| Vad | Kommando |
|---|---|
| Visa vilka resor som bevakas (inga sökningar) | `./venv/bin/python bevakningar/fitouflyg.py --plan` |
| Provsök en långhelg och en sommardag (ingen notis) | `./venv/bin/python bevakningar/fitouflyg.py --testa` |
| Visa senast sedda priser | `./venv/bin/python bevakningar/fitouflyg.py --lage` |
| Hämta stadens lovdatum nu och visa dem | `./venv/bin/python bevakningar/fitouflyg.py --lov` |

## Principer

Bevakningarna läser bara. De bokar, köper eller fyller aldrig i något, och de
försöker inte ta sig förbi inloggningar eller robotspärrar.

## Sophämtning

`bevakningar/sophamtning.py` varnar kvällen före varje hämtning som står i kalendern
(papperskvarnen) som *Sophämtning …* eller *Trädgårdsavfall …*. Kl. 19.00 läser Sonos upp
t.ex. ”I morgon hämtas glas och metall. Glöm inte att ställa ut kärlet i kväll.” med en
ElevenLabs-röst, IKEA-lamporna blinkar medan meddelandet läses upp och en ntfy-notis kommer.
Det som spelades på Sonos, volymen och lampornas av/på-läge återställs efteråt.
Om Pi:n var avstängd kl. 19 kommer varningen senast kl. 21, annars hoppas den över.

Biblioteken (dirigera, soco, icalendar, recurring-ical-events, zeroconf) installeras
automatiskt i venv första gången.

Inställningar i `config.local.json`:

```json
"sophamtning_ical": "Hemlig adress i iCal-format för papperskvarnen@gmail.com (Google Kalender → Inställningar → kalendern → Integrera kalender)",
"elevenlabs_nyckel": "API-nyckel från elevenlabs.io",
"elevenlabs_rost": "röstens id i ElevenLabs",
"sophamtning_klockslag": "19:00",
"sophamtning_volym": 30,
"sophamtning_hogtalare": ["Kök"],
"sophamtning_lampor": ["Taklampa kök"]
```

De tre sista är valfria – utan högtalare och lampor används alla.
`dirigera_ip` och `dirigera_token` skrivs in av parkopplingen nedan.

**Enklast:** kör `./venv/bin/python bevakningar/sophamtning.py --installera` – den frågar efter
adresserna och nycklarna, parkopplar Dirigera, visar lampor, högtalare och kommande hämtningar
och kan köra ett test.

| Vad | Kommando |
|---|---|
| Koppla Pi:n till Dirigera (tryck på knappen under navet när den ber om det) | `./venv/bin/python bevakningar/sophamtning.py --parkoppla` |
| Visa lampor och Sonos-högtalare | `./venv/bin/python bevakningar/sophamtning.py --lista` |
| Visa kommande hämtningar och meddelandena | `./venv/bin/python bevakningar/sophamtning.py --visa` |
| Kör hela varningen nu (test) | `./venv/bin/python bevakningar/sophamtning.py --testa` |
