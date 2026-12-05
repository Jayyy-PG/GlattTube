<p align="center"><img src="resources/icon.svg" width="84" alt="GlattTube-Logo"></p>

# GlattTube

GlattTube ist eine Windows-Desktopanwendung zum Durchsuchen, Organisieren und Abspielen von Medien auf deinem PC, externen Laufwerken und erreichbaren Windows-Netzfreigaben. Füge deine vorhandenen Ordner hinzu und durchsuche sie in einer Bibliothek. Jedes Profil verwendet eine eigene SQLite-Datenbank. So kannst du deine tägliche Bibliothek und ein Archiv getrennt halten.

[English](README.md) · [Änderungen](CHANGELOG.md) · [Codesignierungsrichtlinie](CODE_SIGNING.md)

## Download

**GlattTube 1.0.0 · Windows x64.** Freigegebene Installer und Prüfsummen erscheinen auf der [GitHub-Release-Seite](https://github.com/Jayyy-PG/GlattTube/releases). Der erste öffentliche Installer setzt vollständige Drittanbieterhinweise und die zugehörigen Quellcodearchive voraus. Prüfe den Installer nach der [manuellen Anleitung](CODE_SIGNING.md).

## Funktionen

- Videos, Bilder und Audio mit Vorschauen, Ordnernavigation und Suche durchsuchen.
- Medien mit Kategorien, Tags, Favoriten und Playlists organisieren.
- Bibliotheken mit Profilen trennen. Scans starten und unter den Hintergrundaufgaben verfolgen.
- Videos und Audio abspielen, Bilder ansehen und unterstützte Medien lokal zuschneiden.

Die [Screenshot-Liste](docs/SCREENSHOTS.md) nennt die vorgesehenen Aufnahmen.

## Installation und erste Schritte

1. Verwende Windows 11 x64 und ausreichend freien Speicher für die Anwendung, Vorschaubilder und Exporte. Dein Windows-Konto benötigt Zugriff auf eingebundene Netzordner.
2. Vergleiche die SHA-256-Prüfsumme des Installers mit der freigegebenen Prüfsumme. Starte den Installer und wähle das Installationsverzeichnis.
3. Öffne GlattTube, wähle oder erstelle ein Profil und füge Ordner hinzu. Der erste Scan erscheint bei den Hintergrundaufgaben.
4. Wenn du zuvor 4.0.1 verwendet hast, folge der [Anleitung für den manuellen Wechsel](docs/RELEASING.md). Die Anwendungsdaten liegen unter `%APPDATA%\glatttube`.

## Updates und Datenschutz

Unter **Einstellungen → Updates & Hilfe** siehst du Version und Update-Status. Ein freigegebener Updatekanal sucht nach stabilen Versionen. Download und Installation erfordern eine Bestätigung. Vor der Installation prüft GlattTube das Ed25519-signierte Manifest und die vollständige Installationsdatei anhand der signierten SHA-512-Prüfsumme. Windows kann für den Installer einen unbekannten Herausgeber anzeigen. Details stehen in der [Codesignierungsrichtlinie](CODE_SIGNING.md). Bei Builds mit deaktiviertem Kanal erfolgt das Update manuell über die Release-Seite.

Bibliotheksdaten, Einstellungen und Vorschaubilder bleiben lokal. Der freigegebene Updatekanal verbindet sich mit GitHub. Die [Datenschutzhinweise](PRIVACY.md) erläutern Speicherorte, Netzwerkzugriffe und das Löschen lokaler Daten.

## Entwicklung

Electron beherbergt einen sandboxed React-Renderer und einen TypeScript-Hauptprozess. Eine typisierte Preload-Schnittstelle verbindet die Oberfläche mit profilgebundenen Handlern. Der Hauptprozess koordiniert SQLite, Scans, Dateiaktionen und überwachte FFmpeg-/FFprobe-Prozesse. Der Windows-Build verwendet electron-vite, electron-builder und NSIS.

Verwende Windows x64, Node.js 24, Python 3 und Visual Studio Build Tools mit C++-Desktop-Workload und Windows SDK. Die [Entwicklungsanleitung](CONTRIBUTING.md) erklärt Abhängigkeiten, Tests und Installer-Build. Die [Architekturübersicht](ARCHITECTURE.md) beschreibt Prozessgrenzen und Zuständigkeiten.

## Bekannte Einschränkungen

Die Medienunterstützung hängt von den Spuren einer Datei und der Windows-Umgebung ab. Bei unklaren MPEG-Dateien kannst du im Medienmenü den Typ erneut prüfen oder selbst zuordnen. Laufwerke und Freigaben lassen sich erst nach Wiederverbindung scannen. Windows auf ARM, macOS und Linux gehören nicht zu den geprüften Buildzielen.

## Lizenz

Der eigene GlattTube-Quellcode steht unter der [MIT-Lizenz](LICENSE). Mitgelieferte Komponenten, darunter die separaten FFmpeg-Programme, behalten ihre eigenen Lizenzbedingungen. Siehe [Drittanbieterhinweise](THIRD_PARTY_NOTICES.md).
