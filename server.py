#!/usr/bin/env python3
"""Un secondo — private, single-user video diary. Python 3.11+ and FFmpeg."""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import http.cookies
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit
from zoneinfo import ZoneInfo
import zipfile

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get('SECONDO_DATA', ROOT / 'data')).resolve()
ZONE = ZoneInfo(os.environ.get('SECONDO_TIMEZONE', 'Europe/Rome'))
HOST = os.environ.get('HOST', '127.0.0.1')
PORT = int(os.environ.get('PORT', '8000'))
PASSWORD = os.environ.get('SECONDO_PASSWORD', '')
SECURE_COOKIE = os.environ.get('SECONDO_SECURE_COOKIE', '0') == '1'
MAX_BYTES = 250 * 1024 * 1024
LIMIT = 180
LOCK = threading.RLock()
JOBS: dict = {}
SESSION = secrets.token_urlsafe(48)
LOGIN_FAILURES: dict = {}


class Problem(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def today():
    return dt.datetime.now(ZONE).date().isoformat()


def connect():
    connection = sqlite3.connect(DATA / 'diary.sqlite3', timeout=30)
    connection.row_factory = sqlite3.Row
    return connection


def initialize():
    for folder in (DATA, DATA / 'media', DATA / 'work', DATA / 'exports'):
        folder.mkdir(parents=True, exist_ok=True)
    with connect() as db:
        db.execute('CREATE TABLE IF NOT EXISTS clips (day TEXT PRIMARY KEY, uid TEXT NOT NULL, updated TEXT NOT NULL)')
    # Work directories are temporary; never remove confirmed media on startup.
    for item in (DATA / 'work').iterdir():
        if item.is_dir():
            shutil.rmtree(item, ignore_errors=True)


def validate_day(value):
    try:
        if dt.date.fromisoformat(value).isoformat() != value or value > today():
            raise ValueError()
    except ValueError:
        raise Problem(400, 'Scegli una data valida, fino a oggi.')
    return value


def record(row):
    return {'date': row['day'], 'revision': row['uid'], 'updated': row['updated'],
            'video': f"/media/{row['uid']}.mp4", 'thumbnail': f"/media/{row['uid']}.jpg"}


def run(command, timeout=120):
    result = subprocess.run(command, capture_output=True, timeout=timeout)
    if result.returncode:
        raise Problem(422, 'Questo video non è leggibile. Prova con un altro file MP4, MOV o WebM.')
    return result.stdout


def normalize(source, destination, thumbnail, start):
    try:
        info = json.loads(run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(source)]))
        videos = [s for s in info['streams'] if s['codec_type'] == 'video']
        if not videos:
            raise Problem(422, 'Il file deve contenere un video.')
        duration = float(info.get('format', {}).get('duration', videos[0].get('duration', 0)))
        if duration and start >= duration:
            raise Problem(400, 'Il secondo selezionato è fuori dal video.')
        has_audio = any(s['codec_type'] == 'audio' for s in info['streams'])
        cmd = ['ffmpeg', '-v', 'error', '-nostdin', '-y', '-ss', str(start), '-i', str(source)]
        if not has_audio:
            cmd += ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']
        cmd += ['-map', '0:v:0', '-map', '0:a:0' if has_audio else '1:a:0',
                '-vf', 'fps=30,scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=720:1280:(ow-iw)/2:(oh-ih)/2:color=0xfff8ed,setsar=1,tpad=stop_mode=clone:stop_duration=1',
                '-af', 'aresample=48000,apad', '-t', '1', '-c:v', 'libx264', '-preset', 'veryfast',
                '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-ar', '48000',
                '-video_track_timescale', '15360', '-map_metadata', '-1', '-movflags', '+faststart', str(destination)]
        run(cmd)
        run(['ffmpeg', '-v', 'error', '-nostdin', '-y', '-i', str(destination), '-frames:v', '1', '-vf', 'scale=216:384', str(thumbnail)])
    except (ValueError, KeyError, subprocess.TimeoutExpired):
        raise Problem(422, 'Non riesco a elaborare questo video. Prova con una clip più breve.')


def ensure_revision(row, expected):
    actual = row['uid'] if row else ''
    if expected is None or not hmac.compare_digest(actual, expected):
        raise Problem(409, 'Questo giorno è cambiato in un’altra finestra. Riaprilo prima di continuare.')


def export_worker(job_id, clips, kind, work):
    job = JOBS[job_id]
    try:
        if kind == 'originals':
            output = DATA / 'exports' / f'{job_id}.zip'
            with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_STORED) as archive:
                for index, row in enumerate(clips):
                    archive.write(work / f'{index:03}.mp4', f"{row['day']}.mp4")
                    job['progress'] = round((index + 1) / len(clips) * 99)
                archive.writestr('calendario.json', json.dumps({'timezone': str(ZONE), 'dates': [r['day'] for r in clips]}, indent=2))
        else:
            output = DATA / 'exports' / f'{job_id}.mp4'
            playlist = work / 'clips.txt'
            playlist.write_text(''.join(f"file '{index:03}.mp4'\nduration 1\n" for index in range(len(clips))))
            process = subprocess.Popen(['ffmpeg', '-v', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0',
                '-i', str(playlist), '-vf', 'fps=30', '-af', 'aresample=async=1:first_pts=0', '-t', str(len(clips)),
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart',
                '-progress', 'pipe:1', str(output)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            for line in process.stdout:
                if line.startswith('out_time_us='):
                    try:
                        job['progress'] = min(99, round(int(line.strip().split('=')[1]) / (len(clips) * 10000)))
                    except ValueError:
                        pass
            process.stdout.close()
            if process.wait() != 0:
                raise RuntimeError('export failed')
        job.update(status='ready', progress=100, url=f'/exports/{output.name}',
                   filename=f"un-secondo_{clips[0]['day']}_{clips[-1]['day']}{output.suffix}")
    except Exception:
        job.update(status='error', message='Il montaggio non è riuscito. Riprova tra poco.')
    finally:
        shutil.rmtree(work, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        # Do not log uploaded filenames, cookies or credentials.
        pass

    def headers_common(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'same-origin')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Frame-Options', 'SAMEORIGIN')
        self.send_header('Permissions-Policy', 'camera=(self), microphone=(self)')

    def json(self, data, status=200, cookie=None):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.headers_common()
        if cookie:
            self.send_header('Set-Cookie', cookie)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authenticated(self):
        if not PASSWORD:
            return True
        try:
            jar = http.cookies.SimpleCookie(self.headers.get('Cookie', ''))
            return hmac.compare_digest(jar['secondo_session'].value, SESSION)
        except (KeyError, http.cookies.CookieError):
            return False

    def require_auth(self):
        if not self.authenticated():
            raise Problem(401, 'Inserisci la password del tuo diario.')

    def read_body(self, limit=4096):
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            raise Problem(400, 'Richiesta non valida.')
        if length < 0 or length > limit:
            self.close_connection = True
            raise Problem(413, 'File troppo grande. Scegli un video sotto i 250 MB.')
        return self.rfile.read(length)

    def mutation_guard(self):
        if self.headers.get('X-Secondo') != '1':
            raise Problem(403, 'Richiesta non consentita.')
        origin = self.headers.get('Origin')
        if origin and urlsplit(origin).netloc != self.headers.get('Host'):
            raise Problem(403, 'Origine non consentita.')

    def file(self, path, download=None, head=False):
        if not path.is_file():
            raise Problem(404, 'File non trovato.')
        size = path.stat().st_size
        start, end, status = 0, size - 1, 200
        range_header = self.headers.get('Range')
        if range_header:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', range_header)
            if not match or not any(match.groups()):
                raise Problem(416, 'Intervallo non valido.')
            a, b = match.groups()
            if a:
                start = int(a)
                end = min(int(b), end) if b else end
            else:
                start = max(0, size - int(b))
            if start > end or start >= size:
                raise Problem(416, 'Intervallo non valido.')
            status = 206
        self.send_response(status)
        self.headers_common()
        self.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(end - start + 1))
        self.send_header('Accept-Ranges', 'bytes')
        if status == 206:
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        if download:
            self.send_header('Content-Disposition', f'attachment; filename="{download}"')
        self.end_headers()
        if not head:
            with path.open('rb') as stream:
                stream.seek(start)
                remaining = end - start + 1
                while remaining:
                    chunk = stream.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

    def do_GET(self):
        self.dispatch('GET')

    def do_HEAD(self):
        self.dispatch('HEAD')

    def do_POST(self):
        self.dispatch('POST')

    def do_DELETE(self):
        self.dispatch('DELETE')

    def dispatch(self, method):
        try:
            self.route(method)
        except Problem as error:
            if method in ('POST', 'DELETE'):
                self.close_connection = True
            self.json({'error': error.message}, error.status)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self.close_connection = True
            self.json({'error': 'Qualcosa non ha funzionato. Riprova.'}, 500)

    def route(self, method):
        parsed = urlsplit(self.path)
        path, query = unquote(parsed.path), parse_qs(parsed.query)
        if method in ('POST', 'DELETE'):
            self.mutation_guard()
        if path == '/api/login' and method == 'POST':
            key = self.client_address[0]
            failures, since = LOGIN_FAILURES.get(key, (0, time.time()))
            if time.time() - since > 300:
                failures, since = 0, time.time()
            if failures >= 12:
                raise Problem(429, 'Troppi tentativi. Riprova tra cinque minuti.')
            try:
                supplied = json.loads(self.read_body()).get('password', '')
            except (ValueError, AttributeError):
                raise Problem(400, 'Richiesta non valida.')
            if not isinstance(supplied, str) or not hmac.compare_digest(hashlib.sha256(supplied.encode()).digest(), hashlib.sha256(PASSWORD.encode()).digest()):
                LOGIN_FAILURES[key] = (failures + 1, since)
                raise Problem(401, 'La password non è corretta.')
            LOGIN_FAILURES.pop(key, None)
            return self.json({'ok': True}, cookie=f'secondo_session={SESSION}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000' + ('; Secure' if SECURE_COOKIE else ''))
        if path == '/api/logout' and method == 'POST':
            return self.json({'ok': True}, cookie='secondo_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
        if path.startswith(('/api/', '/media/', '/exports/')):
            self.require_auth()
        if path == '/api/clips' and method == 'GET':
            with connect() as db:
                clips = [record(row) for row in db.execute('SELECT * FROM clips ORDER BY day')]
            return self.json({'clips': clips, 'today': today(), 'timezone': str(ZONE), 'limit': LIMIT})
        match = re.fullmatch(r'/api/clips/(\d{4}-\d{2}-\d{2})', path)
        if match and method in ('POST', 'DELETE'):
            day = validate_day(match[1])
            expected = self.headers.get('X-Revision')
            with LOCK, connect() as db:
                row = db.execute('SELECT * FROM clips WHERE day=?', (day,)).fetchone()
                ensure_revision(row, expected)
                if method == 'DELETE':
                    if not row:
                        raise Problem(404, 'Questo giorno è già vuoto.')
                    db.execute('DELETE FROM clips WHERE day=?', (day,))
                    db.commit()
                    self.remove_media(row['uid'])
                    return self.json({'ok': True})
                if row is None and db.execute('SELECT COUNT(*) FROM clips').fetchone()[0] >= LIMIT:
                    raise Problem(409, 'Hai raggiunto 180 ricordi. Scarica una copia prima di liberare un giorno.')
            try:
                start = float(query.get('start', ['0'])[0])
                if not 0 <= start <= 86400:
                    raise ValueError()
            except ValueError:
                raise Problem(400, 'Selezione del secondo non valida.')
            # Stream uploads to disk, not RAM. A replacement commits only after processing.
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                raise Problem(400, 'Dimensione del file non valida.')
            if not 0 < length <= MAX_BYTES:
                raise Problem(413, 'Scegli un video sotto i 250 MB.')
            uid = secrets.token_hex(16)
            with tempfile.TemporaryDirectory(dir=DATA / 'work') as folder:
                source = Path(folder) / 'source'
                with source.open('wb') as stream:
                    remaining = length
                    while remaining:
                        chunk = self.rfile.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise Problem(400, 'Caricamento interrotto. Il vecchio ricordo è ancora al suo posto.')
                        stream.write(chunk)
                        remaining -= len(chunk)
                video, thumb = Path(folder) / 'clip.mp4', Path(folder) / 'thumb.jpg'
                normalize(source, video, thumb, start)
                with LOCK, connect() as db:
                    row = db.execute('SELECT * FROM clips WHERE day=?', (day,)).fetchone()
                    ensure_revision(row, expected)
                    if row is None and db.execute('SELECT COUNT(*) FROM clips').fetchone()[0] >= LIMIT:
                        raise Problem(409, 'Il calendario contiene già 180 ricordi.')
                    shutil.move(video, DATA / 'media' / f'{uid}.mp4')
                    shutil.move(thumb, DATA / 'media' / f'{uid}.jpg')
                    updated = dt.datetime.now(dt.timezone.utc).isoformat()
                    try:
                        db.execute('INSERT INTO clips VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET uid=excluded.uid, updated=excluded.updated', (day, uid, updated))
                        db.commit()
                    except Exception:
                        self.remove_media(uid)
                        raise
                    if row:
                        self.remove_media(row['uid'])
            return self.json(record({'day': day, 'uid': uid, 'updated': updated}))
        if path == '/api/exports' and method == 'POST':
            try:
                options = json.loads(self.read_body())
                kind = options.get('kind', 'movie')
                start, end = options.get('start', '0001-01-01'), options.get('end', today())
                if kind not in ('movie', 'originals') or start > end:
                    raise ValueError()
                dt.date.fromisoformat(start)
                dt.date.fromisoformat(end)
            except (ValueError, AttributeError, TypeError):
                raise Problem(400, 'Seleziona un intervallo valido.')
            with LOCK:
                # Expire old export files; confirmed clips are never auto-deleted.
                for temporary_export in (DATA / 'exports').iterdir():
                    if temporary_export.is_file() and time.time() - temporary_export.stat().st_mtime > 86400:
                        temporary_export.unlink(missing_ok=True)
                for old_id, old_job in list(JOBS.items()):
                    if time.time() - old_job['created'] > 86400 and old_job['status'] != 'working':
                        for extension in ('.mp4', '.zip'):
                            (DATA / 'exports' / f'{old_id}{extension}').unlink(missing_ok=True)
                        JOBS.pop(old_id, None)
                if sum(j['status'] == 'working' for j in JOBS.values()) >= 2:
                    raise Problem(429, 'È già in corso un montaggio. Attendi che finisca.')
                with connect() as db:
                    clips = [dict(row) for row in db.execute('SELECT * FROM clips WHERE day BETWEEN ? AND ? ORDER BY day', (start, end))]
                if not clips:
                    raise Problem(400, 'Non ci sono ricordi nel periodo selezionato.')
                job_id = secrets.token_hex(16)
                work = Path(tempfile.mkdtemp(dir=DATA / 'work'))
                for index, row in enumerate(clips):
                    shutil.copyfile(DATA / 'media' / f"{row['uid']}.mp4", work / f'{index:03}.mp4')
                JOBS[job_id] = {'status': 'working', 'progress': 0, 'count': len(clips), 'created': time.time()}
                threading.Thread(target=export_worker, args=(job_id, clips, kind, work), daemon=True).start()
            return self.json({'id': job_id}, 202)
        match = re.fullmatch(r'/api/exports/([a-f0-9]{32})', path)
        if match and method == 'GET':
            job = JOBS.get(match[1])
            if not job:
                raise Problem(404, 'Esportazione non trovata. Creane una nuova.')
            return self.json(job)
        match = re.fullmatch(r'/media/([a-f0-9]{32}\.(?:mp4|jpg))', path)
        if match and method in ('GET', 'HEAD'):
            download = None
            if query.get('download'):
                uid = match[1].split('.')[0]
                with connect() as db:
                    row = db.execute('SELECT day FROM clips WHERE uid=?', (uid,)).fetchone()
                download = f"un-secondo_{row['day']}.mp4" if row else match[1]
            return self.file(DATA / 'media' / match[1], download=download, head=method == 'HEAD')
        match = re.fullmatch(r'/exports/([a-f0-9]{32})\.(mp4|zip)', path)
        if match and method in ('GET', 'HEAD'):
            job = JOBS.get(match[1])
            if not job or job['status'] != 'ready':
                raise Problem(404, 'Esportazione non disponibile. Creane una nuova.')
            return self.file(DATA / 'exports' / f'{match[1]}.{match[2]}', download=job['filename'], head=method == 'HEAD')
        if method in ('GET', 'HEAD') and path in ('/', '/index.html', '/style.css', '/app.js', '/manifest.webmanifest', '/icon.svg'):
            return self.file(ROOT / 'static' / ('index.html' if path == '/' else path[1:]), head=method == 'HEAD')
        raise Problem(404, 'Pagina non trovata.')

    @staticmethod
    def remove_media(uid):
        for suffix in ('.mp4', '.jpg'):
            (DATA / 'media' / f'{uid}{suffix}').unlink(missing_ok=True)


if __name__ == '__main__':
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        raise SystemExit('Installa FFmpeg (con ffprobe) prima di avviare il sito.')
    if HOST not in ('127.0.0.1', 'localhost', '::1') and len(PASSWORD) < 12:
        raise SystemExit('Per esporre il diario imposta SECONDO_PASSWORD con almeno 12 caratteri.')
    initialize()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f'Un secondo: http://{HOST}:{PORT} — archivio: {DATA}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
