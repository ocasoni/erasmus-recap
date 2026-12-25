"""Integration checks against a real HTTP server and real FFmpeg conversions."""
import datetime as dt
import http.client
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest
import zipfile
import io

spec = importlib.util.spec_from_file_location('diary', Path(__file__).resolve().parents[1] / 'server.py')
diary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(diary)


class DiaryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture_dir = tempfile.TemporaryDirectory()
        cls.fixture = Path(cls.fixture_dir.name) / 'source.mp4'
        subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','color=c=red:s=160x90:r=30:d=1',
                        '-f','lavfi','-i','color=c=blue:s=160x90:r=30:d=2',
                        '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=3',
                        '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map','[v]','-map','2:a',
                        '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',str(cls.fixture)],check=True)
        cls.source = cls.fixture.read_bytes()

    @classmethod
    def tearDownClass(cls):
        cls.fixture_dir.cleanup()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        diary.DATA = Path(self.directory.name)
        diary.PASSWORD = ''
        diary.JOBS.clear()
        diary.initialize()
        self.server = diary.ThreadingHTTPServer(('127.0.0.1',0),diary.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever,daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]
        self.day = (dt.date.fromisoformat(diary.today()) - dt.timedelta(days=1)).isoformat()

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()
        self.directory.cleanup()
        diary.PASSWORD = ''

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1',self.port,timeout=60)
        connection.request(method,path,body,{'X-Secondo':'1',**(headers or {})})
        response = connection.getresponse()
        result = response.read()
        response_headers = dict(response.getheaders())
        status = response.status
        connection.close()
        if response_headers.get('Content-Type','').startswith('application/json'):
            result = json.loads(result)
        return status,result,response_headers

    def upload(self, day=None, revision='', start=0, source=None):
        return self.request('POST',f'/api/clips/{day or self.day}?start={start}',self.source if source is None else source,{'X-Revision':revision,'Content-Type':'video/mp4'})

    def probe(self, path):
        return json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(path)]))

    def wait_export(self, kind='movie'):
        status,job,_ = self.request('POST','/api/exports',json.dumps({'kind':kind}).encode())
        self.assertEqual(status,202,job)
        for _ in range(120):
            status,data,_ = self.request('GET',f"/api/exports/{job['id']}")
            if data['status'] != 'working':
                self.assertEqual(data['status'],'ready',data)
                return data
            time.sleep(.1)
        self.fail('Export timed out')

    def test_exact_second_and_selected_segment(self):
        status,clip,_ = self.upload(start=1.2)
        self.assertEqual(status,200,clip)
        path = diary.DATA / 'media' / (clip['revision'] + '.mp4')
        info = self.probe(path)
        video = next(s for s in info['streams'] if s['codec_type']=='video')
        self.assertEqual((video['width'],video['height']),(720,1280))
        self.assertEqual(video['nb_frames'],'30')
        self.assertAlmostEqual(float(info['format']['duration']),1,places=2)
        self.assertTrue(any(s['codec_type']=='audio' for s in info['streams']))
        pixel = subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-vf','crop=2:2:360:640,scale=1:1','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'])
        self.assertGreater(pixel[2],200)  # Blue second, rather than the red first second.
        self.assertLess(pixel[0],30)

    def test_replacement_is_unique_and_failed_upload_keeps_old_clip(self):
        _,first,_ = self.upload()
        status,_,_ = self.upload(revision=first['revision'],source=b'not a video')
        self.assertEqual(status,422)
        self.assertTrue((diary.DATA / 'media' / (first['revision']+'.mp4')).exists())
        status,second,_ = self.upload(revision=first['revision'],start=1)
        self.assertEqual(status,200)
        self.assertNotEqual(first['revision'],second['revision'])
        self.assertFalse((diary.DATA / 'media' / (first['revision']+'.mp4')).exists())
        _,listing,_ = self.request('GET','/api/clips')
        self.assertEqual(len(listing['clips']),1)
        self.assertEqual(listing['clips'][0]['date'],self.day)

    def test_stale_revision_and_future_dates_are_rejected(self):
        _,first,_ = self.upload()
        self.assertEqual(self.upload()[0],409)
        status,_,_ = self.request('DELETE',f'/api/clips/{self.day}',headers={'X-Revision':'stale'})
        self.assertEqual(status,409)
        future = (dt.date.fromisoformat(diary.today())+dt.timedelta(days=1)).isoformat()
        self.assertEqual(self.upload(day=future)[0],400)
        self.assertEqual(self.upload(day='2026-02-31')[0],400)
        self.assertEqual(self.request('DELETE',f'/api/clips/{self.day}',headers={'X-Revision':first['revision']})[0],200)

    def test_capacity_keeps_all_dates_and_allows_replacement(self):
        _,first,_ = self.upload()
        base = dt.date.fromisoformat(self.day)
        with diary.connect() as db:
            for index in range(1,180):
                db.execute('INSERT INTO clips VALUES (?,?,?)',((base-dt.timedelta(days=index)).isoformat(),f'{index:032x}','test'))
        self.assertEqual(self.upload(day=(base-dt.timedelta(days=181)).isoformat())[0],409)
        self.assertEqual(self.upload(revision=first['revision'])[0],200)
        _,listing,_ = self.request('GET','/api/clips')
        self.assertEqual(len(listing['clips']),180)

    def test_private_media_and_mutation_guard(self):
        _,clip,_ = self.upload()
        diary.PASSWORD = 'a-long-private-password'
        self.assertEqual(self.request('GET','/api/clips')[0],401)
        self.assertEqual(self.request('GET',clip['video'])[0],401)
        self.assertEqual(self.request('POST','/api/login',b'{"password":"wrong"}')[0],401)
        status,_,headers = self.request('POST','/api/login',b'{"password":"a-long-private-password"}')
        self.assertEqual(status,200)
        cookie = headers['Set-Cookie'].split(';')[0]
        self.assertIn('HttpOnly',headers['Set-Cookie'])
        self.assertEqual(self.request('GET',clip['video'],headers={'Cookie':cookie})[0],200)
        self.assertEqual(self.request('DELETE',f'/api/clips/{self.day}',headers={'Cookie':cookie,'X-Revision':clip['revision'],'Origin':'https://other.example'})[0],403)

    def test_range_requests_for_phone_video_playback(self):
        _,clip,_ = self.upload()
        status,data,headers = self.request('GET',clip['video'],headers={'Range':'bytes=0-99'})
        self.assertEqual(status,206)
        self.assertEqual(len(data),100)
        self.assertTrue(headers['Content-Range'].startswith('bytes 0-99/'))
        self.assertEqual(self.request('GET',clip['video'],headers={'Range':'bytes=999999999-'})[0],416)

    def test_chronological_mp4_export_and_zip(self):
        # Upload the later (blue) date first, and the earlier (red) date second.
        self.assertEqual(self.upload(start=1.1)[0],200)
        earlier = (dt.date.fromisoformat(self.day)-dt.timedelta(days=1)).isoformat()
        self.assertEqual(self.upload(day=earlier,start=0)[0],200)
        data = self.wait_export()
        status,movie,_ = self.request('GET',data['url'])
        self.assertEqual(status,200)
        output = diary.DATA / 'check.mp4'; output.write_bytes(movie)
        info = self.probe(output)
        self.assertAlmostEqual(float(info['format']['duration']),2,places=2)
        for offset,channel in ((.1,0),(1.1,2)):
            pixel = subprocess.check_output(['ffmpeg','-v','error','-ss',str(offset),'-i',str(output),'-vf','crop=2:2:360:640,scale=1:1','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'])
            self.assertGreater(pixel[channel],200)
        backup = self.wait_export('originals')
        _,raw,_ = self.request('GET',backup['url'])
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            self.assertEqual(sorted(archive.namelist()),sorted([f'{earlier}.mp4',f'{self.day}.mp4','calendario.json']))
            self.assertEqual(json.loads(archive.read('calendario.json'))['dates'],[earlier,self.day])

    def test_silent_short_video_is_padded_to_one_second(self):
        short = Path(self.directory.name) / 'short.webm'
        subprocess.run(['ffmpeg','-v','error','-y','-f','lavfi','-i','color=c=green:s=90x160:r=30:d=0.7','-c:v','libvpx',str(short)],check=True)
        status,clip,_ = self.upload(source=short.read_bytes())
        self.assertEqual(status,200,clip)
        info = self.probe(diary.DATA / 'media' / (clip['revision']+'.mp4'))
        self.assertAlmostEqual(float(info['format']['duration']),1,places=2)
        self.assertEqual(next(s for s in info['streams'] if s['codec_type']=='video')['nb_frames'],'30')


if __name__ == '__main__':
    unittest.main()
