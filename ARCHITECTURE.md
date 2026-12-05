# Architektur

Technische Referenz für GlattTube. Vor grösseren Änderungen lesen; bei
strukturellen Änderungen aktuell halten.

## Stack

- **Electron** – Desktop-Shell (Windows x64).
- **electron-vite** – Dev-Server & Bundling für Main, Preload und Renderer.
- **React + TypeScript + Tailwind CSS** – Oberfläche.
- **Zustand** – State-Management im Renderer.
- **better-sqlite3** – lokale Datenbank.
- **Gepinntes FFmpeg-/FFprobe-Paar** – lokale Medienverarbeitung mit Prozesssupervision.
- **vitest** – Unit-Tests (reine Logik im Main-Prozess).

## Prozesse

```
src/
  main/      Electron-Hauptprozess (Node) – Fenster, IPC, DB, FFmpeg
  preload/   contextBridge → typisiertes window.api
  shared/    Gemeinsame TypeScript-Typen (Main ↔ Renderer)
  renderer/  React-App (kein Node-Zugriff)
```

- **Strikte Trennung:** Der Renderer hat keinen Node-Zugriff
  (`contextIsolation: true`, `nodeIntegration: false`). Jede Funktion läuft
  über `window.api` aus `preload`.
- **`webSecurity: true`**, Renderer-Sandbox und CSP bleiben aktiv. Lokale Medien
  laufen über den geprüften `glatt-media`-Handler mit Range-Unterstützung und
  derselben geöffneten Datei für Versionsprüfung und Anfangsblock.
- Das Fenster ist rahmenlos (eigene Titelleiste).

## Main-Prozess

```
main/
  index.ts            App-Lifecycle, Fenster, IPC-Registrierung
  ipc/                IPC nach Domäne: window, files, library, content,
                      media, thumbnails, config, app
  db/                 connection, schema, queries, id, comments, history, playlists
  services/           scanner, watcher, ffmpeg, updates, import,
                      categorize, config, paths
```

Geteilte, reine Logik (z. B. SQL-Bau, Scanner, FFmpeg-Argumente,
Versionsvergleich, Audiospur-Parser) ist von I/O getrennt und unit-getestet.

## Renderer

```
renderer/
  app/App.tsx         Wurzel: Splash, Titelleiste, TubeView, Overlays
  components/          Titlebar, IconRail, MediaGrid, MediaCard, FolderNav,
                      SortBar, BatchBar, SoundBar, Modal, Toast, …
  features/           tube, player, settings
  stores/             library, ui, player, audio, batch, mediaPrefs, toast
  lib/                format, url, open, useVirtualGrid
  styles/             tailwind.css + Design-Tokens
```

- **Virtualisiertes Grid** (`useVirtualGrid`) rendert nur sichtbare Karten.
- **Design-Tokens** (Farben, Schriften) zentral in `src/renderer/styles/tokens.css`, mit Tailwind-Zuordnung.

## Bibliotheks-Profile

GlattTube unterstützt mehrere komplett getrennte Bibliotheken ("Profile"),
z. B. "Gaming" und "Alte Festplatte". **Ein Profil = eine eigene SQLite-Datei**
(nicht eine `profile_id`-Spalte in einer gemeinsamen DB) — das ergibt
strukturelle Isolation: eine Abfrage kann die Daten eines anderen Profils gar
nicht sehen, weil keine Verbindung zu dessen Datei offen ist. Details, Async-
Race-Schutz beim Profilwechsel (`services/profileSession.ts`) und Migration:
siehe `src/main/services/profileSession.ts`.

`services/config.ts` verwaltet die Profil-Registry (`profiles`,
`activeProfileId`) sowie profil-spezifische Einstellungen
(`profileSettings[id]`: Ordner, ausgeblendete Ordner/Kategorien/Medien,
Kategorie-Aliase, ignorierte Pfade). Global (nicht profil-gebunden) bleiben
Glatt Cloud, Hover-Vorschau-Auswahl und Player-Lautstärke/Ausgabegerät (bereits
`localStorage`) und der Thumbnail-Cache.

## Datenhaltung

Unter `app.getPath('userData')` (`%APPDATA%/glatttube`):

| Ablage | Inhalt |
|---|---|
| `glatttube.db` | Standard-Profil: SQLite (Medien, Tags, Playlists, Verlauf) |
| `glatttube-profile-<id>.db` | Weitere Profile — App-generierter Dateiname |
| `glatttube-config.json` | Profil-Registry, profil-spezifische & globale Einstellungen |
| `thumbnails/` | Generierte Vorschaubilder (Dateien, nicht in der DB; profilübergreifend geteilt) |

Konfiguration & JSON werden atomar geschrieben (Temp-Datei → Rename).

### DB-Schema (Kurzfassung)

`media(id, path, type, title, description, category, source_category, root,
liked, added, filedate, size, duration_secs, thumb_path)` mit Indizes auf
`type`, `category`, `filedate`, `root`, `size`, `source_category` sowie einem
Composite-Index `(type, filedate DESC, id DESC)` für performante, korrekte
Pagination; dazu `media_tags`, `categories`, `playlists`, `playlist_items`,
`comments`, `history`, `download_history`.

`source_category` ist der reine, ordner-abgeleitete Name (unabhängig von
Umbenennungen/Zusammenführungen der editierbaren `category`) — nötig, damit
die Ordner-Filterung innerhalb einer zusammengeführten Kategorie als
SQL-Prädikat funktioniert (und damit mit Pagination kompatibel ist).

`media.id` ist ein stabiler Hash des normalisierten Pfads (`db/id.ts`) – nicht
ändern, sonst brechen bestehende Datenbanken.

### Grosse Bibliotheken (100.000+ Dateien)

- **Scanner** (`services/scanner.ts`, `streamScan`): entdeckt Dateien in
  begrenzten Batches (statt eines einzigen riesigen Arrays), mit begrenzter
  Nebenläufigkeit und Abbruch-Unterstützung.
- **Import** (`services/import.ts`): ein Batch = eine SQLite-Transaktion
  (`ingestBatch`), nicht ein Commit pro Datei.
- **Abgleich** (`services/maintenance.ts`, `pruneMissing`): nutzt die vom
  Scan bereits ermittelten Pfade statt eines `existsSync()` pro DB-Zeile.
- **Rendering**: `useLibrary` lädt die gefilterte Liste seitenweise (500er
  Schritte, `library:list` + `library:count`) statt alles auf einmal;
  `MediaGrid`/`SoundList` fordern bei Bedarf weitere Seiten nach. Die Filterung bleibt an das aktive Profil gebunden.

## Medien-Verarbeitung

- **Thumbnails:** FFmpeg erzeugt ein Einzelbild pro Video (begrenzte
  Parallelität, Disk-Cache, Timeout-Schutz).
- **Schnitt:** stream-copy (`-c copy`) für verlustfreies, schnelles Trimmen.
- **Komprimieren:** H.264, Bitrate aus Zielgrösse und Dauer berechnet.
- **Audiospuren:** via FFmpeg-Probe erkannt; Umschalten per stream-copy-Remux.
- **Historische Kompatibilität:** `download_history` bleibt als bestehende
  Nutzerdatenablage erhalten; es gibt dafür kein aktives Downloader-Feature.

## Build & Release

```bash
./scripts/release-candidate/ci-package.ps1 local
```

Das Skript gibt den Pfad zum geprüften Installer und seiner Prüfsumme aus. Native Module
(`better-sqlite3`) werden via `asarUnpack` bereitgestellt. Das geprüfte
FFmpeg-/FFprobe-Paar und der native Prozesshelfer liegen in `resources/bin`.
Produktionspakete verwenden die Ressourcen-Allowlist und das Manifest der
tatsächlich ausgegebenen Builddateien, damit alte Ausgaben nicht hineinrutschen.

## Tests & Verifikation

`npm run test` (vitest) und `npm run typecheck` müssen grün sein.
Manuelle Kerntests: Ordner hinzufügen → Raster + Thumbnails; Player,
Schnitt, Komprimieren; Neustart → Daten erhalten.
