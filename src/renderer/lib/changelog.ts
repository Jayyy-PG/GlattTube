export interface ChangelogEntry {
  items: string[]
}

// Shown once on first launch after updating to that version.
export const CHANGELOG: Record<string, ChangelogEntry> = {
  '1.0.0': { items: [
    'GlattTube beginnt mit Version 1.0.0. Die vorhandenen Profile und Bibliotheken werden weiterverwendet.',
    'MPG- und MPEG-Dateien werden anhand ihrer Spuren eingeordnet. Bei unklaren Formaten lässt sich Audio oder Video im Kartenmenü wählen.',
    'Abgeschlossene Ordnerüberprüfungen lassen sich aus dem Verlauf entfernen. Laufende Überprüfungen und aktive Probleme bleiben sichtbar.',
    'Updates und Patchnotes haben einen eigenen Bereich in den Einstellungen. Der öffentliche Updatekanal wird separat freigegeben.'
  ] },
  '4.0.1': { items: [
    'Registrierte Ordner und indexierte Unterordner lassen sich in den Bibliothekseinstellungen suchen.',
    'MPEG-Audio erscheint unter Sound. MPEG-Dateien mit echten Videospuren bleiben Videos.',
    'Die Einstellungen haben ein neues Zahnradsymbol. Die Ordnerüberwachung zeigt betroffene Pfade und passende Aktionen.'
  ] },
  '4.0.0': { items: [
    'Überarbeitetes dunkles Design mit dem roten GlattTube-Logo. Profile erhalten eigene Symbole und Akzentfarben; der Bearbeitungsmodus bleibt orange.',
    'Ordnerbaum, Laufwerksfilter und getrennte Kategorie- und Quellfilter erleichtern die Navigation. Suche, Favoriten, Playlists und Tags bleiben erhalten.',
    'Stumme Videovorschau ab ungefähr der Mitte: Unter Einstellungen → Sichtbarkeit gilt wahlweise die Windows-Vorgabe, Ein oder Aus. Die Unterstützung hängt vom Videoformat ab.',
    'Tags lassen sich direkt im Player bearbeiten. Hintergrundaufgaben zeigen Fortschritt, Fehler und Teilabschlüsse; Archivprofile werden manuell aktualisiert.',
    'Profilgebundene Aktionen, Dateiidentitätsprüfung, abgesicherte Cache-Zugriffe und begrenzte Medienprozesse schützen vor bekannten Fehlzuordnungen und Prozessproblemen.',
    'Öffentliche Updates bleiben deaktiviert. Aktualisierungen erfolgen manuell; historische Metadatenfehler werden nicht automatisch korrigiert.'
  ] },
  '3.7.3': {
    items: [
      'NEU: Bibliotheks-Profile. Mehrere komplett getrennte Mediatheken – z. B. „Gaming" und „Alte Festplatte" – mit eigenen Ordnern, Kategorien, Favoriten und Playlists. Wechseln über das neue Profil-Symbol oben in der Seitenleiste.',
      'NEU: Archiv-Modus für ein Profil. Für sehr grosse oder selten veränderte externe Festplatten: keine laufende Ordnerüberwachung, die Bibliothek wird nur per „Neu scannen" aktualisiert – dadurch bleibt GlattTube auch bei riesigen Archiven schlank.',
      'NEU: Skalierbarer Scan-/Import-Workflow für sehr grosse Bibliotheken (100.000+ Dateien) – Ordner werden in Blöcken statt alles auf einmal verarbeitet, die Mediathek lädt seitenweise nach.',
      'Behoben: Beim Start wurde ein Archiv-Profil bisher versehentlich trotzdem vollständig neu eingelesen, was GlattTube beim Start spürbar einfrieren lassen konnte. Archiv-Profile laden jetzt sofort aus der vorhandenen Bibliothek; ein manuelles „Neu scannen" aktualisiert sie weiterhin.',
      'Performance: Thumbnail-Erzeugung wartet bei schwer lesbaren/alten Dateien nicht mehr minutenlang, sondern gibt nach wenigen Sekunden auf und räumt die Warteschlange auf – das verhindert, dass ein paar unangenehme Dateien beim Scrollen durch eine grosse Bibliothek alle anderen Vorschaubilder blockieren.',
      'Ordnernavigation: Ordner- und Kategorie-Leisten mit sehr vielen Einträgen lassen sich jetzt mit dem normalen Mausrad durchscrollen (nicht nur per Touchpad) – dezente Randmarkierungen zeigen, wenn noch mehr folgt. Vorher waren Einträge ausserhalb des sichtbaren Bereichs praktisch unerreichbar.',
      'NEU: MPG-/MPEG-Videos werden jetzt zuverlässig erkannt und abgespielt. Wenn der Browser das Originalformat nicht direkt abspielen kann, wird automatisch eine kompatible Version erzeugt (zuerst ein schneller Container-Wechsel, bei alten Formaten nötigenfalls eine vollständige Umwandlung) – ohne die Originaldatei zu verändern.'
    ]
  },
  '3.7.2': {
    items: [
      'NEU: Eigene Kategorien-Seite. Umbenennen, Zusammenführen, Ausblenden und Auflösen an einem übersichtlichen Ort – nicht mehr versteckt in den Einstellungen. Auswählen, „Zusammenführen", fertig.',
      'Zusammengeführte Kategorien bleiben jetzt DAUERHAFT erhalten – auch nach Neu scannen und Neustart. (Vorher sind Zusammenführungen nach einem Neustart wieder verschwunden.) Deine Dateien bleiben dabei unangetastet.',
      'NEU: Kategorien anpinnen. Angepinnte Kategorien erscheinen ganz oben – mit eigener Farbe und Stern-Symbol. Rechts auf der Kachel über das ⋯-Menü.',
      'NEU: Innerhalb einer zusammengeführten Kategorie kannst du oben nach den ECHTEN Ursprungs-Ordnern filtern (z. B. „gta 5" und „gta fivem" in „GTA-FiveM") – auch ohne neuen Namen.',
      'Beim Öffnen einer Kategorie bringt dich der neue „← Kategorien"-Button oben direkt zurück zur Kategorien-Seite – genau an die Stelle, wo die Kategorie war (kein erneutes Runterscrollen).',
      'Behoben: Im Vollbild öffneten sich Zuschneiden, Verschieben, Playlist, Komprimieren und Teilen unsichtbar im Hintergrund – die Fenster erschienen erst nach dem Verlassen des Vollbilds. Sie werden jetzt korrekt im Vollbild angezeigt, ebenso die Bestätigungs-Meldungen.',
      'Deutlich flüssiger bei grossen Mediatheken: geschmeidigeres Scrollen, spürbar schnellerer Start, schnellere Datenbank-Abfragen und sofortige Reaktion bei Favorit/Ausblenden/Entfernen. Vorschaubilder werden bevorzugt für das geladen, was du gerade siehst, und im Leerlauf braucht GlattTube jetzt praktisch keine Rechenleistung mehr.',
      'NEU: Einzelne Dateien per Rechtsklick „Ausblenden" oder „Aus Mediathek entfernen" – direkt dort, wo du auch Favorit/Playlist wählst. Ausgeblendete Dateien holst du in den Einstellungen unter „Ausgeblendete Dateien" jederzeit zurück. Die Datei auf der Festplatte bleibt immer erhalten.',
      '.mkv, .avi, .ts & Co. abspielen: Diese Formate laufen jetzt direkt im Player. Clips, die Windows sonst grau anzeigt, werden bei Bedarf automatisch vorbereitet – mit klarer Meldung und „Extern öffnen" statt grauem Bild.',
      'Behoben: Bei .mkv-Clips lag fälschlich ein „Video wird vorbereitet…"-Hinweis über dem bereits laufenden Video. Abspielbare Clips starten jetzt sofort, ganz ohne diese Anzeige.',
      'Fortschrittsanzeige beim Importieren: Grosse Ordner/Imports zeigen jetzt „suchen… / importieren…" mit Zähler und Balken – kein scheinbares Einfrieren mehr.',
      'Glatt Cloud: mehrere Cloud- bzw. Netzlaufwerke hinzufügen und bequem dazwischen umschalten. Das aktive Laufwerk bleibt gespeichert.'
    ]
  },
  '3.6.1': {
    items: [
      'NEU: Edit-Modus (blau) – ein Schalter (in der Seitenleiste und direkt im Player). Aktiv kannst du Videos, Bilder und Sounds RICHTIG verwalten: verschieben, kopieren, umbenennen (echter Dateiname im Explorer) und in den Papierkorb löschen – auch für mehrere auf einmal. Der Normal-Modus bleibt sauber zum Ansehen.',
      '100 % datensicher: Verschieben kopiert erst, prüft, migriert und löscht das Original erst danach; Löschen geht in den Windows-Papierkorb; nie wird etwas überschrieben. Beim Umbenennen/Verschieben bleiben Favorit, Tags, Playlist-Zugehörigkeit und Verlauf erhalten.',
      'Ein Editor für alles: echter Dateiname + Kategorie + Tags an einem Ort (das alte „Bearbeiten/Umbenennen" ist im Normal-Modus entfernt).',
      'Zuschneiden verbessert: neue Option „Original überschreiben" (kürzt die Datei in-place und behält ALLE Tonspuren), Auswahl welcher Tonspuren beim Zuschneiden/Komprimieren erhalten bleiben, und eine Erfolgs-Meldung nach dem Fertigstellen.',
      'Clip teilen: rechtsklick → „Teilen…" – optional auf Discord-Grösse komprimieren (10/25/50/100 MB oder per Regler), danach öffnet sich der Ordner mit der fertigen Datei.',
      'Audiospuren zeigen jetzt echte Namen (z. B. „ALL PC AUDIO", „MIC") statt „(und)".',
      'Player runderneuert: grösser, aufgeräumt – Titel + Datum transparent oben links, Aktionsleiste unten mittig, beschriftete Buttons in der App-Farbe. Klick ins Video pausiert.',
      'Mehr Datensicherheit: entfernte Dateien bleiben entfernt (kein Wiederauftauchen beim Scan), ein Laufwerks-Aussetzer löscht keine Medien mehr, und Playlists gehen nicht mehr verloren.',
      'Doppelte Dateien werden erkannt und lassen sich bereinigen; „Neu scannen" bringt alles auf den neuesten Stand (neue, entfernte und doppelte Dateien).',
      'Schönere, klarere Schrift in der Mediathek und ein dezenter Hinweis (unten rechts) statt eines störenden Fensters, wenn ein neuer Ordner erkannt wird.',
      'NEU: Tutorial – beim ersten Start führt dich eine einfache Tour durch alle Funktionen; jederzeit wieder unter Einstellungen → „Tutorial ansehen".'
    ]
  },
  '3.5.0': {
    items: [
      'Playlist exportieren: Rechtsklick auf eine Playlist → „Exportieren…". Du wählst einen Zielordner (z. B. dein „Best OF"-Ordner) und ob die Clips KOPIERT (Originale bleiben) oder VERSCHOBEN werden – für Videos, Bilder und Sounds.',
      '100 % datensicher: Beim Verschieben wird immer zuerst kopiert und die Kopie geprüft; das Original wird erst danach entfernt – nie vorher. Vorhandene Dateien im Zielordner werden nie überschrieben, es gehen keine Dateien verloren.',
      'Playlist-Medien lassen sich per Rechtsklick jetzt gezielt „aus dieser Playlist entfernen" – getrennt vom „aus der Mediathek entfernen" (die Datei bleibt dabei immer auf der Festplatte).',
      'Playlists filtern & sortieren: Suche nach Name, Sortierung nach Datum/Name/Länge und Filter nach Typ (Videos/Bilder/Sounds, Mehrfachauswahl).'
    ]
  },
  '3.4.5': {
    items: [
      'Vollbild-Überlappung behoben: Im Vollbild gibt es jetzt EINE einzige, saubere Steuerleiste. Die native Videoleiste wird ausgeblendet und Wiedergabe, Zeitleiste (Suchen) und Lautstärke sind zusammen mit den Aktionen in einer Leiste – nichts überlappt mehr.',
      'Die Leiste blendet sich im Vollbild weiterhin automatisch aus und erscheint bei Mausbewegung; Klick ins Video pausiert/spielt auch im Vollbild.'
    ]
  },
  '3.4.4': {
    items: [
      'Klick zum Pausieren behoben: Ein Klick ins Video pausiert/spielt jetzt sauber (kein doppeltes Umschalten mehr, das die Wiedergabe sofort wieder stoppte).',
      'Vollbild-Button an die richtige Stelle (ganz rechts in der Aktionsleiste) verschoben und mit einem eindeutigen Vollbild-Symbol versehen.',
      'Sauberes Vollbild: Titel- und Aktionsleiste sowie die ‹ / ›-Pfeile blenden sich im Vollbild automatisch aus und erscheinen wieder, sobald du die Maus bewegst – für ein aufgeräumtes Bild.'
    ]
  },
  '3.4.3': {
    items: [
      'Vollbild aufgeräumt: Der ausgegraute Vollbild-Knopf in der Videoleiste ist weg. Vollbild aktivierst du über den Vollbild-Button unten in der Aktionsleiste oder mit der Taste „F" – und im Vollbild bleiben die Pfeile ‹ / › (vorheriges/nächstes) sowie die Aktionsleiste (Favorit, Playlist …) sichtbar.',
      'Klick zum Pausieren: Ein Klick ins laufende Video pausiert bzw. spielt weiter – zusätzlich zur Leertaste und dem Play/Pause-Knopf.',
      'Vollbild zeigt das Video in voller Originalqualität (Bild und Ton) – ohne Neukodierung.'
    ]
  },
  '3.4.2': {
    items: [
      'Video-Vollbild verbessert: Über den neuen Vollbild-Button (oder Taste „F") wird der ganze Player im Vollbild angezeigt – inklusive der Pfeile links/rechts zum vorherigen/nächsten Video und der Aktionsleiste unten (Favorit, Playlist, Bearbeiten …). Vorher verschwanden diese im nativen Vollbild.'
    ]
  },
  '3.4.1': {
    items: [
      'Neuer „Neu scannen"-Button (Kreis-Pfeil-Symbol oben rechts): Sucht auf Klick alle Ordner nach neuen Unterordnern, Videos, Bildern und Sounds ab und fügt sie automatisch hinzu – mit Benachrichtigung, wie viel Neues gefunden wurde.',
      'Automatischer Start-Scan: Clips, die entstanden sind, während die App geschlossen war, werden beim nächsten Öffnen automatisch erkannt und hinzugefügt.'
    ]
  },
  '3.4.0': {
    items: [
      'Rechtsklick-Menü überall: Auf jedem Video, Bild oder Sound kannst du jetzt per Rechtsklick direkt umbenennen/bearbeiten, zur Playlist hinzufügen, als Favorit markieren oder entfernen – ohne Umwege.',
      'Ordner ausblenden per Rechtsklick: Rechtsklick auf einen Ordner in der oberen Leiste blendet ihn aus (oder wieder ein) – du musst nicht mehr in die Einstellungen.',
      'Mehrfachauswahl: Der „Entfernen"-Button ist jetzt klar sichtbar (rot), sodass du ausgewählte Medien direkt löschen kannst.',
      'Sounds: Die Buttons für „Weiter", „Zurück" und „Zufall" funktionieren jetzt korrekt und springen zuverlässig zum nächsten/vorherigen Titel.'
    ]
  },
  '3.3.0': {
    items: [
      'Grosse Bilder (4–8K / Profi-Fotos) laden jetzt flüssig: Für Bilder werden – wie für Videos – kleine Vorschaubilder erzeugt und zwischengespeichert. Kein Ruckeln oder Absturz mehr.',
      'Smarte Suche: Du findest Medien jetzt auch über Kategorie, Ordner/Game, Datum und Playlist – nicht nur Titel und Tags.',
      'Bestätigung beim Import: Wenn neue Ordner oder Dateien hinzukommen, erscheint eine kurze Meldung („… hinzugefügt").',
      'Kategorien zusammenführen wirkt über alle Ordner und das Dropdown listet alle Kategorien.'
    ]
  },
  '3.2.1': {
    items: [
      'Kategorien zusammenführen funktioniert jetzt standardmässig über ALLE Ordner – das Dropdown zeigt alle Kategorien, kein Ankreuzen mehr nötig.',
      'Glatt Cloud: Du kannst jetzt auch einzelne Unterordner ausblenden – nicht nur die Hauptordner. Einfach das Augen-Symbol auf der Ordner-Kachel anklicken (gilt nur für dich).',
      'Ausgeblendete Unterordner lassen sich in den Cloud-Einstellungen jederzeit wieder einblenden.'
    ]
  },
  '3.2.0': {
    items: [
      'Kategorien lassen sich jetzt über ALLE Ordner hinweg zusammenführen – z. B. „F1" aus dem OBS- und dem Clips-Ordner in eine.',
      'Profi-Update-System: Updates werden beim Start automatisch im Hintergrund geladen und auf einen Klick installiert – ohne Neu-Installieren. Deine Ordner, Zusammenführungen und Einstellungen bleiben erhalten.',
      'Dieser Patch-Notes-Screen erscheint künftig nach jedem Update mit der Versionsnummer und den Neuerungen.',
      'Glatt Cloud: stabilere Thumbnails über Netzlaufwerke, Typ-Filter (Videos/Bilder/Sounds), Sortierung und Umschalter zwischen Ordner-Struktur und „Alle Medien".'
    ]
  }
}
