import json
import subprocess
import unittest
from unittest.mock import patch

from server import local_model

PAYLOAD = {'idea': 'A test suggestion.', 'turns': [], 'finish': True}
RESPONSE = subprocess.CompletedProcess([], 0, stdout=json.dumps({'choices': [{'message': {'content': '{"title":"Draft"}'}}]}).encode())


class ModelTransportTest(unittest.TestCase):
    def test_unconfigured_model_never_makes_a_network_request(self):
        with patch.dict('os.environ', {}, clear=True), patch('server.subprocess.run') as run:
            with self.assertRaises(OSError):
                local_model(PAYLOAD)
            run.assert_not_called()

    def test_transport_uses_only_explicit_url_and_model(self):
        env = {'SUGGEST_MODEL_URL': 'https://model.example.invalid:9443/private/v1/chat/completions', 'SUGGEST_MODEL_NAME': 'test-local'}
        with patch.dict('os.environ', env, clear=True), patch('server.subprocess.run', return_value=RESPONSE) as run:
            self.assertEqual({'title': 'Draft'}, local_model(PAYLOAD))
        args, kwargs = run.call_args
        self.assertIn(env['SUGGEST_MODEL_URL'], args[0])
        self.assertNotIn('--resolve', args[0])
        self.assertEqual('test-local', json.loads(kwargs['input'])['model'])

    def test_optional_address_uses_configured_host_and_port(self):
        env = {'SUGGEST_MODEL_URL': 'https://model.example.invalid:9443/v1/chat/completions', 'SUGGEST_MODEL_NAME': 'test-local', 'SUGGEST_MODEL_ADDRESS': '192.0.2.42'}
        with patch.dict('os.environ', env, clear=True), patch('server.subprocess.run', return_value=RESPONSE) as run:
            local_model(PAYLOAD)
        args = run.call_args.args[0]
        self.assertEqual('model.example.invalid:9443:192.0.2.42', args[args.index('--resolve')+1])

    def test_invalid_endpoint_and_address_fail_closed(self):
        for values in ({'SUGGEST_MODEL_URL':'http://model.example.invalid/v1/chat/completions'},
                       {'SUGGEST_MODEL_URL':'https://name:pass@model.example.invalid/v1/chat/completions'},
                       {'SUGGEST_MODEL_ADDRESS':'other.example.invalid'}):
            env = {'SUGGEST_MODEL_URL': 'https://model.example.invalid/v1/chat/completions', 'SUGGEST_MODEL_NAME': 'test-local', **values}
            with self.subTest(values=values), patch.dict('os.environ', env, clear=True), patch('server.subprocess.run') as run:
                with self.assertRaises(OSError):
                    local_model(PAYLOAD)
                run.assert_not_called()
