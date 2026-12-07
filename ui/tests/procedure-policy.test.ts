import test from 'node:test';
import assert from 'node:assert/strict';
import { procedureExecutionAllowed, publicExecution } from '../src/lib/product.ts';

test('normal stage selector exposes only the three delegated operations', () => {
  const types = ['None', 'RunAction', 'BatchRunAction', 'SendAlert', 'Sleep', 'RunProcedure', 'DeployStack', 'BackupCoreDatabase', 'RotateAllServerKeys', 'RunBuild'];
  assert.deepEqual(types.filter(type => type !== 'None' && publicExecution(type) && procedureExecutionAllowed(type, false)), ['RunAction', 'BatchRunAction', 'SendAlert']);
  assert.equal(procedureExecutionAllowed('BackupCoreDatabase', true), true);
  assert.equal(procedureExecutionAllowed('DeployStack', true), true);
  assert.equal(publicExecution('RunBuild'), false);
  assert.equal(publicExecution('CloneRepo'), false);
  assert.equal(procedureExecutionAllowed('None', false), true);
});
