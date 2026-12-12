"""Exercise real HTTP GET/HEAD against a temporary root containing fake secrets."""
from functools import partial
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from test_serve import running
from serve import DashboardHandler, PUBLIC_ASSETS, ROOT, public_asset


class StaticBoundaryTests(unittest.TestCase):
    def request(self, origin, path, method='GET'):
        connection = http.client.HTTPConnection(origin.split('://')[1])
        try:
            connection.request(method, path)
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def test_approved_resources_and_sensitive_aliases_have_same_get_head_boundary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in PUBLIC_ASSETS:
                (root / name).write_text('approved:' + name, encoding='utf-8')
            for name in ('.env', '.git/config', 'serve.py', 'tests/private.txt', 'backup.env'):
                target = root / name
                target.parent.mkdir(exist_ok=True)
                target.write_text('FAKE-PRIVATE-CONTENT', encoding='utf-8')
            handler = partial(DashboardHandler, prometheus_url='http://127.0.0.1:1', static_root=root)
            with running(handler) as origin:
                for name in [''] + sorted(PUBLIC_ASSETS):
                    for method in ('GET', 'HEAD'):
                        with self.subTest(name=name, method=method):
                            status, headers, body = self.request(origin, '/' + name + '?v=1', method)
                            self.assertEqual(status, 200)
                            self.assertEqual(body, b'' if method == 'HEAD' else ('approved:' + (name or 'index.html')).encode())
                            self.assertGreater(int(headers['Content-Length']), 0)
                            if name.endswith('.mjs'):
                                self.assertIn('javascript', headers['Content-Type'])
                paths = ['/.env', '/.git/config', '/serve.py', '/tests/', '/tests/private.txt', '/backup.env',
                         '/public-assets.json', '/unknown', '/healthz/extra', '/%2eenv', '/%2Egit/config',
                         '/%73erve.py', '/%61pp.js', '/%2561pp.js', '/%252e%252e/app.js',
                         '/../app.js', '/foo/../app.js', '/foo/%2e%2e/app.js', '/foo%2f..%2fapp.js',
                         '/foo\\..\\app.js', '//app.js', '/app.js/', '/APP.JS', '/app.js:secret', '/app.js%00']
                for path in paths:
                    for method in ('GET', 'HEAD'):
                        with self.subTest(path=path, method=method):
                            status, _, body = self.request(origin, path, method)
                            self.assertIn(status, (403, 404))
                            self.assertNotIn(b'FAKE-PRIVATE-CONTENT', body)
                status, _, body = self.request(origin, '/healthz')
                self.assertEqual(status, 503)
                self.assertEqual(json.loads(body)['reason'], 'not_sampled')

    def test_allowed_filename_cannot_be_a_symlink_or_reparse_alias(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as outside:
            root = Path(directory)
            secret = Path(outside) / 'fake-private.txt'
            secret.write_text('FAKE-PRIVATE-CONTENT', encoding='utf-8')
            try:
                (root / 'app.js').symlink_to(secret)
            except OSError as error:
                self.skipTest('Creating file symlinks is unavailable: ' + str(error))
            self.assertIsNone(public_asset('/app.js', root))
            with running(partial(DashboardHandler, prometheus_url='http://127.0.0.1:1', static_root=root)) as origin:
                for method in ('GET', 'HEAD'):
                    self.assertEqual(self.request(origin, '/app.js', method)[0], 404)

    def test_windows_junction_root_component_is_detected(self):
        if os.name != 'nt':
            self.skipTest('Windows reparse attribute contract')
        from unittest.mock import patch
        import stat
        # Exercise a real junction with a hypothetical nested published asset;
        # current assets are flat, but adding a public asset directory is allowed.
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as outside:
            root = Path(directory)
            (Path(outside) / 'app.js').write_text('FAKE-PRIVATE-CONTENT')
            junction = root / 'published'
            process = subprocess.run(['powershell.exe', '-NoProfile', '-Command',
                                      'New-Item -ItemType Junction -Path $env:CENTER_TEST_JUNCTION -Target $env:CENTER_TEST_TARGET | Out-Null'],
                                     env={**os.environ, 'CENTER_TEST_JUNCTION': str(junction), 'CENTER_TEST_TARGET': outside},
                                     capture_output=True, text=True)
            if process.returncode != 0:
                self.fail('Creating local directory junction failed: ' + process.stderr)
            try:
                with patch('serve.PUBLIC_ASSETS', PUBLIC_ASSETS | {'published/app.js'}):
                    self.assertIsNone(public_asset('/published/app.js', root))
                    with running(partial(DashboardHandler, prometheus_url='http://127.0.0.1:1', static_root=root)) as origin:
                        for method in ('GET', 'HEAD'):
                            self.assertEqual(self.request(origin, '/published/app.js', method)[0], 404)
            finally:
                junction.rmdir()  # Remove the link itself, never its outside target.
        # Also cover the attribute check on a file, independently of POSIX mode.
        with tempfile.TemporaryDirectory() as directory:
            # public_asset resolves its root, expanding Windows 8.3 aliases.
            target = Path(directory).resolve() / 'app.js'
            target.write_text('normal')
            class Reparse:
                st_mode = stat.S_IFREG
                st_file_attributes = 0x400
            original = Path.lstat
            injected = []
            def lstat(path, *args, **kwargs):
                if path == target:
                    injected.append(path)
                    return Reparse()
                return original(path, *args, **kwargs)
            with patch.object(Path, 'lstat', lstat):
                self.assertIsNone(public_asset('/app.js', directory))
            self.assertTrue(injected, 'reparse fixture must intercept the canonical asset path')

    def test_import_graph_manifest_container_and_nginx_have_identical_sets(self):
        html = (ROOT / 'index.html').read_text(encoding='utf-8')
        graph = {'index.html'}
        pending = re.findall(r'(?:src|href)="/([^"?#]+)"', html)
        while pending:
            name = pending.pop()
            if name in graph:
                continue
            self.assertIn(name, PUBLIC_ASSETS, 'Unpublished dependency: ' + name)
            graph.add(name)
            source = (ROOT / name).read_text(encoding='utf-8')
            if name.endswith(('.mjs', '.js')):
                pending.extend(re.findall(r'(?:from\s*|import\s*\(?\s*)[\'"]\./([^\'"?#]+)[\'"]', source))
        self.assertEqual(graph, PUBLIC_ASSETS)
        docker = (ROOT / 'Dockerfile').read_text(encoding='utf-8')
        copied = set(re.findall(r'^COPY (\S+) /usr/share/nginx/html/', docker, re.M))
        self.assertEqual(copied, PUBLIC_ASSETS)
        nginx = (ROOT / 'nginx.conf').read_text(encoding='utf-8')
        location = re.search(r'location ~ \^/\(([^)]+)\)\$ \{', nginx).group(1)
        self.assertEqual({name.replace('[.]', '.') for name in location.split('|')}, PUBLIC_ASSETS)
        self.assertIn('disable_symlinks on;', nginx)
        self.assertIn('autoindex off;', nginx)
        self.assertIn('text/javascript js mjs;', nginx)
        self.assertIn('if ($request_uri !~', nginx)
        self.assertNotIn('try_files $uri $uri/', nginx)
        self.assertRegex(nginx, r'location / \{\s*return 404;')
