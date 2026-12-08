"""Private single-instance suggestion service for the NashMesh Discord bot."""
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from http import HTTPStatus
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

ROOT = Path(__file__).parent
MAX_TURNS = 8
MAX_ATTEMPTS = MAX_TURNS + 2
DAY = 86400
WEBSITE = 'nashmesh/nashmesh.github.io'
CORESCOPE = 'nashmesh/CoreScope'
REPOS = (WEBSITE, CORESCOPE)


class Denied(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message


def field(value, limit, optional=False):
    if not isinstance(value, str) or len(value) > limit or (not optional and not value.strip()):
        raise Denied(400, 'Check the fields and try again.')
    return value.strip()


def reply(start, code, content, mime='application/json'):
    body = json.dumps(content).encode() if mime == 'application/json' else content
    start(f'{code} {HTTPStatus(code).phrase}', [('Content-Type', mime), ('Content-Length', str(len(body))),
        ('Cache-Control', 'no-store'), ('Referrer-Policy', 'no-referrer'), ('X-Robots-Tag','noindex, nofollow, noarchive'),
        ('X-Content-Type-Options','nosniff'), ('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")])
    return [body]


def payload(e):
    try:
        length = int(e.get('CONTENT_LENGTH', ''))
        if not 0 < length <= 65_536 or e.get('CONTENT_TYPE') != 'application/json':
            raise ValueError()
        data = json.loads(e['wsgi.input'].read(length))
        if not isinstance(data, dict):
            raise ValueError()
        return data
    except (ValueError, RecursionError):
        raise Denied(400, 'Invalid request.') from None


class Intake:
    def __init__(self, db, origin, key, model: Callable[[dict[str, Any]], object], *, now=time.time):
        self.db, self.origin, self.key, self.model, self.now = db, origin, key.encode(), model, now
        self.inference = threading.BoundedSemaphore(1)
        with self.transaction() as cx:
            cx.execute('''CREATE TABLE IF NOT EXISTS invites(
                id INTEGER PRIMARY KEY, guild TEXT NOT NULL, member TEXT NOT NULL,
                nonce TEXT NOT NULL UNIQUE, issued INTEGER NOT NULL, expires INTEGER NOT NULL,
                title TEXT, body TEXT, status TEXT, submitted INTEGER, last_ai INTEGER,
                publication TEXT, issue_url TEXT, ai_attempts INTEGER NOT NULL DEFAULT 0,
                CHECK ((submitted IS NULL) = (status IS NULL)))''')
            if 'approved_repo' not in {row['name'] for row in cx.execute('PRAGMA table_info(invites)')}:
                cx.execute('ALTER TABLE invites ADD COLUMN approved_repo TEXT')
            cx.execute('CREATE INDEX IF NOT EXISTS member_invites ON invites(guild, member, issued)')

    @contextmanager
    def transaction(self):
        cx = sqlite3.connect(self.db, timeout=4)
        cx.row_factory = sqlite3.Row
        try:
            with cx:
                cx.execute('BEGIN IMMEDIATE')
                yield cx
        finally:
            cx.close()

    def token(self, nonce):
        return nonce + '.' + hmac.digest(self.key, b'invite:' + nonce.encode(), 'sha256').hex()

    def next_publication(self, repo=WEBSITE):
        if repo not in REPOS:
            return None
        with self.transaction() as cx:
            row = cx.execute("SELECT id,title,body,nonce,publication FROM invites WHERE publication='pending' AND approved_repo=? ORDER BY id LIMIT 1", (repo,)).fetchone()
            if row:
                cx.execute("UPDATE invites SET publication='sending' WHERE id=?", (row['id'],))
                return dict(row)

    def finish_publication(self, ident, outcome, url=None):
        with self.transaction() as cx:
            cx.execute("UPDATE invites SET publication=?, issue_url=? WHERE id=? AND publication='sending'", (outcome,url,ident))

    def bot(self, path, e):
        if not hmac.compare_digest(e.get('HTTP_AUTHORIZATION', '').encode(), b'Bearer ' + self.key):
            raise Denied(404, 'Not found.')
        data = payload(e)
        g, u = data.get('guild'), data.get('user')
        if any(not isinstance(v, str) or not re.fullmatch(r'[1-9][0-9]{0,19}', v) for v in (g, u)):
            raise Denied(400, 'Invalid member.')
        with self.transaction() as cx:
            now = int(self.now())
            if path == '/bot/status':
                rows = cx.execute('SELECT id, status, publication, issue_url FROM invites WHERE guild=? AND member=? AND submitted IS NOT NULL ORDER BY id DESC LIMIT 8', (g,u))
                return {'items':[dict(row) for row in rows]}
            active = cx.execute('SELECT nonce, expires FROM invites WHERE guild=? AND member=? AND submitted IS NULL AND expires>?', (g,u,now)).fetchone()
            if active:
                return {'invite': self.token(active['nonce']), 'expires': active['expires']}
            n = cx.execute('SELECT count(*) FROM invites WHERE guild=? AND member=? AND issued>?', (g,u,now-7*DAY)).fetchone()[0]
            if n >= 2:
                raise Denied(429, 'Invite limit reached. Try again when an older invitation is a week old.')
            nonce, expires = secrets.token_urlsafe(24), now + 2*DAY
            cx.execute('INSERT INTO invites(guild, member, nonce, issued, expires) VALUES(?,?,?,?,?)', (g,u,nonce,now,expires))
            return {'invite':self.token(nonce), 'expires':expires}

    def guest(self, path, e):
        key = e.get('HTTP_X_INVITE','')
        match = re.fullmatch(r'([A-Za-z0-9_-]{32})\.[0-9a-f]{64}',key)
        if not match or not hmac.compare_digest(key,self.token(match[1])):
            raise Denied(404, 'Invalid invitation.')
        data = payload(e)
        ai = path == '/api/interview'
        if ai and not self.inference.acquire(blocking=False):
            raise Denied(429, 'The local AI is busy. Try again or write your own draft.')
        attempted_id = None
        try:
            with self.transaction() as cx:
                now = int(self.now())
                row = cx.execute('SELECT id, expires, submitted, last_ai, ai_attempts FROM invites WHERE nonce=?', (match[1],)).fetchone()
                if row is None:
                    raise Denied(404, 'Invalid invitation.')
                if row['submitted'] is not None:
                    raise Denied(410, 'This invitation is closed. The suggestion has already been submitted.')
                if row['expires'] <= now:
                    raise Denied(410, 'This invitation has expired.')
                if path == '/api/status':
                    return {'open': True}
                if path == '/api/submit':
                    if data.get('publish') is not True:
                        raise Denied(400, 'Confirm that this suggestion will be public on GitHub.')
                    repo = data.get('repo')
                    if repo not in REPOS:
                        raise Denied(400, 'Choose the exact public GitHub repository before submitting.')
                    title, body = field(data.get('title'),120), field(data.get('body'),8000)
                    cx.execute("UPDATE invites SET title=?, body=?, status='new', submitted=?, publication='pending', approved_repo=? WHERE id=?", (title,body,now,repo,row['id']))
                    return {'saved':True,'publication':'pending'}
                idea = field(data.get('idea'),1000)
                turns = data.get('turns')
                if type(data.get('finish')) is not bool or not isinstance(turns,list) or len(turns)>MAX_TURNS or any(not isinstance(t, dict) for t in turns):
                    raise Denied(400, 'Invalid interview.')
                turns = [{'question':field(t.get('question'),280),'answer':field(t.get('answer'),600,True)} for t in turns]
                if row['last_ai'] is not None and now - row['last_ai'] < 3:
                    raise Denied(429, 'Give the local AI a moment before trying again.')
                if row['ai_attempts'] >= MAX_ATTEMPTS:
                    raise Denied(429, 'This interview has reached its request limit. You can still write your own draft.')
                attempted_id = row['id']
                cx.execute('UPDATE invites SET ai_attempts=ai_attempts+1 WHERE id=?', (attempted_id,))
            finish = data['finish'] or len(turns)==MAX_TURNS or row['ai_attempts']>=MAX_TURNS
            try:
                result = self.model({'idea':idea,'turns':turns,'finish':finish})
                if not isinstance(result,dict):
                    raise ValueError('Invalid model result')
                if finish or 'question' not in result:
                    repo, reason = result.get('repo'), result.get('reason')
                    if repo not in REPOS or not isinstance(reason, str) or not reason.strip():
                        repo, reason = None, 'The AI did not identify a clear destination. Choose the right repository or return to the interview.'
                    return {'title':field(result['title'],120),'body':field(result['body'],8000),'repo':repo,'reason':reason.strip() if len(reason.strip()) <= 280 else reason.strip()[:277].rstrip()+'…'}
                question = field(result['question'],280)
                if question.casefold() in {t['question'].casefold() for t in turns} or re.search(r'https?[:/]|password|api key|home address|private key|phone number|credential',question,re.I):
                    raise ValueError()
                return {'question':question}
            except (ValueError, TypeError, OSError, KeyError, IndexError, Denied):
                raise Denied(502, 'The local AI did not respond. Retry or write your own draft.') from None
        finally:
            if ai:
                try:
                    if attempted_id is not None:
                        with self.transaction() as cx:
                            cx.execute('UPDATE invites SET last_ai=? WHERE id=?', (int(self.now()),attempted_id))
                finally:
                    self.inference.release()

    def __call__(self,e,start):
        path, method = e['PATH_INFO'],e['REQUEST_METHOD']
        assets = {
            '/': ('index.html', 'text/html; charset=utf-8'),
            '/page.js': ('page.js', 'application/javascript; charset=utf-8'),
            '/page.css': ('page.css', 'text/css; charset=utf-8'),
            '/nashmesh-logo.webp': ('nashmesh-logo.webp', 'image/webp'),
            '/fira-mono-400.woff2': ('fira-mono-400.woff2', 'font/woff2'),
            '/fira-mono-700.woff2': ('fira-mono-700.woff2', 'font/woff2'),
        }
        try:
            if method=='POST' and path in ('/bot/invite','/bot/status'):
                return reply(start,200,self.bot(path,e))
            if e.get('HTTP_HOST')!=urlsplit(self.origin).netloc:
                raise Denied(404,'Not found.')
            if method=='GET' and path in assets:
                name,mime = assets[path]
                return reply(start,200,(ROOT/name).read_bytes(),mime)
            if method=='POST' and e.get('HTTP_ORIGIN')==self.origin and path in ('/api/submit','/api/status','/api/interview'):
                return reply(start,200,self.guest(path,e))
            raise Denied(404,'Not found.')
        except Denied as error:
            return reply(start,error.code,{'error':error.message})
        except sqlite3.Error:
            return reply(start,503,{'error':'Intake storage is temporarily unavailable.'})
