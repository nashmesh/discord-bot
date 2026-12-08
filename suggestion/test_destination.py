import sqlite3
import tempfile
import unittest
from pathlib import Path
from intake import Intake
from test_intake import send_request
from publisher import publish_one


class DestinationTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / 'intake.db'
        self.app = Intake(self.db,'https://suggest.example.org','test-service-key',lambda _: {},now=lambda: 100)

    def request(self, *args):
        return send_request(self.app, *args)

    def invite(self, user='2'):
        return self.request('/bot/invite','test-service-key',{'guild':'1','user':user},True)[1]['invite']

    def test_interview_surfaces_supported_recommendation_and_reason(self):
        self.app.model = lambda _: {'title':'Historical reach','body':'Show historical repeater reach.','repo':'nashmesh/CoreScope','reason':'CoreScope owns historical packet analytics.'}
        code, review = self.request('/api/interview',self.invite(),{'idea':'Historical reach','turns':[],'finish':True})
        self.assertEqual(200,code)
        self.assertEqual('nashmesh/CoreScope',review.get('repo'))
        self.assertIn('historical packet',review['reason'])

    def test_unknown_model_target_abstains(self):
        self.app.model = lambda _: {'title':'An idea','body':'Make it better.','repo':'someone/unknown','reason':'guess'}
        _, review = self.request('/api/interview',self.invite(),{'idea':'Make it better','turns':[],'finish':True})
        self.assertIsNone(review['repo'])
        self.assertNotIn('guess',review['reason'])

    def test_submit_requires_an_explicit_allowed_public_destination(self):
        invite=self.invite()
        draft={'title':'Historical reach','body':'Show historical repeater reach.','publish':True}
        for repo in (None,'someone/unknown','https://github.com/nashmesh/CoreScope'):
            self.assertEqual(400,self.request('/api/submit',invite,{**draft,'repo':repo})[0])
        self.assertEqual(200,self.request('/api/submit',invite,{**draft,'repo':'nashmesh/CoreScope'})[0])
        with sqlite3.connect(self.db) as cx:
            self.assertEqual(('nashmesh/CoreScope','pending'),cx.execute('select approved_repo,publication from invites').fetchone())

    def test_publisher_skips_legacy_drafts_and_only_posts_to_approved_repo(self):
        with self.app.transaction() as cx:
            cx.execute("INSERT INTO invites(guild,member,nonce,issued,expires,title,body,status,submitted,publication) VALUES ('1','99','legacy',1,3,'Original','Older draft','new',2,'pending')")
        invite=self.invite()
        self.assertEqual(200,self.request('/api/submit',invite,{'title':'Historical reach','body':'Show historical repeater reach.','publish':True,'repo':'nashmesh/CoreScope'})[0])
        calls=[]
        def github(method,path,body=None):
            calls.append((method,path,body))
            return {'number':19,'html_url':'https://github.com/nashmesh/CoreScope/issues/19','body':calls[0][2]['body']}
        self.assertFalse(publish_one(self.app,github,'nashmesh/nashmesh.github.io'))
        self.assertTrue(publish_one(self.app,github,'nashmesh/CoreScope'))
        self.assertFalse(publish_one(self.app,github,'nashmesh/CoreScope'))
        self.assertEqual([('POST','/repos/nashmesh/CoreScope/issues'),('GET','/repos/nashmesh/CoreScope/issues/19')],[(m,p) for m,p,_ in calls])
        with sqlite3.connect(self.db) as cx:
            self.assertEqual([(None,'pending',None),('nashmesh/CoreScope','published','https://github.com/nashmesh/CoreScope/issues/19')],cx.execute('select approved_repo,publication,issue_url from invites order by id').fetchall())
