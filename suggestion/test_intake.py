import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from intake import Intake


def send_request(app, path, key, payload=None, service=False):
    body = json.dumps(payload or {}).encode()
    env = dict(PATH_INFO=path, REQUEST_METHOD='POST', HTTP_HOST='suggest.example.org',
               HTTP_ORIGIN='https://suggest.example.org', CONTENT_TYPE='application/json',
               CONTENT_LENGTH=str(len(body)))
    env['wsgi.input'] = BytesIO(body)
    env['HTTP_AUTHORIZATION' if service else 'HTTP_X_INVITE'] = ('Bearer ' if service else '') + key
    statuses = []
    result = app(env, lambda status, _: statuses.append(status))
    return int(statuses[0].split()[0]), json.loads(b''.join(result))


class IntakeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = Path(self.tmp.name) / 'intake.db'
        self.app = Intake(self.db, 'https://suggest.example.org', 'test-service-key', lambda _: {}, now=lambda: 100)

    def request(self, *args):
        return send_request(self.app, *args)

    def test_brand_assets_are_same_origin_and_have_binary_content_types(self):
        for path, mime, magic in (
            ('/nashmesh-logo.webp', 'image/webp', b'RIFF'),
            ('/fira-mono-400.woff2', 'font/woff2', b'wOF2'),
            ('/fira-mono-700.woff2', 'font/woff2', b'wOF2'),
        ):
            with self.subTest(path=path):
                response = []
                data = b''.join(self.app(dict(PATH_INFO=path, REQUEST_METHOD='GET', HTTP_HOST='suggest.example.org'),
                                         lambda status, headers: response.extend((status, dict(headers)))))
                self.assertEqual('200 OK', response[0])
                self.assertEqual(mime, response[1]['Content-Type'])
                self.assertTrue(data.startswith(magic))
                self.assertIn("img-src 'self'; font-src 'self'", response[1]['Content-Security-Policy'])

    def test_four_followups_are_supported_and_submission_requires_consent(self):
        self.app.model = lambda _: {'question':'What should happen next?'}
        _, invite = self.request('/bot/invite','test-service-key',{'guild':'1','user':'2'},True)
        key = invite['invite']
        turns = [{'question':f'Question {i}?','answer':'An answer'} for i in range(4)]
        self.assertEqual(200,self.request('/api/interview',key,{'idea':'Legend','turns':turns,'finish':False})[0])
        self.assertEqual(400,self.request('/api/submit',key,{'title':'Legend','body':'Explain.'})[0])
        self.assertEqual(200,self.request('/api/submit',key,{'title':'Legend','body':'Explain.','publish':True,'repo':'nashmesh/nashmesh.github.io'})[0])
        self.assertEqual('pending',self.app.next_publication()['publication'])

    def test_invite_can_only_submit_once_and_status_is_private(self):
        member = {'guild':'1','user':'2'}
        self.assertEqual(404,self.request('/bot/invite','guest',member,True)[0])
        _, a = self.request('/bot/invite','test-service-key',member,True)
        _, b = self.request('/bot/invite','test-service-key',member,True)
        self.assertEqual(a['invite'], b['invite'])
        self.assertEqual(200,self.request('/api/submit',a['invite'],{'title':'Legend','body':'Explain node colors.','publish':True,'repo':'nashmesh/nashmesh.github.io'})[0])
        self.assertEqual(410,self.request('/api/submit',a['invite'],{'title':'Replace','body':'No.'})[0])
        self.assertEqual('new',self.request('/bot/status','test-service-key',member,True)[1]['items'][0]['status'])
        self.assertEqual([],self.request('/bot/status','test-service-key',{'guild':'1','user':'3'},True)[1]['items'])

    def test_transcript_resets_do_not_bypass_persistent_model_limit(self):
        times=iter(range(100,10000,10))
        self.app.now=times.__next__
        self.app.model=lambda data: {'title':'Map','body':'Explain it.'} if data['finish'] else {'question':'What is missing?'}
        _, invite=self.request('/bot/invite','test-service-key',{'guild':'1','user':'2'},True)
        for i in range(10):
            self.assertEqual(200,self.request('/api/interview',invite['invite'],{'idea':'Map','turns':[],'finish':False})[0])
        self.assertEqual(429,self.request('/api/interview',invite['invite'],{'idea':'Map','turns':[],'finish':False})[0])
        self.assertEqual(200,self.request('/api/submit',invite['invite'],{'title':'Map','body':'Improve navigation.','publish':True,'repo':'nashmesh/nashmesh.github.io'})[0])

    def test_eighth_answer_forces_draft_and_starts_completion_cooldown(self):
        clock=[100]
        self.app.now=lambda: clock[0]
        def model(data):
            self.assertTrue(data['finish'])
            clock[0]+=15
            return {'title':'Map','body':'Add a legend.'}
        self.app.model=model
        _, invite=self.request('/bot/invite','test-service-key',{'guild':'1','user':'2'},True)
        turns=[{'question':f'Question {i}?','answer':'Answer'} for i in range(8)]
        data={'idea':'Map','turns':turns,'finish':False}
        self.assertEqual(200,self.request('/api/interview',invite['invite'],data)[0])
        self.assertEqual(429,self.request('/api/interview',invite['invite'],data)[0])

    def test_concurrent_submissions_only_queue_one_issue(self):
        _, invite=self.request('/bot/invite','test-service-key',{'guild':'1','user':'2'},True)
        def submit(i):
            return self.request('/api/submit',invite['invite'],{'title':f'Map {i}','body':'Improve navigation.','publish':True,'repo':'nashmesh/nashmesh.github.io'})[0]
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual([200,410],sorted(pool.map(submit,range(2))))
        self.assertIsNotNone(self.app.next_publication())
        self.assertIsNone(self.app.next_publication())

    def test_submission_checks_expiry_after_acquiring_the_lock(self):
        _, invite=self.request('/bot/invite','test-service-key',{'guild':'1','user':'2'},True)
        clock=[invite['expires']-1]
        self.app.now=lambda: clock[0]
        original=self.app.transaction
        @contextmanager
        def delayed_transaction():
            with original() as cx:
                clock[0]+=1
                yield cx
        self.app.transaction=delayed_transaction
        self.assertEqual(410,self.request('/api/submit',invite['invite'],{'title':'Map','body':'Add a key.','publish':True,'repo':'nashmesh/nashmesh.github.io'})[0])
