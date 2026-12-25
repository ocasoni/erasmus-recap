# Un secondo.

Un diario video personale pensato per il telefono. Palette crema, lime, lilla e corallo, calendario a sette colonne e un secondo per data. Il nome è provvisorio e modificabile.

## Cosa funziona

- Registrazione con fotocamera frontale o posteriore e arresto automatico dopo un secondo; audio se autorizzato.
- Importazione di video MP4, MOV, WebM e altri formati decodificabili da FFmpeg, fino a 250 MB. Per video lunghi, cursore per selezionare il secondo da tenere.
- Anteprima, nuove riprese illimitate e salvataggio soltanto alla conferma.
- Una clip definitiva per data, fino a 180 date. Puoi riempire giorni passati e sostituire o eliminare i loro ricordi. Le date future sono disabilitate.
- Sostituzione protetta: il video precedente resta disponibile finché la conversione e il nuovo salvataggio non sono riusciti. Il server rileva modifiche concorrenti da altre finestre.
- Normalizzazione sul server: MP4 H.264, verticale 720 × 1280, 30 fotogrammi, durata di un secondo, audio AAC a 48 kHz. I video orizzontali sono adattati con margini crema senza tagliare l’immagine. Le registrazioni leggermente più corte vengono completate ripetendo l’ultimo fotogramma.
- Calendario con miniature reali, navigazione per mese e accesso ai singoli ricordi.
- Montaggio MP4 sul server, con audio originale e ordine cronologico, di tutto l’archivio, del mese visualizzato o di un intervallo. Giorni vuoti saltati. Elaborazione in background e download finale.
- Download della singola clip o di tutte le clip in un archivio ZIP con date e file JSON di riepilogo. Le clip scaricate sono le versioni normalizzate di un secondo; il file lungo importato non viene conservato.
- Salvataggio dei video su disco e indice SQLite: i dati restano dopo riavvii del browser e del server. Nessun caricamento verso servizi di terze parti, font esterni o analytics.

## Avvio sul computer

Servono **Python 3.11 o successivo** e **FFmpeg con ffprobe e il codec libx264**. Non servono pacchetti Python o Node.

Installa FFmpeg dal gestore pacchetti del computer, ad esempio `brew install ffmpeg` su macOS o `sudo apt install ffmpeg` su Ubuntu. Su Windows installa Python e FFmpeg e rendili disponibili nel PATH.

Su Windows può essere necessario installare anche i dati dei fusi orari: `python -m pip install tzdata`.

Dalla cartella del progetto:

```bash
python3 server.py
```

Apri **http://localhost:8000** nel browser. Su Windows il comando può essere `python server.py`.

Il salvataggio avviene nella cartella `data/`, creata automaticamente accanto al server. Per fermare: Ctrl+C. Per riprendere: lo stesso comando, nella stessa cartella, conservando `data/`.

## Uso reale da telefono

Questo progetto è codice pronto per essere provato e configurato: **non è già pubblicato su Internet**.

La fotocamera del browser richiede un contesto sicuro: HTTPS, oppure localhost quando usi il browser sullo stesso computer del server. L’indirizzo HTTP del computer nella rete Wi-Fi non basta per attivarla da telefono. La galleria resta una possibilità quando il browser permette l’accesso ai file.

Per il telefono, metti il server dietro un reverse proxy HTTPS (per esempio Caddy) con dominio e certificato validi, oppure usa un tunnel HTTPS affidabile per una prova temporanea. Mantieni frontend e API sulla stessa origine. Configura il proxy per accettare upload fino a 250 MB e non interrompere le conversioni dopo pochi secondi. Il server integrato è adatto a un prototipo personale; un servizio pubblico richiede un server applicativo e configurazione operativa adeguati.

Esempio su macOS/Linux, impostando una password lunga scelta da te:

```bash
export HOST=0.0.0.0
export SECONDO_PASSWORD='sostituisci-con-una-password-lunga-e-privata'
export SECONDO_SECURE_COOKIE=1
python3 server.py
```

Con `SECONDO_SECURE_COOKIE=1` il browser invia il cookie soltanto su HTTPS. Non usare questa opzione per una prova su HTTP locale con password. Il server rifiuta l’ascolto su tutte le interfacce senza una password di almeno 12 caratteri.

Apri l’indirizzo HTTPS in Safari su iPhone o Chrome su Android, consenti fotocamera e microfono e prova una ripresa. Per un’esperienza simile a un’app, usa “Aggiungi alla schermata Home”. Il manifest permette l’apertura autonoma sui browser compatibili; questa versione richiede una connessione e non include notifiche o funzionamento offline.

**Prima dell’uso continuativo è necessaria una verifica sul telefono reale**, soprattutto con Safari iOS: i permessi, i formati del registratore e l’importazione di alcuni video possono cambiare secondo dispositivo e versione. La galleria è prevista come alternativa. Aprendo il file HTML direttamente dal disco non si avviano né il server né l’archivio.

## Configurazione

| Variabile | Valore iniziale | Uso |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Interfaccia di ascolto. |
| `PORT` | `8000` | Porta del server. |
| `SECONDO_DATA` | `data/` accanto a server.py | Directory persistente per database e video. |
| `SECONDO_TIMEZONE` | `Europe/Rome` | Fuso orario per il cambio del giorno. |
| `SECONDO_PASSWORD` | vuota | Password del diario; obbligatoria se esposto in rete. |
| `SECONDO_SECURE_COOKIE` | `0` | Impostare `1` quando si usa HTTPS. |

Il progetto gestisce **un diario personale con una password**, non account multipli. Per più utenti occorrono autenticazione per account, separazione degli archivi, quote e gestione degli accessi.

Le sessioni sono invalidate quando il server riparte; i video rimangono. La password è una variabile d’ambiente e non è inserita nei file del progetto. Video e database sono memorizzati in chiaro sul disco del server: proteggi l’accesso alla macchina e ai backup.

## Memoria e backup

180 clip occupano uno spazio variabile in base al contenuto. Non vengono cancellate automaticamente quando si raggiunge il limite: puoi sostituire una data esistente oppure scaricare e liberare dei giorni. Lo spazio disponibile sul server deve contenere anche i file temporanei degli upload e dei montaggi.

Per un backup ripristinabile dell’intero diario, ferma il server e copia **tutta la cartella `data/`**. Per ripristinarlo, rimetti la cartella e riavvia. Usa un disco persistente se lo ospiti su un servizio cloud; un filesystem temporaneo perderebbe i video ai riavvii o alle nuove distribuzioni.

Lo ZIP scaricato dal sito è un archivio portabile dei video, non un ripristino automatico del database. L’importazione in blocco di uno ZIP non è inclusa.

I montaggi usano una copia delle clip presenti al momento della richiesta, così sostituire un giorno durante l’elaborazione non danneggia il risultato. Gli export sono temporanei: vengono eliminati dopo 24 ore alla successiva richiesta di esportazione e diventano non scaricabili dopo un riavvio; puoi sempre ricrearli dal calendario. Non aggiungiamo musica ai tuoi ricordi.

## Verifica

```bash
python3 -m unittest discover -s tests -v
```

I test richiedono FFmpeg e verificano il flusso HTTP con video sintetici, ritaglio di un secondo, durata e formati, sostituzione, conflitti, limite di 180 date, giorni futuri, autenticazione, download parziale ed esportazione cronologica.

Per verificare anche la logica di calendario e la schermata di anteprima senza dipendenze aggiuntive, se hai Node 18 o successivo:

```bash
node tests/check_frontend.mjs
```

Questo controllo usa elementi simulati e non sostituisce una verifica visiva e della fotocamera in un browser reale.

File principali: `server.py` per archivio, conversione e API; `static/index.html` per struttura; `static/style.css` per grafica; `static/app.js` per calendario, fotocamera e interazioni.
