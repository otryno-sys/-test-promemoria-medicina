# Un Passo Alla Volta — Progetto Android Nativo (GitHub Actions)

Questo progetto racchiude `index.html` (v2.14) dentro un'app Android nativa con:
- **Impronta digitale e riconoscimento volto nativi** (`androidx.biometric`)
- **Sveglia mattutina reale** anche a telefono bloccato (`AlarmManager.setAlarmClock` + notifica a schermo intero + suoneria nativa + ripristino automatico al riavvio)
- **Notifiche native giornaliere per l'umore** (10:30, 16:00, 21:30)
- **Video privati della capsula** salvati nella cache interna dell'app tramite `FileProvider` (non finiscono nella Galleria pubblica)
- **Contesto HTTPS locale** (`WebViewAssetLoader`) per hashing SHA-256 nativo del PIN e salvataggio sicuro di `localStorage` e `IndexedDB`
- **Condivisione / salvataggio backup** e chiamate/SMS SOS nativi (`tel:`, `sms:`)

## Come compilare l'APK da smartphone con GitHub (senza PC)

1. Estrai questo file ZIP sul telefono (usando l'app **Archivio** / File Manager).
2. Apri `https://github.com` dal browser del telefono (consigliato attivare "Sito desktop" nel menu di Chrome) e accedi al tuo account.
3. Crea un nuovo repository **Private** (es. `un-passo-alla-volta`) spuntando **Add a README file** così viene creato subito il branch `main`.
4. Carica i file del progetto mantenendo esattamente le stesse cartelle:
   - `.github/workflows/build-apk.yml`
   - `settings.gradle.kts`, `build.gradle.kts`, `gradle.properties`, `.gitignore`
   - `app/build.gradle.kts`, `app/proguard-rules.pro`
   - `app/src/main/...` (tutti i file dentro `AndroidManifest.xml`, `assets/index.html`, `java/...`, `res/...`)
   *(Nota: se da browser mobile non riesci a caricare la cartella nascosta `.github`, creala a mano cliccando **Add file → Create new file**, scrivi nel campo nome esattamente `.github/workflows/build-apk.yml` e incolla il contenuto del file).*
5. Vai nella scheda **Actions** del repository: vedrai partire automaticamente **Compila APK Un Passo Alla Volta** (oppure avvialo col pulsante **Run workflow**).
6. Dopo circa 3–5 minuti comparirà la spunta verde: entra nel workflow completato, scorri fino ad **Artifacts** e scarica `un-passo-alla-volta-apk`.
7. Estrai lo ZIP scaricato sul telefono e tocca `app-debug.apk` per installarlo!

## Aggiornamenti futuri
Per cambiare la grafica o le funzioni dell'app in futuro, ti basterà sostituire solo il file `app/src/main/assets/index.html` su GitHub: la compilazione ripartirà automaticamente e ti genererà il nuovo APK aggiornato.
