import importlib.util
import os
import pathlib
import shutil
import subprocess
import unittest
from unittest.mock import patch

RUNNER_PATH = pathlib.Path(__file__).with_name('macos-app-runner.py')
WORKFLOW_PATH = pathlib.Path(__file__).resolve().parents[2] / '.github/workflows/nimi-app-macos-build.yml'
SPEC = importlib.util.spec_from_file_location('macos_app_runner', RUNNER_PATH)
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class MacOSAppRunnerTests(unittest.TestCase):
    def test_validate_authority_allows_public_https_registries(self):
        allowed = [
            'github.com:443',
            'api.github.com:443',
            'objects.githubusercontent.com:443',
            'registry.npmjs.org:443',
            'pypi.org:443',
            'files.pythonhosted.org:443',
            'proxy.golang.org:443',
            'cdn.playwright.dev:443',
            'results-receiver.actions.githubusercontent.com:443',
            'foo123.blob.core.windows.net:443',
        ]
        for target in allowed:
            self.assertEqual(runner.validate_authority(target), target.split(':')[0])

    def test_validate_authority_blocks_private_literals_and_non_443(self):
        blocked = [
            'github.com:80',
            'github.com:22',
            '127.0.0.1:443',
            '10.0.0.1:443',
            '192.168.1.1:443',
            '169.254.169.254:443',
            '[::1]:443',
            '::1:443',
            'localhost:443',
            'foo.localhost:443',
            'macbook.local:443',
            'router.lan:443',
            'service.internal:443',
            'intranet:443',
            'github.com.:443',
            'evil.com:443/path',
        ]
        for target in blocked:
            with self.assertRaises(ValueError, msg=f'Should reject {target}'):
                runner.validate_authority(target)

    def test_direct_and_proxy_connections_use_only_the_checked_address(self):
        def answer(ip):
            return (runner.socket.AF_INET, runner.socket.SOCK_STREAM, 6, '', (ip, 443))

        with patch.object(runner.socket, 'getaddrinfo') as lookup, \
                patch.object(runner.sp, 'check_output', return_value='inet 8.8.8.8 '), \
                patch.object(runner.http.client, 'HTTPConnection') as proxy, \
                patch.object(runner.socket, 'socket') as direct:
            for port in (None, 8080):
                for ip in ('127.0.0.1', '10.0.0.1', '8.8.8.8'):
                    lookup.return_value = [answer('1.1.1.1'), answer(ip)]
                    with self.assertRaises(ValueError):
                        runner.open_upstream('example.org:443', port)
            proxy.assert_not_called()
            direct.assert_not_called()

            lookup.return_value = [answer('1.1.1.1')]
            runner.open_upstream('example.org:443', None)
            direct.return_value.connect.assert_called_once_with(('1.1.1.1', 443))
            runner.open_upstream('example.org:443', 8080)
            proxy.return_value.set_tunnel.assert_called_once_with('1.1.1.1', 443)

    def test_validate_group_enforces_non_default_and_pinned_workflow(self):
        valid = {
            'id': 3,
            'name': 'nimi-app-build',
            'default': False,
            'visibility': 'selected',
            'restricted_to_workflows': True,
            'selected_workflows': [
                'nimiplatform/nimi/.github/workflows/nimi-app-macos-build.yml@' + 'a' * 40,
            ],
        }
        self.assertEqual(runner.validate_group(valid), valid)
        valid_all = {**valid, 'visibility': 'all'}
        self.assertEqual(runner.validate_group(valid_all), valid_all)

        for field, bad_value in [
            ('default', True),
            ('visibility', 'private'),
            ('restricted_to_workflows', False),
            ('selected_workflows', []),
            ('selected_workflows', ['nimiplatform/nimi/.github/workflows/nimi-app-macos-build.yml@main']),
        ]:
            mutated = dict(valid)
            mutated[field] = bad_value
            with self.assertRaises(RuntimeError, msg=f'Should reject {field}={bad_value}'):
                runner.validate_group(mutated)

    def test_workflow_authorize_accepts_dispatch_and_tag_rejects_pr(self):
        # Extract the inline node script from authorize job without requiring PyYAML.
        lines = WORKFLOW_PATH.read_text().splitlines()
        start = next(i for i, l in enumerate(lines) if l.strip() == 'run: |') + 1
        end = next(i for i in range(start, len(lines)) if lines[i].startswith('  macos:'))
        script = '\n'.join(l[10:] for l in lines[start:end] if l.strip())
        sha = 'a' * 40
        base = {
            'GITHUB_REPOSITORY_OWNER_ID': '263632129',
            'GITHUB_REPOSITORY_ID': '1479157537',
            'GITHUB_REPOSITORY': 'nimiplatform/note-gen',
            'GITHUB_SHA': sha,
            'CALLER_SHA': sha,
            'DEFAULT_BRANCH': 'nimi',
            'PUSH_CREATED': 'false',
            'PUSH_DELETED': 'false',
            'PUSH_FORCED': 'false',
            'REQUEST': '',
        }
        if os.name == 'nt':
            # Node needs the system directory even with an isolated CI environment.
            base['SystemRoot'] = os.environ['SystemRoot']
        cases = [
            (True, {'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REF_TYPE': 'branch',
                    'GITHUB_REF': 'refs/heads/nimi', 'CALLER': 'nimiplatform/note-gen/.github/workflows/nimi-app-release.yml@refs/heads/nimi',
                    'REQUEST': 'dedicated'}),
            (True, {'GITHUB_EVENT_NAME': 'push', 'GITHUB_REF_TYPE': 'tag',
                    'GITHUB_REF': 'refs/tags/v0.40.4', 'CALLER': 'nimiplatform/note-gen/.github/workflows/nimi-app-release.yml@refs/tags/v0.40.4',
                    'PUSH_CREATED': 'true'}),
            (False, {'GITHUB_EVENT_NAME': 'pull_request', 'GITHUB_REF_TYPE': 'branch',
                     'GITHUB_REF': 'refs/pull/1/merge', 'CALLER': 'nimiplatform/note-gen/.github/workflows/nimi-app-release.yml@refs/pull/1/merge'}),
            (False, {'GITHUB_EVENT_NAME': 'push', 'GITHUB_REF_TYPE': 'tag',
                     'GITHUB_REF': 'refs/tags/v0.40.4', 'CALLER': 'nimiplatform/note-gen/.github/workflows/nimi-app-release.yml@refs/tags/v0.40.4',
                     'PUSH_CREATED': 'true', 'PUSH_FORCED': 'true'}),
            (False, {'GITHUB_EVENT_NAME': 'workflow_dispatch', 'GITHUB_REF_TYPE': 'branch',
                     'GITHUB_REF': 'refs/heads/nimi', 'CALLER': 'nimiplatform/note-gen/.github/workflows/other.yml@refs/heads/nimi'}),
        ]
        node = shutil.which('node')
        self.assertIsNotNone(node)
        for expect_ok, extra in cases:
            res = subprocess.run([node, '-e', script], env={**base, **extra}, capture_output=True)
            self.assertEqual(res.returncode == 0, expect_ok, msg=f'Case failed: {extra}')


if __name__ == '__main__':
    unittest.main()
