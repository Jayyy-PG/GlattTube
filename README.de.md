<img src="resources/icon.svg" alt="GlattTube-Logo" width="64">

# GlattTube

GlattTube versammelt deine Videos, Fotos und Audiodateien in einer Mediathek für Windows. Durchsuche Ordner auf deinem PC, auf externen Laufwerken oder in Windows-Netzfreigaben und spiele die Dateien direkt von dort ab.

[![Windows CI](https://github.com/Jayyy-PG/GlattTube/actions/workflows/windows-ci.yml/badge.svg?branch=main&event=push)](https://github.com/Jayyy-PG/GlattTube/actions/workflows/windows-ci.yml)

**[GlattTube für Windows x64 herunterladen](https://github.com/Jayyy-PG/GlattTube/releases/latest)**

[English](README.md) · [Änderungen](CHANGELOG.md)

![GlattTube-Mediathek mit Vorschaubildern für Videos, Fotos und Audiodateien](docs/screenshots/library.webp)

## Download

Wähle unter **Assets** der neuesten stabilen Version den Installer `GlattTube-Setup-<Version>.exe`. [Release-Übersicht](https://github.com/Jayyy-PG/GlattTube/releases) · [SHA-256-Prüfsummen](https://github.com/Jayyy-PG/GlattTube/releases/latest/download/SHA256SUMS.txt)

Der Installer wird ohne Authenticode-Signatur ausgeliefert. Windows kann einen unbekannten Herausgeber oder eine SmartScreen-Warnung anzeigen. Je nach Gerätevorgaben kann die Installation blockiert werden. Prüfe die SHA-256-Prüfsumme, bevor du den Installer startest. [Prüfanleitung und SmartScreen-Hinweise](CODE_SIGNING.md)

GlattTube ist für **Windows 11 x64** vorgesehen. Plane Speicher für die Anwendung, die Vorschaubilder und deine Exporte ein. Dein Windows-Konto braucht Zugriff auf die eingebundenen Ordner. Welche Dateien sich abspielen lassen, hängt vom Format und den enthaltenen Spuren ab.

## Funktionen

### Mediathek und Kategorien

Durchsuche deine Sammlung nach Ordnern, Medientyp oder Kategorie. Finde Dateien über Titel und Tags, markiere Favoriten und erstelle Playlists. Kategorien lassen sich aus Ordnernamen ableiten, umbenennen oder zusammenführen. Die Hintergrundaufgaben zeigen den Scan-Fortschritt und weisen auf Dateien hin, die beim Scan Aufmerksamkeit erfordern.

![GlattTube-Kategorien für Architektur, Landschaften, Musik, Natur, Reisen und Fahrzeuge](docs/screenshots/categories.webp)

### Wiedergabe

Öffne Videos und Bilder direkt aus der Mediathek. Im eingebauten Player kannst du zur gewünschten Stelle springen und bei unterstützten Dateien die Audiospur wechseln. Für Musik und andere Aufnahmen gibt es eine eigene Audioliste.

![GlattTube-Videoplayer mit einer Winterlandschaft aus der Absaroka Range](docs/screenshots/player.webp)

<details>
<summary>Audioansicht</summary>

![GlattTube-Audioansicht mit fünf Demostücken](docs/screenshots/audio.webp)

</details>

### Profile und Einstellungen

Halte deine tägliche Mediathek und dein Archiv in separaten Profilen. Jedes Profil hat eine eigene SQLite-Datenbank, Ordnerliste und anpassbare Darstellung. Archivprofile aktualisierst du mit einem manuellen Scan. In den Einstellungen verwaltest du Bibliotheksordner, Sichtbarkeit und Wartung.

![GlattTube-Profilmenü mit vier Demoprofilen](docs/screenshots/profiles.webp)

![GlattTube-Einstellungen mit der Ordner- und Kategorienverwaltung](docs/screenshots/settings.webp)

### Bearbeitungsmodus

Im Bearbeitungsmodus kannst du unterstützte Medien zuschneiden oder komprimieren sowie Dateien umbenennen, verschieben oder kopieren. Dateiaktionen greifen auf die in der Mediathek angezeigten Dateien zu.

<details>
<summary>Werkzeuge im Bearbeitungsmodus</summary>

![GlattTube-Leiste im Bearbeitungsmodus mit Zuschneiden, Komprimieren, Verschieben und Kopieren](docs/screenshots/editmode.webp)

</details>

## Aus dem Quellcode bauen

Du brauchst Windows x64, Node.js 24, Git, PowerShell 7, Python 3 und die Visual Studio Build Tools mit C++-Desktop-Workload und einem Windows SDK. Der Build verwendet zudem den C#-Compiler des Windows .NET Framework. Führe die Befehle in einem sauberen Checkout aus.

```powershell
./scripts/release-candidate/ci-prepare.ps1
npm run typecheck
./scripts/release-candidate/ci-package.ps1 local
```

Das erste Skript installiert die gepinnten Abhängigkeiten, baut die nativen Komponenten und prüft die Medientools. Für eine lokale FFmpeg-Quelle kannst du mit `FFMPEG_RUNTIME_ARCHIVE` den Pfad zum geprüften Laufzeit-ZIP angeben. Das Paketierungsskript gibt Pfad und Prüfsumme des lokalen Installers aus. [Entwicklung und Tests](CONTRIBUTING.md) · [FFmpeg-Quellen](docs/FFMPEG_SOURCE.md)

## Architektur

Die Oberfläche verwendet **React, TypeScript, Tailwind CSS und Zustand**. Eine typisierte Electron-Preload-Schnittstelle verbindet den Renderer in der Sandbox mit dem Hauptprozess. Der Hauptprozess verwaltet SQLite mit **better-sqlite3**, steuert Scans und Dateioperationen und startet die separaten **FFmpeg- und FFprobe-Programme** für Vorschauen und Medienverarbeitung. **electron-vite** bündelt die App. **electron-builder mit NSIS** erstellt den Installer. [Architekturübersicht](ARCHITECTURE.md)

## Updates und Datenschutz

Die Update-Erkennung wurde mit der installierten öffentlichen Version bestätigt. GlattTube prüft die Ed25519-Signatur des Update-Manifests und vor der Installation den vollständigen Installer anhand der signierten SHA-512-Prüfsumme. Download und Installation erfordern eine Bestätigung. Die praktische Prüfung des vollständigen automatischen Wechsels zwischen öffentlichen Versionen steht noch aus. [Richtlinie zur Update-Signatur](CODE_SIGNING.md)

Profile, Einstellungen, Wiedergabeverlauf und Vorschaubilder liegen lokal unter `%APPDATA%\glatttube`. GlattTube greift auf die von dir ausgewählten Ordner zu. Ein aktivierter Updatekanal kontaktiert GitHub für Release-Informationen und angeforderte Downloads. [Datenschutzhinweise](PRIVACY.md)

## Lizenz

Der eigene GlattTube-Quellcode steht unter der [MIT-Lizenz](LICENSE). Mitgelieferte Komponenten, darunter die separaten FFmpeg-Programme, behalten ihre eigenen Lizenzbedingungen. Die Screenshots zeigen dokumentierte Demomedien. [Drittanbieterhinweise](THIRD_PARTY_NOTICES.md) · [Quellen der Produktaufnahmen](docs/demo-library/SOURCES.md)
