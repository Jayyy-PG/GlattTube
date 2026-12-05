# Erster Push und Release auf GitHub

Das neue Repository `Jayyy-PG/GlattTube` mit der ID `1484512246` ist laut Eigentümer privat und leer. Die GlattTube-Historie bleibt lokal im bisherigen Arbeitsordner. Das alte öffentliche Download-Repository und seine Releases gehören nicht zu diesem Push.

## Erster Push ins private Repository

1. Melde dich auf GitHub als `Jayyy-PG` an und prüfe, dass dir das private Repository gehört. Mit der GitHub CLI kannst du Name, ID und Sichtbarkeit prüfen.

   ```powershell
   gh api repos/Jayyy-PG/GlattTube --jq '{id, full_name, private}'
   ```

2. Prüfe im vorbereiteten Export den ersten Commit, den Arbeitsstand und das Ziel.

   ```powershell
   git log -1 --oneline
   git status --short
   git remote -v
   git ls-remote --heads origin
   ```

   Die letzte Abfrage sollte für das leere Repository keine Branches ausgeben. Bei einer unerwarteten ID, Sichtbarkeit oder einem bereits vorhandenen Branch zuerst das Ziel prüfen.

3. Übertrage den vorbereiteten Branch. Du kannst das Repository danach privat lassen. Die vorbereiteten Workflows starten keine Build- oder Release-Jobs in privaten Repositories.

   ```powershell
   git push -u origin main
   ```

## Später öffentlich freigeben

1. Prüfe die Produktaufnahmen in beiden READMEs und ihre [Mediencredits](demo-library/SOURCES.md). Aktiviere MFA, private Sicherheitsmeldungen und den Schutz für `main`. Stelle das Repository erst bei deiner Freigabe öffentlich. Nutze die kostenlosen Standard-Runner und lass kostenpflichtiges Mehrkontingent aus.
2. Lege unter **Settings → Environments** die Umgebung `windows-release` an und beschränke Deployments auf `main`. Melde dich in der offiziellen GitHub CLI an. Registriere den lokal vorbereiteten Ed25519-Schlüssel als derselbe Windows-Benutzer, unter dessen Konto der Schlüssel erstellt wurde.

   ```powershell
   ./scripts/release-candidate/register-update-key.ps1 -Register -ExpectedRepositoryId 1484512246
   ```

3. Folge für Binärdateien dem [Release-Ablauf](RELEASING.md). Prüfe zuerst die vollständigen Quellarchive und Hinweise. Führe anschliessend den Release-Workflow und den Installationstest in einer isolierten Windows-VM aus. Das öffentliche Repository kann vorher den Quellcode enthalten. [Drittanbieterhinweise](../THIRD_PARTY_NOTICES.md)
