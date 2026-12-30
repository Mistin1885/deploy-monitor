import { test } from 'node:test';
import assert from 'node:assert/strict';
import { navigationPaths } from '../src/components/permissions/navigation-policy.ts';
const resource = (type:string, level='Read', specific:string[]=[]) => ({target:{type},permission:{level,specific}});
test('a shared deployment shows deployments without unrelated resources or admin pages', () => {
 const paths=navigationPaths(false,[resource('Stack','Write',['Logs','Terminal'])],[],{Dashboard:'Read',Terminals:'Read'});
 assert.deepEqual([...paths].sort(),['/','/alerts','/deployments','/terminals','/updates','/settings'].sort());
});
test('no memberships or page grants hides every restricted entry, including initial load', () => {
 assert.deepEqual([...navigationPaths(false,[],[])],['/settings']);
});
test('attach-only host does not reveal Servers or Containers; creation keeps deployment entry', () => {
 const paths=navigationPaths(false,[resource('Server','None',['Attach'])],['Stack']);
 assert.deepEqual([...paths],['/deployments','/settings']);
});
test('alerter rights expose Settings without granting platform administration', () => {
 const paths=navigationPaths(false,[resource('Alerter')],[]);
 assert.ok(paths.has('/settings')); assert.ok(!paths.has('/actions')); assert.ok(!paths.has('/servers'));
});
test('admins retain all navigation and revoked grants disappear', () => {
 assert.equal(navigationPaths(true,[],[]).size,14);
 assert.ok(navigationPaths(false,[resource('Procedure')],[]).has('/schedules'));
 assert.ok(!navigationPaths(false,[],[]).has('/schedules'));
});

test('feature grants intersect resources and revoke independently', () => {
 const pages={Dashboard:'Read',Containers:'Write',Terminals:'Write'};
 assert.deepEqual([...navigationPaths(false,[],[],pages)],['/','/settings']);
 const resources=[resource('Server','Read',['Terminal'])];
 assert.ok(navigationPaths(false,resources,[],pages).has('/containers'));
 assert.ok(navigationPaths(false,resources,[],pages).has('/terminals'));
 const revoked=navigationPaths(false,resources,[],{Dashboard:'None',Containers:'None',Terminals:'None'});
 assert.ok(!revoked.has('/') && !revoked.has('/containers') && !revoked.has('/terminals'));
 assert.ok(revoked.has('/servers'));
});
test('volume navigation follows the explicit grant',()=>{
 assert.ok(navigationPaths(true,[],[]).has('/volumes'))
 assert.ok(navigationPaths(false,[],[],{Volumes:'Read'}).has('/volumes'))
 assert.ok(!navigationPaths(false,[resource('Stack','Write')],[],{Volumes:'None'}).has('/volumes'))
})
test('Images ignores stale page grants even with full server access', () => {
 const granted = {Images:'Read'};
 const host = [resource('Server')];
 assert.ok(navigationPaths(true,[],[]).has('/images'));
 assert.ok(!navigationPaths(false,host,[],granted).has('/images'));
 assert.ok(!navigationPaths(false,[resource('Server','Write')],['Server'],{Images:'Write'}).has('/images'));
 assert.ok(!navigationPaths(false,host,[],{}).has('/images'));
 assert.ok(!navigationPaths(false,[resource('Server','None',['Attach'])],[],granted).has('/images'));
});
test('Backup stays admin only even with stale grants and server write access', () => {
 assert.ok(navigationPaths(true,[],[]).has('/backup'));
 assert.ok(!navigationPaths(false,[resource('Server','Write')],['Stack'],{Backup:'Write'}).has('/backup'));
});
