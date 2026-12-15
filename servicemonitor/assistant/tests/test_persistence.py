import unittest
from persistence import review, mount_info


class Persistence(unittest.TestCase):
    def test_sources(self):
        self.assertEqual(mount_info('${FLOW_DATA:-/data/test}:/app/data:rw'), '/app/data')
        for value in ('/data', 'cfg:/conf:ro', '/run/docker.sock:/run/docker.sock',
                      {'type':'tmpfs','target':'/tmp'}, {'type':'volume','target':'/var'}):
            self.assertIsNone(mount_info(value))
    def test_check(self):
        result = review([dict(path='deploy/compose.prod.yml', contents='''
services:
  database:
    image: postgres:18
    environment: {PASSWORD: never-echo}
    volumes: [logs:/logs]
  web:
    volumes: [config:/config:ro]
''')])
        self.assertNotIn('never-echo', str(result))
        self.assertEqual([s['review'] for s in result['services']], ['check_database_directory','no_writable_mount'])
        self.assertTrue(review([dict(path='compose.yaml',contents='[')])['incomplete'])
