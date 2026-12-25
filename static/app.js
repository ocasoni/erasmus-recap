'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const state = {clips: new Map(), today: null, month: null, limit: 180, loaded: false, context: null, pending: null, stream: null, recorder: null, facing: 'environment', busy: false, token: 0, job: null, exportTimer: null, view: ''};
const sheet = $('#sheet');
const content = $('#sheet-content');
let toastTimer;
function toast(message) { $('#toast').textContent = message; $('#toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4200); }
function dateObject(day) { return new Date(`${day}T12:00:00Z`); }
function displayDate(day, options = {day: 'numeric', month: 'long'}) { return new Intl.DateTimeFormat('it-IT', {...options, timeZone:'UTC'}).format(dateObject(day)); }
function localDay() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function secondsLabel(n) { return n < 60 ? `${n} ${n === 1 ? 'secondo' : 'secondi'}` : `${Math.floor(n/60)} min${n % 60 ? ` ${n%60} s` : ''}`; }
async function api(url, options = {}) {
  const headers = {'X-Secondo': '1', ...options.headers};
  const response = await fetch(url, {...options, headers, credentials: 'same-origin'});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data.error || 'La connessione si è interrotta. Riprova.'); error.status = response.status; throw error; }
  return data;
}
async function load(initial = false) {
  try {
    const data = await api('/api/clips');
    state.clips = new Map(data.clips.map(clip => [clip.date, clip]));
    state.today = data.today; state.limit = data.limit; state.timezone = data.timezone; state.loaded = true;
    state.month ||= data.today.slice(0,7);
    render();
    return true;
  } catch (error) {
    if (error.status === 401) { showLogin(); return false; }
    if (initial) {
      state.today = localDay(); state.month = state.today.slice(0,7); render();
      $('#calendar-grid').innerHTML = `<div class="connection-message">Il diario non è raggiungibile. Verifica che il server sia avviato e che il telefono sia connesso.<button id="retry-load">Riprova</button></div>`;
      $('#retry-load').onclick = () => load(true);
    } else toast(error.message);
    return false;
  }
}
function render() {
  const count = state.clips.size;
  $('#total-count').textContent = count;
  $('#recap-duration').textContent = count ? `${count} ${count === 1 ? 'ricordo' : 'ricordi'} · ${secondsLabel(count)} di te.` : 'Il primo ricordo è l’inizio di tutto.';
  const todayClip = state.clips.get(state.today);
  $('#today-card').classList.toggle('has-clip', !!todayClip);
  $('#today-label').textContent = todayClip ? 'IL TUO SECONDO DI OGGI È QUI' : 'IL TUO SECONDO DI OGGI';
  $('#today-title').textContent = todayClip ? 'Un altro giorno, tenuto.' : 'Che momento ti tieni?';
  $('#today-subtitle').textContent = todayClip ? 'Riguardalo. O scegli un altro attimo.' : 'Basta un secondo. Davvero.';
  $('#today-card .today-camera').innerHTML = icon(todayClip ? 'check' : 'camera') + '<span class="one-second">1s</span>';
  const [year, month] = state.month.split('-').map(Number);
  $('#month-label').textContent = displayDate(`${state.month}-01`, {month:'long',year:'numeric'}).replace(/^./, c => c.toUpperCase());
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const offset = (new Date(Date.UTC(year, month-1, 1)).getUTCDay()+6)%7;
  let html = '<span class="day-spacer" aria-hidden="true"></span>'.repeat(offset);
  let monthCount = 0;
  for (let d=1;d<=days;d++) {
    const day = `${state.month}-${String(d).padStart(2,'0')}`;
    const clip = state.clips.get(day), future = day > state.today;
    if (clip) monthCount++;
    const cls = ['day', day === state.today ? 'today' : '', clip ? 'filled' : '', future ? 'future' : ''].filter(Boolean).join(' ');
    const label = `${displayDate(day, {day:'numeric',month:'long',year:'numeric'})}${clip ? ', video salvato' : future ? ', giorno futuro' : ', aggiungi un ricordo'}${day === state.today ? ', oggi' : ''}`;
    html += `<button class="${cls}" data-day="${day}" aria-label="${escapeHTML(label)}" ${future || !state.loaded ? 'disabled' : ''} ${day === state.today ? 'aria-current="date"' : ''}>${clip ? `<img src="${clip.thumbnail}" alt="" loading="lazy"><small class="clip-mark">1s</small>` : ''}<span>${d}</span></button>`;
  }
  $('#calendar-grid').innerHTML = html;
  $('#next-month').disabled = state.month >= state.today.slice(0,7);
  $('#calendar-note').textContent = monthCount ? `${monthCount} ${monthCount === 1 ? 'piccolo momento. Tutto tuo.' : 'piccoli momenti. Tutti tuoi.'}` : 'Non serve una giornata speciale.';
}
function changeMonth(offset) {
  const [year, month] = state.month.split('-').map(Number);
  const date = new Date(Date.UTC(year, month-1+offset, 1));
  const next = date.toISOString().slice(0,7);
  if (next > state.today.slice(0,7) || next < '1900-01') return;
  state.month = next; render();
}
function stopCamera() {
  if (state.recorder && state.recorder.state !== 'inactive') {
    state.recorder.onstop = null;
    state.recorder.stop();
  }
  state.stream?.getTracks().forEach(track => track.stop());
  state.stream = null; state.recorder = null;
}
function clearPending() {
  if (state.pending?.url) URL.revokeObjectURL(state.pending.url);
  state.pending = null;
}
function openSheet(title, kicker, view) {
  state.token++;
  stopCamera();
  state.view = view;
  $('#sheet-title').textContent = title;
  $('#sheet-kicker').textContent = kicker;
  $('#close-sheet').hidden = false;
  content.innerHTML = '';
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
  document.body.style.overflow = 'hidden';
}
function closeSheet(force = false) {
  if (state.busy && !force) { toast('Attendi: sto salvando il tuo secondo.'); return; }
  if (state.pending && !force) { showDiscard(); return; }
  state.token++; stopCamera(); clearPending();
  sheet.close(); state.view = ''; document.body.style.overflow = '';
}
function showDiscard() {
  openSheet('Tieni questo attimo?', 'VIDEO NON ANCORA CONFERMATO', 'discard');
  content.innerHTML = `<p>Questa ripresa non è ancora salvata. Se esci, la scarti.${state.clips.has(state.context?.day) ? ' Il ricordo già confermato rimane al suo posto.' : ''}</p><div class="stack"><button class="button dark full" id="back-preview">Torna all’anteprima</button><button class="button outline full" id="discard-close">Scarta ed esci</button></div>`;
  $('#back-preview').onclick = showPreview;
  $('#discard-close').onclick = () => closeSheet(true);
}
function chooseDay(day) {
  if (!state.loaded) { load(true); return; }
  if (day > state.today) return;
  clearPending();
  state.context = {day, revision: state.clips.get(day)?.revision || ''};
  if (state.clips.has(day)) showSaved(); else showChoices();
}
function showChoices() {
  const day = state.context.day;
  openSheet(day === state.today ? 'Il tuo secondo di oggi.' : displayDate(day), day === state.today ? displayDate(day).toUpperCase() : 'UN ATTIMO DA AGGIUNGERE', 'choices');
  content.innerHTML = `<div class="date-sticker">${icon('camera')}${icon('spark','sticker-spark')}</div><p class="center">Un caffè. Una faccia. La strada di casa.<br>Scegli il momento che vuoi tenere.</p><div class="stack"><button class="button dark full" id="open-camera">${icon('camera')}Registra un secondo</button><button class="button outline full" id="open-gallery">${icon('upload')}Scegli dalla galleria</button></div><p class="hint">Puoi rifarlo quante volte vuoi.<br>Il ricordo si salva solo quando premi “Conferma”.</p><div class="inline-error" id="choice-error" role="alert"></div>`;
  $('#open-camera').onclick = () => startCamera();
  $('#open-gallery').onclick = selectFile;
}
function showSaved() {
  const clip = state.clips.get(state.context.day);
  if (!clip) return showChoices();
  openSheet(displayDate(clip.date), 'UN SECONDO, TUTTO TUO', 'saved');
  content.innerHTML = `<div class="video-box"><span class="video-badge">${icon('check')} salvato · 1s</span><video src="${clip.video}" poster="${clip.thumbnail}" controls playsinline loop preload="metadata"></video></div><div class="stack"><button class="button dark full" id="replace-video">${icon('camera')}Sostituisci questo ricordo</button><div class="actions-row"><a class="button outline" href="${clip.video}?download=1">${icon('download')}Scarica</a><button class="button danger" id="delete-video">${icon('trash')}Elimina</button></div></div><p class="hint">Puoi cambiarlo anche in un altro giorno.<br>Resterà nel calendario del ${displayDate(clip.date)}.</p>`;
  $('#replace-video').onclick = showChoices;
  $('#delete-video').onclick = showDelete;
}
function showDelete() {
  openSheet('Lasci questo giorno vuoto?', displayDate(state.context.day).toUpperCase(), 'delete');
  content.innerHTML = `<p>Il video del ${displayDate(state.context.day)} verrà eliminato dall’archivio. Puoi scaricarlo prima, oppure aggiungere un nuovo ricordo in seguito.</p><div class="stack"><button class="button danger full" id="confirm-delete">${icon('trash')}Sì, elimina il video</button><button class="button outline full" id="cancel-delete">Torna al ricordo</button></div><div id="delete-error" class="inline-error" role="alert"></div>`;
  $('#cancel-delete').onclick = showSaved;
  $('#confirm-delete').onclick = async () => {
    state.busy = true; $('#confirm-delete').disabled = true;
    try {
      await api(`/api/clips/${state.context.day}`, {method:'DELETE', headers:{'X-Revision':state.context.revision}});
      state.clips.delete(state.context.day); render(); state.busy = false; closeSheet(true); toast('Giorno liberato. Qui può iniziare un altro ricordo.');
    } catch (error) {
      state.busy = false;
      if (error.status === 409) { closeSheet(true); await load(); toast(error.message); return; }
      $('#confirm-delete').disabled = false; inlineError('#delete-error', error.message);
    }
  };
}
function inlineError(selector, message) { const el = $(selector); if (el) { el.className = 'error-box inline-error'; el.textContent = message; } }
function selectFile() { $('#file-input').value = ''; $('#file-input').click(); }
$('#file-input').addEventListener('change', event => {
  const file = event.target.files[0];
  if (!file || !state.context) return;
  if (file.type && !file.type.startsWith('video/')) { toast('Scegli un video dalla tua galleria.'); return; }
  if (file.size > 250 * 1024 * 1024) { toast('Scegli una clip sotto i 250 MB.'); return; }
  clearPending();
  state.pending = {blob:file, url:URL.createObjectURL(file), start:0, duration:0, recorded:false};
  showPreview();
});
async function startCamera(audio = true) {
  clearPending();
  openSheet('Un secondo. Ci sei?', displayDate(state.context.day).toUpperCase(), 'camera');
  const token = state.token;
  content.innerHTML = `<div class="video-box live ${state.facing === 'user' ? 'mirrored' : ''}" id="camera-box"><video id="live-video" autoplay muted playsinline></video><span class="video-badge" id="camera-status">Apro la fotocamera…</span></div><div class="record-controls"><span class="record-time" id="record-time">1,0 s</span><button class="record-button" id="record-button" aria-label="Registra un secondo" disabled>${icon('camera')}</button><button class="icon-button" id="flip-camera" aria-label="Cambia fotocamera">${icon('flip')}</button></div><p class="hint">Premi una volta. Si ferma da solo dopo un secondo.${audio ? '' : '<br>Registrazione senza audio.'}</p><button class="text-button full" id="camera-gallery">Oppure scegli dalla galleria</button><div id="camera-error" class="inline-error" role="alert"></div>`;
  $('#camera-gallery').onclick = selectFile;
  $('#flip-camera').onclick = () => { state.facing = state.facing === 'environment' ? 'user' : 'environment'; startCamera(audio); };
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    inlineError('#camera-error', 'La fotocamera richiede un indirizzo HTTPS e un browser aggiornato. Puoi comunque caricare una clip dalla galleria.');
    $('#camera-status').textContent = 'Fotocamera non disponibile'; return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:state.facing},width:{ideal:720},height:{ideal:1280},frameRate:{ideal:30}},audio});
    if (token !== state.token || !sheet.open) { stream.getTracks().forEach(track => track.stop()); return; }
    state.stream = stream;
    const video = $('#live-video'); video.srcObject = stream;
    await video.play();
    if (token !== state.token) return;
    $('#camera-status').textContent = 'Tutto pronto · 1s';
    $('#record-button').disabled = false;
    $('#record-button').onclick = recordSecond;
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (state.view === 'camera' && !state.recorder) inlineError('#camera-error', 'La fotocamera è stata interrotta. Chiudi e riaprila.');
    });
  } catch (error) {
    if (token !== state.token) return;
    $('#camera-status').textContent = 'Fotocamera non disponibile';
    inlineError('#camera-error', error.name === 'NotAllowedError' ? 'Consenti l’accesso a fotocamera e microfono nelle impostazioni del browser, oppure scegli dalla galleria.' : 'Non riesco ad aprire la fotocamera. Chiudi altre app che la usano e riprova.');
    if (audio) {
      const retry = document.createElement('button'); retry.className = 'text-button full'; retry.textContent = 'Prova la fotocamera senza microfono'; retry.onclick = () => startCamera(false); content.append(retry);
    }
  }
}
function recordSecond() {
  if (!state.stream || state.recorder) return;
  const token = state.token;
  try {
    const mimeType = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4','video/webm;codecs=vp8,opus','video/webm'].find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(state.stream, {...(mimeType ? {mimeType} : {}),videoBitsPerSecond:3000000});
    state.recorder = recorder;
    const chunks = [];
    let timer, clock;
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => { clearTimeout(timer); clearInterval(clock); stopCamera(); if (token === state.token) { inlineError('#camera-error','La registrazione è stata interrotta. Riapri la fotocamera e riprova.'); $('#record-button').disabled = true; } };
    recorder.onstop = () => {
      clearTimeout(timer); clearInterval(clock);
      if (token !== state.token || !sheet.open) return;
      const blob = new Blob(chunks, {type:recorder.mimeType || mimeType || 'video/webm'});
      state.recorder = null; stopCamera();
      if (!blob.size) { toast('La ripresa è vuota. Riprova.'); showChoices(); return; }
      clearPending(); state.pending = {blob, url:URL.createObjectURL(blob), start:0, duration:1, recorded:true};
      showPreview();
    };
    $('#record-button').disabled = true; $('#record-button').classList.add('recording'); $('#record-button').innerHTML = '';
    $('#flip-camera').disabled = true; $('#camera-gallery').disabled = true;
    $('#camera-status').textContent = 'REC · il tuo attimo';
    const border = document.createElement('div'); border.className = 'video-recording'; $('#camera-box').append(border);
    recorder.start();
    const started = performance.now();
    clock = setInterval(() => { if (token !== state.token) { clearInterval(clock); return; } $('#record-time').textContent = `${Math.max(0,1-(performance.now()-started)/1000).toFixed(1).replace('.',',')} s`; },50);
    timer = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); },1000);
  } catch (_) {
    state.recorder = null; inlineError('#camera-error', 'Questo browser non riesce a registrare. Puoi scegliere un video dalla galleria.');
  }
}
function showPreview() {
  if (!state.pending) return showChoices();
  openSheet('È questo il tuo attimo?', displayDate(state.context.day).toUpperCase(), 'preview');
  const pending = state.pending;
  content.innerHTML = `<div class="video-box"><span class="video-badge">Anteprima · 1s</span><video id="preview-video" src="${pending.url}" playsinline controls preload="metadata"></video></div><div class="trim-control" id="trim-control" hidden><label for="trim-start">Scegli il secondo da tenere<span id="trim-label">0,0 → 1,0 s</span></label><input id="trim-start" type="range" min="0" max="0" step="0.1" value="0"><small>Il video salvato durerà sempre un secondo.</small></div><button class="text-button full" id="preview-play">${icon('play')} Rivedi il secondo selezionato</button><p class="preview-note">${state.clips.has(state.context.day) ? 'Il ricordo precedente resta al suo posto fino alla conferma.' : 'Questo momento non è ancora salvato.'}</p><div class="stack"><button class="button lime full" id="confirm-video">${icon('check')}Conferma questo secondo</button><div class="actions-row"><button class="button outline" id="retake-video">${icon('camera')}Rifai</button><button class="button outline" id="change-file">${icon('upload')}Galleria</button></div></div><div id="save-error" class="inline-error" role="alert"></div><p class="hint" id="save-hint">Formato finale verticale 9:16, con audio se presente.<br>Le riprese orizzontali vengono adattate senza tagli.</p>`;
  const video = $('#preview-video'), range = $('#trim-start');
  function updateTrim() {
    const start = pending.start;
    $('#trim-label').textContent = `${start.toFixed(1).replace('.',',')} → ${(start+1).toFixed(1).replace('.',',')} s`;
    range.value = start;
  }
  video.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(video.duration)) pending.duration = video.duration;
    if (!pending.recorded && pending.duration > 1.05) {
      $('#trim-control').hidden = false;
      range.max = Math.max(0,pending.duration - 1).toFixed(3);
      updateTrim();
    }
    if (pending.start) video.currentTime = pending.start;
  });
  video.addEventListener('timeupdate', () => { if (video.currentTime >= pending.start + 1) video.pause(); });
  video.addEventListener('play', () => { if (video.currentTime >= pending.start+1 || video.currentTime < pending.start) video.currentTime = pending.start; });
  range.oninput = () => { pending.start = Number(range.value); video.pause(); video.currentTime = pending.start; updateTrim(); };
  $('#preview-play').onclick = () => { video.currentTime = pending.start; video.play().catch(() => toast('Tocca il video per riprodurlo.')); };
  $('#retake-video').onclick = () => startCamera();
  $('#change-file').onclick = selectFile;
  $('#confirm-video').onclick = savePending;
}
async function savePending() {
  if (!state.pending || state.busy) return;
  if (!state.clips.has(state.context.day) && state.clips.size >= state.limit) { inlineError('#save-error','Hai già 180 ricordi. Scarica una copia prima di liberare un giorno.'); return; }
  state.busy = true;
  const context = {...state.context}, pending = state.pending;
  const controls = [...content.querySelectorAll('button,input')]; controls.forEach(button => button.disabled = true);
  $('#confirm-video').innerHTML = '<span class="loading-pulse">Salvo il tuo attimo…</span>';
  $('#save-hint').textContent = 'Caricamento e ritaglio in corso. Tieni aperta questa pagina.';
  try {
    const clip = await api(`/api/clips/${context.day}?start=${pending.start}`, {method:'POST', headers:{'X-Revision':context.revision,'Content-Type':pending.blob.type || 'application/octet-stream'}, body:pending.blob});
    state.clips.set(clip.date,clip); state.month = clip.date.slice(0,7); state.busy = false; clearPending(); render(); closeSheet(true); toast('Un secondo in più, tutto tuo. Salvato!');
  } catch (error) {
    state.busy = false;
    if (error.status === 409) {
      await load();
      // Refresh the revision, but require a deliberate second confirmation.
      state.context.revision = state.clips.get(context.day)?.revision || '';
    }
    showPreview(); inlineError('#save-error', error.message);
  }
}
function showExport() {
  if (!state.loaded) { load(true); return; }
  if (state.job) { showJob(state.job); return; }
  clearPending();
  openSheet('Tutti i tuoi attimi.', 'IL TUO MINI FILM', 'export');
  if (!state.clips.size) {
    content.innerHTML = `<div class="empty-icon">${icon('film')}</div><p class="center">Il tuo film comincia con un secondo.<br>Aggiungi il primo ricordo e poi torna qui.</p><button class="button dark full" id="first-memory">${icon('camera')}Crea il primo ricordo</button>`;
    $('#first-memory').onclick = () => chooseDay(state.today); return;
  }
  const dates = [...state.clips.keys()].sort();
  const first = dates[0], last = dates.at(-1);
  content.innerHTML = `<p>Un secondo dopo l’altro, dal più lontano al più recente. I giorni vuoti vengono saltati.</p><label class="form-field">Quali ricordi vuoi unire?<select id="export-period"><option value="all">Tutti i miei ricordi</option><option value="month">Il mese nel calendario</option><option value="custom">Scegli un periodo</option></select></label><div class="range-fields" id="export-dates" hidden><label class="form-field">Dal<input type="date" id="export-start" min="${first}" max="${state.today}" value="${first}"></label><label class="form-field">Al<input type="date" id="export-end" min="${first}" max="${state.today}" value="${last}"></label></div><div class="export-summary">${icon('film')}<div><strong id="export-duration"></strong><span id="export-count"></span></div></div><button class="button dark full" id="start-export">${icon('film')}Crea video MP4${icon('arrow','trailing')}</button><p class="hint">Verticale, con l’audio delle clip.<br>La creazione continua sul server anche se chiudi questa finestra.</p><div id="export-error" class="inline-error" role="alert"></div>`;
  function selection() {
    const period = $('#export-period').value;
    if (period === 'month') { const [y,m] = state.month.split('-').map(Number); return {start:`${state.month}-01`,end:`${state.month}-${new Date(Date.UTC(y,m,0)).getUTCDate()}`}; }
    if (period === 'custom') return {start:$('#export-start').value,end:$('#export-end').value};
    return {start:first,end:last};
  }
  function update() {
    $('#export-dates').hidden = $('#export-period').value !== 'custom';
    const {start,end} = selection();
    const count = dates.filter(day => day >= start && day <= end).length;
    $('#export-duration').textContent = secondsLabel(count);
    $('#export-count').textContent = `${count} ${count === 1 ? 'ricordo' : 'ricordi'} da tenere insieme`;
    $('#start-export').disabled = !count || start > end;
  }
  $('#export-period').onchange = update; $('#export-start').onchange = update; $('#export-end').onchange = update; update();
  $('#start-export').onclick = () => beginExport({...selection(),kind:'movie'});
}
async function beginExport(options) {
  const button = $('#start-export') || $('#download-archive');
  if (button) button.disabled = true;
  try {
    const job = await api('/api/exports', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(options)});
    state.job = {id:job.id,kind:options.kind};
    try { sessionStorage.setItem('secondo-job', JSON.stringify(state.job)); } catch (_) {}
    showJob(state.job);
  } catch (error) {
    if (button) button.disabled = false;
    inlineError($('#export-error') ? '#export-error' : '#archive-error',error.message);
  }
}
function showJob(job) {
  clearPending();
  const isZip = job.kind === 'originals';
  openSheet(isZip ? 'Tutti al sicuro.' : 'Un attimo dopo l’altro.', isZip ? 'PREPARO IL TUO ARCHIVIO' : 'IL TUO FILM PRENDE FORMA', 'job');
  content.innerHTML = `<div class="working-art">${icon(isZip ? 'download' : 'spark')}</div><p class="center" id="job-message">${isZip ? 'Raccolgo le tue clip in un unico archivio ZIP.' : 'Sto unendo i tuoi ricordi in ordine cronologico.'}</p><div class="progress-track" role="progressbar" aria-label="Creazione del video" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="progress-fill" id="job-progress"></div></div><div class="progress-label" id="job-percent">0%</div><p class="hint">Puoi chiudere questa finestra e tornare qui.<br>I tuoi video rimangono nel calendario.</p><div id="job-error" class="inline-error" role="alert"></div>`;
  clearTimeout(state.exportTimer);
  pollJob(job);
}
async function pollJob(job) {
  try {
    const data = await api(`/api/exports/${job.id}`);
    if (state.job?.id !== job.id) return;
    if (data.status === 'ready') {
      if (state.view === 'job' && sheet.open) showReady(data,job); else { toast('Il tuo download è pronto. Lo trovi in “Il tuo film”.'); state.job.ready = true; }
      return;
    }
    if (data.status === 'error') throw new Error(data.message);
    if (state.view === 'job' && sheet.open) {
      $('#job-progress').style.width = `${data.progress}%`; $('#job-percent').textContent = `${data.progress}%`;
      $('.progress-track').setAttribute('aria-valuenow',data.progress);
    }
    state.exportTimer = setTimeout(() => pollJob(job),1200);
  } catch (error) {
    if (state.view === 'job' && sheet.open) {
      inlineError('#job-error',error.message);
      const retry = document.createElement('button'); retry.className = 'button outline full'; retry.textContent = 'Riprova'; content.append(retry);
      retry.onclick = () => { state.job = null; try { sessionStorage.removeItem('secondo-job'); } catch (_) {} showExport(); };
    }
  }
}
function showReady(data,job) {
  const isZip = job.kind === 'originals';
  openSheet(isZip ? 'I tuoi ricordi, con te.' : 'Eccolo. È tutto tuo.', 'PRONTO DA PORTARE CON TE', 'ready');
  content.innerHTML = `${isZip ? `<div class="working-art ready-art">${icon('check')}</div>` : `<div class="video-box"><video controls playsinline preload="metadata" src="${data.url}"></video></div>`}<p class="center">${data.count} ${data.count === 1 ? 'ricordo' : 'ricordi'}${isZip ? ', un file per ogni giorno.' : ` · ${secondsLabel(data.count)} di vita.`}</p><a class="button lime full" href="${data.url}" download="${data.filename}">${icon('download')}${isZip ? 'Scarica archivio ZIP' : 'Scarica il tuo video'}</a><button class="text-button full" id="new-export">Crea un altro ${isZip ? 'archivio' : 'video'}</button><p class="hint">Su iPhone trovi il file nei download di Safari.<br>Da lì puoi condividerlo o salvarlo in Foto.</p>`;
  $('#new-export').onclick = () => { state.job = null; try { sessionStorage.removeItem('secondo-job'); } catch (_) {} showExport(); };
}
function showArchive() {
  if (!state.loaded) return load(true);
  clearPending(); openSheet('Ogni giorno conta.', 'IL TUO ARCHIVIO', 'archive');
  content.innerHTML = `<div class="export-summary">${icon('calendar')}<div><strong>${state.clips.size} / ${state.limit}</strong><span>ricordi salvati · ${secondsLabel(state.clips.size)}</span></div></div><p>I video confermati sono conservati sul server del tuo diario. Non vengono cancellati automaticamente quando arrivi a 180.</p><p>Scarica una copia di tutte le clip: riceverai un archivio ZIP con un video MP4 per ogni data e l’elenco dei giorni.</p><button class="button dark full" id="download-archive" ${state.clips.size ? '' : 'disabled'}>${icon('download')}Scarica tutte le clip</button><div id="archive-error" class="inline-error" role="alert"></div><p class="light-note">Per conservarli nel tempo, mantieni anche una copia esterna. Il diario usa il fuso orario ${escapeHTML(state.timezone || 'Europe/Rome')}.</p>`;
  $('#download-archive').onclick = () => beginExport({kind:'originals'});
}
function showInfo() {
  clearPending(); openSheet('La vita, un secondo alla volta.', 'COME FUNZIONA', 'info');
  content.innerHTML = `<div class="info-list"><div class="info-item"><span class="info-number">1</span><div><strong>Scegli un attimo.</strong><p>Registra un secondo o scegli una clip dalla galleria. Puoi rifarla finché ti va.</p></div></div><div class="info-item"><span class="info-number">2</span><div><strong>Tienilo nel calendario.</strong><p>Conferma un solo video per data. Puoi aggiungere ricordi ai giorni passati e sostituirli quando vuoi.</p></div></div><div class="info-item"><span class="info-number">3</span><div><strong>Riguarda la tua storia.</strong><p>Con “Crea il tuo video” unisci fino a 180 secondi, in ordine cronologico. Fino a tre minuti di te.</p></div></div></div><p class="light-note">Non serve aspettare un’occasione. Anche una giornata normale ha un secondo da tenere.</p><button class="button lime full" id="info-done">Ho un attimo da tenere ${icon('arrow')}</button>`;
  $('#info-done').onclick = () => chooseDay(state.today);
}
function showLogin() {
  clearPending(); openSheet('Uno spazio tutto tuo.', 'IL TUO DIARIO PRIVATO', 'login');
  $('#close-sheet').hidden = true;
  content.innerHTML = `<p class="locked-text">Inserisci la password per aprire i tuoi ricordi.</p><form id="login-form"><label class="form-field">Password<input type="password" id="login-password" autocomplete="current-password" required></label><button class="button lime full" type="submit">Apri il diario ${icon('arrow')}</button><div id="login-error" class="inline-error" role="alert"></div></form>`;
  $('#login-form').onsubmit = async event => {
    event.preventDefault(); const button = $('#login-form button'); button.disabled = true;
    try { await api('/api/login', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('#login-password').value})}); closeSheet(true); await load(true); }
    catch (error) { inlineError('#login-error',error.message); button.disabled = false; }
  };
}
function showMonthPicker() {
  clearPending(); openSheet('Dove torniamo?', 'SCEGLI UN MESE', 'months');
  const [year,month] = state.month.split('-');
  content.innerHTML = `<form id="month-form"><div class="month-dialog-row"><label class="form-field">Mese<select id="pick-month">${Array.from({length:12},(_,i) => `<option value="${String(i+1).padStart(2,'0')}" ${i+1 === +month ? 'selected' : ''}>${displayDate(`2026-${String(i+1).padStart(2,'0')}-01`,{month:'long'})}</option>`).join('')}</select></label><label class="form-field">Anno<input id="pick-year" type="number" min="1900" max="${state.today.slice(0,4)}" value="${year}" required></label></div><button class="button lime full" type="submit">Vai ai ricordi ${icon('arrow')}</button><div id="month-error" class="inline-error" role="alert"></div></form>`;
  $('#month-form').onsubmit = event => { event.preventDefault(); const selected = `${$('#pick-year').value}-${$('#pick-month').value}`; if (selected > state.today.slice(0,7)) return inlineError('#month-error','Questo mese deve ancora arrivare.'); state.month = selected; render(); closeSheet(true); };
}
document.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action) {
    if (state.busy) return;
    if (state.pending) { showDiscard(); return; }
    if (action === 'today') chooseDay(state.today);
    else if (action === 'export') showExport();
    else if (action === 'info') showInfo();
    else if (action === 'archive') showArchive();
  }
  const day = event.target.closest('[data-day]')?.dataset.day;
  if (day) chooseDay(day);
});
$('#previous-month').onclick = () => changeMonth(-1);
$('#next-month').onclick = () => changeMonth(1);
$('#month-label').onclick = () => { if (state.loaded) showMonthPicker(); };
$('#go-today').onclick = () => { state.month = state.today.slice(0,7); render(); };
$('#nav-calendar').onclick = () => { if (sheet.open) closeSheet(); $('#calendar-section').scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',block:'start'}); };
$('#close-sheet').onclick = () => closeSheet();
sheet.addEventListener('cancel', event => { event.preventDefault(); if (state.view !== 'login') closeSheet(); });
sheet.addEventListener('click', event => { if (event.target === sheet && state.view !== 'login') { const r = sheet.getBoundingClientRect(); if (event.clientY < r.top || event.clientX < r.left || event.clientX > r.right) closeSheet(); } });
window.addEventListener('beforeunload', event => { if (state.pending || state.busy) { event.preventDefault(); event.returnValue = ''; } });
function onlineState() { $('#offline-banner').hidden = navigator.onLine; }
window.addEventListener('online', onlineState); window.addEventListener('offline', onlineState); onlineState();
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.view === 'camera') { state.token++; stopCamera(); showChoices(); }
  if (!document.hidden && state.loaded && !state.pending && !state.busy && !sheet.open) load();
});
try { const stored = JSON.parse(sessionStorage.getItem('secondo-job')); if (stored?.id && /^[a-f0-9]{32}$/.test(stored.id)) state.job = stored; } catch (_) {}
load(true);
