import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanPorts, portUrl, livePortLinks } from '../src/resources/stack/port-mapping.ts';

test('finds env names and resolves configured host binding', () => {
  const scan = scanPorts('services:\n  web:\n    ports:\n      - "${DEMO_PORT:-18080}:80"', 'DEMO_PORT=127.0.0.1:18082');
  assert.equal(scan.warnings.length, 0);
  assert.deepEqual(scan.ports[0], { service: 'web', target: 80, protocol: 'tcp', published: 18082, hostIp: '127.0.0.1', variables: ['DEMO_PORT'], source: '${DEMO_PORT:-18080}:80' });
});
test('supports default env, long syntax, UDP and unpublished ports', () => {
  const scan = scanPorts('services:\n  web:\n    ports:\n      - "${PORT:-8080}:80"\n      - target: 53\n        published: "1053"\n        protocol: udp\n      - "443"');
  assert.equal(scan.warnings.length, 0);
  assert.deepEqual(scan.ports.map(p=>[p.target,p.published,p.protocol]), [[80,8080,'tcp'],[53,1053,'udp'],[443,undefined,'tcp']]);
});
test('warns for unresolved variables, ranges and ambiguous targets', () => {
  for (const ports of ['["${MISSING}:80"]', '["8000-8005:80-85"]', '["8080:80", "8081:80"]']) {
    const scan = scanPorts(`services:\n  web:\n    ports: ${ports}`);
    assert.equal(scan.ports.length, 0); assert.ok(scan.warnings.length);
  }
});
test('refuses includes and host networking; validates browser hosts', () => {
  assert.ok(scanPorts('include: other.yaml\nservices: {}').warnings.length);
  assert.ok(scanPorts('services:\n  web:\n    network_mode: host\n    ports: ["8080:80"]').warnings.length);
  assert.equal(portUrl('10.255.1.2',18080,80),'http://10.255.1.2:18080/');
  assert.equal(portUrl('::1',8443,443),'https://[::1]:8443/');
  assert.equal(portUrl('user@evil.com',80,80),undefined);
  assert.equal(portUrl('host:9120',80,80),undefined);
});

test('list previews use running TCP bindings and deduplicate IPv4/IPv6', () => {
  const ports = [
    { PublicPort: 18081, PrivatePort: 80, Type: 'tcp', IP: '0.0.0.0' },
    { PublicPort: 18081, PrivatePort: 80, Type: 'tcp', IP: '::' },
    { PublicPort: 1053, PrivatePort: 53, Type: 'udp' },
    { PrivatePort: 8080, Type: 'tcp' },
  ];
  assert.deepEqual(livePortLinks([
    { service: 'web', container: { state: 'running', ports } },
    { service: 'stopped', container: { state: 'exited', ports } },
    { service: 'paused', container: { state: 'paused', ports } },
    { service: 'missing' },
  ], '10.255.1.2'), [{ service: 'web', port: 18081, url: 'http://10.255.1.2:18081/', localOnly: false }]);
});

test('list previews preserve custom hosts, HTTPS target and loopback hint', () => {
  const services = [{ service: 'web', container: { state: 'running', ports: [
    { PublicPort: 18443, PrivatePort: 443, Type: 'tcp', IP: '::1' },
  ] } }];
  assert.deepEqual(livePortLinks(services, '::1'), [
    { service: 'web', port: 18443, url: 'https://[::1]:18443/', localOnly: true },
  ]);
  assert.deepEqual(livePortLinks(services, 'bad/host'), []);
});
