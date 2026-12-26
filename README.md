# Comparity

Vergleicht Damage Dealer aus Warcraft-Logs-Berichten von **WoW Forever** (forever.warcraftlogs.com) und prüft
jeden Cast gegen die Rotation aus **WoWSims Forever**. Schwerpunkt: Hyjal Summit und Barrow Deeps.

## Herunterladen (Windows)

**[⬇ Comparity für Windows herunterladen](https://github.com/Nibbelz/Comparity/releases/latest/download/Comparity-Windows.zip)**

1. ZIP-Datei **vollständig entpacken** (Rechtsklick → „Alle extrahieren“).
2. `Comparity.exe` doppelklicken. Node.js ist enthalten, es muss nichts installiert werden.
3. Beim ersten Start öffnet sich die Datei `.env`. Dort die eigenen Warcraft-Logs-Zugangsdaten eintragen
   (kostenlosen Client anlegen: https://www.warcraftlogs.com/api/clients/, Redirect-URL `http://localhost`),
   speichern und im Konsolenfenster die Eingabetaste drücken.
4. Empfohlen: unter https://forever.warcraftlogs.com/profile den neuen API-Limits zustimmen. Erst dann klappt die
   Spielersuche per Name (siehe unten).

Die Exe ist nicht signiert. Windows zeigt deshalb eventuell „Der Computer wurde durch Windows geschützt“.
Das Konsolenfenster muss offen bleiben, Schließen beendet die App.

**Aktualisieren:** neue ZIP-Datei entpacken und aus dem alten Ordner `.env` und `data/library.json` hineinkopieren.

> **Die `.env` niemals weitergeben**, sie enthält deine persönlichen Zugangsdaten.

## Aus dem Quellcode starten

1. Node.js 22 oder neuer installieren.
2. `.env.example` nach `.env` kopieren und `WCL_CLIENT_ID` und `WCL_CLIENT_SECRET` eintragen.
3. `npm start`, die App läuft dann auf http://localhost:3100. Externe Pakete werden nicht gebraucht.

Die Rotationen sind enthalten. Aktualisieren: WoWSims starten und in der App unter
**Rotationen → Aus lokaler Sim neu auslesen** klicken.

`tools\launcher\build.ps1` baut die `Comparity.exe`, `tools\release.ps1` das komplette Download-Paket in `dist\`.

## Was die App kann

- **Bericht**: Link einfügen → Boss-Versuch wählen → alle Damage Dealer mit DPS, Aktivzeit, Rotationstreue,
  Abweichungen, Haupt-DoT-Laufzeit und Toden. Klick auf einen Spieler zeigt Zeitleiste, jede Abweichung mit
  der Zeile, die laut Rotation dran gewesen wäre, Casts pro Minute, DoT- und Buff-Laufzeiten und die Rotation
  mit Trefferzahl pro Zeile.
- **Vergleich**: beliebige Spieler aus beliebigen Berichten nebeneinander, bester Wert pro Zeile grün.
- **Top-Rankings**: die besten Parses eines Bosses pro Klasse/Spec; jeder Eintrag lässt sich auswerten.
- **Gespeicherte Berichte** (Reiter „Bericht“): jeder geöffnete Log mit Gilde (falls vorhanden), Uploader, Zone,
  Datum und Bossen; durchsuchbar nach Titel, Gilde, Uploader, Boss oder Datum (`data/library.json`). Abgeschlossene
  Berichte liegen unter `cache/reports/` und werden beim erneuten Öffnen nicht neu geladen („Neu laden“ erzwingt es).
  Zusätzlich lassen sich bei Warcraft Logs die Berichte einer Gilde suchen.
- **Spielersuche**: Charakter per Name, WCL-Charakterlink oder ID finden. Neue Spieler findet Warcraft Logs nur mit
  vollständigem Vor- und Nachnamen; bei bekannten Spielern (aus geöffneten Berichten, Ranglisten und übernommenen Gilden)
  reicht ein Teil. „Spieler aus Ranglisten laden“ nimmt je Klick bis zu 100 Spieler pro Klasse auf (etwa 10 Ranking-Punkte). Pro Boss (Hyjal, Barrow Deeps) steht
  der beste Log mit DPS und Parse, **getrennt nach Spezialisierung** (z. B. Destruction und Affliction einzeln).
  „Besten Log zum Vergleich“ holt ihn für den gewählten Boss in die Vergleichsliste; Boss und Spec werden aus der
  Vergleichsliste vorausgewählt. Der Vergleich warnt, wenn auf demselben Boss verschiedene Specs nebeneinanderstehen.
- **Zeitleiste** im Vergleich: wann welcher Spieler welche Fähigkeit gedrückt hat, nach Spieler oder Fähigkeit gruppiert.

### Warcraft-Logs-Kontingent
Nach dem Forever-Opt-in erlaubt Warcraft Logs 1000 Punkte pro Stunde, davon nur **250 „Datenbank-Punkte“** für
Ranking-Felder. Die App fragt Rankings deshalb sparsam ab und speichert beste Logs 30 Minuten (und als Notfallstand
in `cache/best/`). Ist das Kontingent leer, zeigt sie eine Meldung mit der Wartezeit statt „keine Logs“.

- **Rotationen**: alle 29 DPS-Rotationen lesbar, mit Notizen, GitHub-Kommentaren und siml-Quelltext.

## Woher die Rotationen kommen

| Quelle | Wofür |
|---|---|
| Lokale WoWSims-Instanz (`/forever/` wird durchgereicht) | Die APL selbst, genau so, wie deine Sim sie rechnet. Maßgeblich für die Prüfung. |
| Namensdatenbank der Sim (`assets/database/db.json`) | Echte Zauber- und Gegenstandsnamen |
| GitHub `wowsims/forever` (`spell_store_inputs.json`) | Abklingzeiten, GCD, Laufzeiten, Kosten und Talente |
| GitHub `wowsims/forever` (`.siml`, `.apl.json`, `.build.json`) | Kommentare, siml-Text, Hinweis, wenn GitHub eine neuere Fassung hat |

Die Daten liegen in `data/`. Warcraft-Logs-Antworten werden in `cache/` gespeichert, damit Berichte nur
einmal API-Punkte kosten.

## Wie die Rotationsprüfung arbeitet

Für jeden Cast eines Spielers wird die Prioritätsliste von oben durchgegangen, mit dem Zustand aus dem Log
zu diesem Zeitpunkt: Mana/Wut/Energie/Kombopunkte, Buffs und Stapel, DoTs auf dem Ziel, Anzahl Ziele,
Restzeit des Kampfes, Zielleben (Ausführungsphase), Buffs vom Pull, Talente und Abklingzeiten.

- **richtig**: die erste zutreffende Zeile ist der gewirkte Zauber.
- **Abweichung**: eine andere Zeile war sicher dran.
- **nicht prüfbar**: davor stand eine Bedingung, die das Log nicht hergibt (z. B. Treffer-Cap,
  Abstand, Sequenzen), oder die Rotation hätte hier gewartet (z. B. Energie gesammelt). Diese Casts zählen nicht in die Rotationstreue.
- **außerhalb**: Zauber, die in der Rotation nicht vorkommen (z. B. Defensives).

Tränke, Runen und Gegenstände sind nicht Teil des GCD-Abgleichs, werden aber als Verbrauchsgüter gezählt.

Weitere Regeln, damit echte Logs fair gewertet werden:

- **Ohne GCD** (Heroischer Stoß, Spalten, Haltungen, Richturteil, Blutrausch …): wird aus dem Log erkannt
  (Cast kommt, während der GCD des vorigen Zaubers noch läuft) und getrennt geprüft: nur ob die eigene
  Bedingung zutraf, sonst welche andere GCD-freie Fähigkeit dran gewesen wäre.
- **Große Abklingzeiten** (≥ 60 s), die bereit waren, aber gehalten wurden, und **versäumte Zauber**
  (Totem, DoT, Fluch nicht erneuert) zählen nur einmal als Abweichung. Die Wartezeit steht gesammelt unter
  „Abweichungen“.
- **Kosten**: Reicht Wut/Mana/Energie laut Log nicht, wird die Zeile übersprungen.
- **Debuffs anderer Spieler** auf dem Boss (z. B. Feenfeuer, Fluch der Elemente) zählen als aktiv.
- **Ziele**: Als Mehrzielkampf zählt nur, wer um den Cast herum mehrere wichtige Ziele (≥ 5 % des
  Schadens auf das Hauptziel) direkt getroffen hat.
- **Sim-Einstellungen**, die im Log nicht stehen, werden angenommen: kein Waffenwechsel, Nahkampfabstand,
  hinter dem Ziel, zugewiesener Fluch = meistgewirkter Fluch.
- **Aktivzeit**: zählt nur die Zeit am Leben. Fähigkeiten ohne GCD zählen nicht mit.
- **Abklingzeiten, GCD und Laufzeiten** kommen aus den Spieldaten von WoWSims (`data/spell-data.json`), mit den Talenten
  des Spielers verrechnet. Gemeinsame Abklingzeiten (z. B. Schocks) werden beachtet. Fehlt ein Zauber, wird aus dem Log geschätzt.
- **Kombopunkte** nennt das Log nur bei Finishern; dazwischen werden sie aus Gewinn und Verbrauch mitgerechnet.

## Warcraft-Logs-API und Opt-in

Der Forever-Endpunkt (`forever.warcraftlogs.com/api/v2/client`) verlangt, dass der API-Client unter
https://forever.warcraftlogs.com/profile den neuen API-Limits zustimmt (Opt-in). Bis das passiert ist, weicht
die App automatisch auf `www.warcraftlogs.com/api/v2/client` aus. Der liefert dieselben Forever-Berichte und
Rankings. Oben in der App steht dann ein Hinweis.

## Tests

```
npm test
```

## Lizenzen und Hinweise

Rotationsdaten aus [WoWSims Forever](https://github.com/wowsims/forever) (MIT), siehe [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
Comparity ist ein inoffizielles Fan-Projekt und steht in keiner Verbindung zu Blizzard Entertainment, Warcraft Logs oder WoWSims.
