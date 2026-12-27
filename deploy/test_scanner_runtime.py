"""Regression tests for the service running the Chromium worker."""
import json
from pathlib import Path
import runpy
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest

DEPLOY = Path(__file__).resolve().parent
scanner_pids = runpy.run_path(str(DEPLOY / 'check-resources.py'))['scanner_pids']


class ScannerRuntime(unittest.TestCase):
    def test_api_uses_init_with_production_limits(self):
        # Resolve the tracked files only, never the developer's credentials or override.
        with TemporaryDirectory() as root:
            shutil.copy(DEPLOY.parent / 'docker-compose.yml', root)
            shutil.copy(DEPLOY / 'compose.resources.yml', root)
            Path(root, '.env').write_text(
                'POSTGRES_USER=test\nPOSTGRES_PASSWORD=test\nPOSTGRES_DB=test\n'
                'REDIS_PASSWORD=test\nDOCKER_DATABASE_URL=test\n'
                'STUDIO_HTPASSWD_FILE=/tmp/unused\n'
            )
            config = subprocess.check_output(
                ['docker', 'compose', '-p', 'scanner-test', '-f', 'docker-compose.yml',
                 '-f', 'compose.resources.yml', 'config', '--format', 'json'],
                cwd=root, text=True, timeout=20,
            )
        api = json.loads(config)['services']['api']
        self.assertIs(api.get('init'), True)
        self.assertEqual(api['pids_limit'], 256)

    def test_audit_catches_missing_init_and_pressure(self):
        with TemporaryDirectory() as root:
            group = Path(root)
            (group / 'pids.max').write_text('256\n')
            (group / 'pids.events').write_text('max 0\n')
            (group / 'pids.current').write_text('168\n')
            self.assertEqual(scanner_pids({'Init': True}, group)[1], [])
            self.assertTrue(scanner_pids({}, group)[1])
            (group / 'pids.current').write_text('180\n')
            (group / 'pids.events').write_text('max 366\n')
            data, issues = scanner_pids({'Init': True}, group)
            self.assertEqual(data['limitHits'], 366)
            self.assertTrue(issues)


if __name__ == '__main__':
    unittest.main()
