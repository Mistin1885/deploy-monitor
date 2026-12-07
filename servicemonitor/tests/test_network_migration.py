"""Migration safety: scope, stable data and refusal before any changed settings."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

DIR=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(DIR))
import network_migration as migration
from network_audit import digest


class MigrationTests(unittest.TestCase):
    def test_mount_and_image_invariant_ignores_container_recreation(self):
        before=[{'name':'demo-web-1','service':'web','image_id':'sha256:a','mounts':[{'source':'data','target':'/data'}],'id':'old'}]
        after=[{**before[0],'id':'new','ports':[{'host_ip':'127.0.0.1'}]}]
        self.assertEqual(migration.invariant(before),migration.invariant(after))
        after[0]['mounts']=[{'source':'empty-data','target':'/data'}]
        self.assertNotEqual(migration.invariant(before),migration.invariant(after))

    def test_filter_never_includes_unrelated_project(self):
        rows=[{'project':'owned','service':'web','name':'owned-web'}, {'project':'other','service':'web','name':'other-web'}]
        self.assertEqual([r['name'] for r in migration.project_containers(rows,'owned')],['owned-web'])

    def test_changed_settings_refuse_before_write(self):
        calls=[]
        def api(path,body=None):
            calls.append(path)
            return {'id':'s','name':'demo','config':{'changed':True}}
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/'network-migration-plan.json').write_text(json.dumps({'scope':'reviewed-deployments-only','deployments':[{'id':'s','name':'demo','project':'demo','config_fingerprint':digest({}),'container_ids':[]}]}))
            with patch.object(migration,'D',root), patch.object(migration,'collect',return_value={'containers':[]}), patch.object(migration,'api_client',return_value=api):
                with self.assertRaisesRegex(RuntimeError,'settings changed'):
                    migration.apply(root/'result.json')
            self.assertEqual(calls,['/read/GetStack'])
            self.assertFalse((root/'network-migration-backup').exists())
