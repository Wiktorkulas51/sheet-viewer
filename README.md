# Mini arkusz (sheet-viewer)

Dwuklik na pliku otwiera prostą tabelę: CSV i TSV do edycji, Excel i ODS tylko do odczytu.

- **Instalacja:** `npm install`, potem `pwsh -File install.ps1`. Usunięcie: `pwsh -File install.ps1 -Uninstall`.
- **Ręczny start:** `node server.mjs <plik>`.
- **Testy:** `npm test`.
- **Działanie:** `launch.vbs` uruchamia lokalny serwer na losowym porcie i okno Chrome z osobnym profilem. Serwer kończy pracę kilka sekund po zamknięciu okna.
- **Zapis CSV:** po każdej zmianie. Nietknięte komórki zostają w pliku bajt w bajt, razem z kodowaniem, separatorem i końcami linii.
- **Kopie:** przed pierwszą zmianą w sesji, w `%LOCALAPPDATA%/sheet-viewer/backups` (ostatnie 50).
- **Zmiana pliku przez inny program:** strona wczytuje nową wersję, a przy konflikcie nie nadpisuje pliku.
