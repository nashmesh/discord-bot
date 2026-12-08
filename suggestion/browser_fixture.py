"""Disposable loopback browser fixture; never contacts Discord, GitHub or a model."""
import sys
from pathlib import Path
from wsgiref.simple_server import make_server
from intake import Intake


def model(data):
    if data['finish']:
        return {'title':'Map legend','body':'Explain the colors used for repeaters.','repo':'nashmesh/CoreScope','reason':'CoreScope owns the analyzer and coverage map.'}
    return {'question':f'What should detail {len(data["turns"])+1} be?'}


app = Intake(Path(sys.argv[1]),'http://127.0.0.1:8376','fixture-only',model,now=iter(range(100, 100000, 5)).__next__)
with make_server('127.0.0.1',8376,app) as server:
    server.serve_forever()
