"""Publish approved drafts under a dedicated GitHub installation identity."""
import hashlib
import json
from urllib.error import HTTPError
import urllib.request
from http.client import HTTPException

from intake import REPOS, WEBSITE


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def issue_payload(row):
    title = ' '.join(row['title'].split())
    marker = hashlib.sha256(row['nonce'].encode()).hexdigest()[:24]
    return {'title':title.replace('@','@\u200b'),
            'body':row['body'].replace('@','@\u200b') + f'\n\n---\n*Bot-submitted on behalf of a NashMesh Discord contributor.*\n<!-- nashmesh-intake:{marker} -->'}


def github_client(token):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    def request(method, route, payload=None):
        request = urllib.request.Request('https://api.github.com'+route,method=method,
            headers={'Authorization':'Bearer '+token,'Content-Type':'application/json','Accept':'application/vnd.github+json',
                     'X-GitHub-Api-Version':'2022-11-28','User-Agent':'NashMesh-Suggestions'},
            data=json.dumps(payload).encode() if payload is not None else None)
        with opener.open(request,timeout=12) as response:
            return json.loads(response.read(262144))
    return request


def publish_with_token(intake, read_token, repo=WEBSITE):
    if repo not in REPOS:
        return False
    try:
        token = read_token()
    except (OSError, ValueError):
        return False
    # Snapshot once, before claiming a row. A broker rotation cannot make this read fail mid-send.
    return publish_one(intake,github_client(token),repo)


def publish_one(intake, github, repo=WEBSITE):
    row = intake.next_publication(repo)
    if row is None:
        return False
    try:
        issues = f'/repos/{repo}/issues'
        draft = issue_payload(row)
        try:
            result = github('POST',issues,draft)
        except HTTPError as error:
            error.close()
            if error.code == 401:
                # GitHub rejected authentication before creation. Wait for token refresh.
                intake.finish_publication(row['id'],'pending')
                return False
            raise
        number = result['number']
        if type(number) is not int or number < 1:
            raise ValueError('Invalid issue number')
        issue = github('GET',f'{issues}/{number}')
        url = f'https://github.com/{repo}/issues/{number}'
        if issue['html_url'] != url or issue.get('number') != number or issue.get('body') != draft['body']:
            raise ValueError('Unexpected readback')
    except (OSError, HTTPException, ValueError, TypeError, IndexError, KeyError) as error:
        if isinstance(error,HTTPError):
            error.close()
        # A transport failure cannot distinguish rejection from creation. Never blindly retry a POST.
        intake.finish_publication(row['id'],'review')
    else:
        intake.finish_publication(row['id'],'published',url)
    return True
