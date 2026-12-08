import json
import tempfile
import unittest
from email.message import Message
from urllib.error import HTTPError
from pathlib import Path
from intake import Intake
from publisher import publish_one, publish_with_token, issue_payload


class PublisherTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.app = Intake(Path(tmp.name)/'test.db','https://test.example','test-key',lambda _: {})
        with self.app.transaction() as cx:
            cx.execute("INSERT INTO invites(guild,member,nonce,issued,expires,title,body,status,submitted,publication,approved_repo) VALUES (?,?,?,?,?,?,?,?,?,?,?)",('1','2','fixture',1,3,'Title','Use @team for help','new',2,'pending','nashmesh/nashmesh.github.io'))

    def test_creation_is_verified_and_cannot_be_replayed(self):
        calls = []
        def github(method, route, payload=None):
            calls.append((method,route))
            if method == 'POST':
                self.assertNotIn('@team',json.dumps(payload))
                self.assertIn('submitted on behalf',payload['body'])
                return {'number':19,'body':payload['body']}
            return {'number':19,'html_url':'https://github.com/nashmesh/nashmesh.github.io/issues/19','body':issue_payload({'nonce':'fixture','title':'Title','body':'Use @team for help'})['body']}
        self.assertTrue(publish_one(self.app,github))
        self.assertFalse(publish_one(self.app,github))
        self.assertEqual(['POST','GET'],[m for m,_ in calls])
        with self.app.transaction() as cx:
            self.assertEqual('published',cx.execute('SELECT publication FROM invites').fetchone()[0])

    def test_uncertain_post_is_not_retried(self):
        def github(*_):
            raise TimeoutError()
        self.assertTrue(publish_one(self.app,github))
        self.assertFalse(publish_one(self.app,github))
        with self.app.transaction() as cx:
            self.assertEqual('review',cx.execute('SELECT publication FROM invites').fetchone()[0])

    def test_definitive_auth_rejection_leaves_item_queued_and_stops_drain(self):
        def github(method, path, data):
            raise HTTPError(path,401,'Unauthorized',Message(),None)
        self.assertFalse(publish_one(self.app,github))
        with self.app.transaction() as cx:
            self.assertEqual('pending',cx.execute('SELECT publication FROM invites').fetchone()[0])

    def test_missing_token_never_claims_the_item(self):
        def read_token():
            raise FileNotFoundError()
        self.assertFalse(publish_with_token(self.app,read_token))
        with self.app.transaction() as cx:
            self.assertEqual('pending',cx.execute('SELECT publication FROM invites').fetchone()[0])

    def test_verify_401_after_creation_is_not_requeued(self):
        def github(method,path,payload=None):
            if method=='POST':
                return {'number':19}
            raise HTTPError(path,401,'Unauthorized',Message(),None)
        self.assertTrue(publish_one(self.app,github))
        self.assertFalse(publish_one(self.app,github))
        with self.app.transaction() as cx:
            self.assertEqual('review',cx.execute('SELECT publication FROM invites').fetchone()[0])
