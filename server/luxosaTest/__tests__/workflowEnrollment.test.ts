process.env.LUXOSA_TEST_MODE = 'test';
process.env.WF_LT_001_ID = 'wf-lt-001-test';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryLedger } from '../ledger';
import { ensureWfLt001Enrollment, type WorkflowEnrollmentDeps } from '../workflowEnrollment';
import { WorkflowOperationError, type WorkflowOperationResult } from '../ghlClient';
import { createFakeLockClient } from './fakes/fakeLockClient';

const CONTACT_ID = 'xvwmhVsXiGuoHfVbTTtG';

async function completed(ledger: InMemoryLedger, submissionId: string, contactId: string | null = CONTACT_ID) {
  await ledger.claim(submissionId, contactId);
  await ledger.update(submissionId, { status: 'COMPLETED' });
}

function deps(
  ledger: InMemoryLedger,
  overrides: Partial<WorkflowEnrollmentDeps> = {},
): Partial<WorkflowEnrollmentDeps> {
  return {
    ledger,
    lockClient: createFakeLockClient(),
    sleep: async () => undefined,
    removeContactFromWorkflow: async (): Promise<WorkflowOperationResult> => ({ status: 200, succeeded: true, notEnrolled: true }),
    addContactToWorkflow: async (): Promise<WorkflowOperationResult> => ({ status: 200, succeeded: true }),
    ...overrides,
  };
}

test('prima submission COMPLETED: remove idempotente e un solo add', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  let removes = 0;
  let adds = 0;
  const outcome = await ensureWfLt001Enrollment('sub_1', CONTACT_ID, deps(ledger, {
    removeContactFromWorkflow: async () => { removes += 1; return { status: 200, succeeded: true, notEnrolled: true }; },
    addContactToWorkflow: async () => { adds += 1; return { status: 200, succeeded: true }; },
  }));
  assert.equal(outcome.status, 'ENROLLED');
  assert.equal(removes, 1);
  assert.equal(adds, 1);
});

test('retry stessa submissionId già ENROLLED: nessun remove o add', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  let calls = 0;
  const shared = deps(ledger, {
    removeContactFromWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
  });
  await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared);
  assert.equal(calls, 2);
  await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared);
  assert.equal(calls, 2);
});

test('nuova submissionId stesso Contact: precedente istanza rimossa e timeline riavviata una volta', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  await ensureWfLt001Enrollment('sub_1', CONTACT_ID, deps(ledger));
  await completed(ledger, 'sub_2');
  let removes = 0;
  let adds = 0;
  const outcome = await ensureWfLt001Enrollment('sub_2', CONTACT_ID, deps(ledger, {
    removeContactFromWorkflow: async () => { removes += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => { adds += 1; return { status: 200, succeeded: true }; },
  }));
  assert.equal(outcome.status, 'ENROLLED');
  assert.equal(removes, 1);
  assert.equal(adds, 1);
});

test('submission più vecchia completata in ritardo non sostituisce quella più recente', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  await completed(ledger, 'sub_2');
  await ensureWfLt001Enrollment('sub_2', CONTACT_ID, deps(ledger));
  let calls = 0;
  const outcome = await ensureWfLt001Enrollment('sub_1', CONTACT_ID, deps(ledger, {
    removeContactFromWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
  }));
  assert.equal(outcome.status, 'SUPERSEDED');
  assert.equal(calls, 0);
});

test('add fallito definitivamente: retry stessa submission ripete solo add, non T0 né remove', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  let removes = 0;
  let adds = 0;
  const shared = deps(ledger, {
    removeContactFromWorkflow: async () => { removes += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => {
      adds += 1;
      if (adds === 1) throw new WorkflowOperationError('add', 'bad request', { status: 400 });
      return { status: 200, succeeded: true };
    },
  });
  assert.equal((await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared)).status, 'FAILED_ADD');
  assert.equal((await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared)).status, 'ENROLLED');
  assert.equal(removes, 1);
  assert.equal(adds, 2);
});

test('remove fallito: retry stessa submission ripete remove e poi add', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  let removes = 0;
  let adds = 0;
  const shared = deps(ledger, {
    removeContactFromWorkflow: async () => {
      removes += 1;
      if (removes === 1) throw new WorkflowOperationError('remove', 'forbidden', { status: 403 });
      return { status: 200, succeeded: true };
    },
    addContactToWorkflow: async () => { adds += 1; return { status: 200, succeeded: true }; },
  });
  assert.equal((await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared)).status, 'FAILED_REMOVE');
  assert.equal((await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared)).status, 'ENROLLED');
  assert.equal(removes, 2);
  assert.equal(adds, 1);
});

test('timeout ambiguo durante add: retry riconcilia con remove e add', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  let removes = 0;
  let adds = 0;
  const shared = deps(ledger, {
    removeContactFromWorkflow: async () => { removes += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => {
      adds += 1;
      if (adds === 1) throw new WorkflowOperationError('add', 'timeout', { ambiguous: true });
      return { status: 200, succeeded: true };
    },
  });
  assert.equal((await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared)).status, 'UNKNOWN_ADD');
  assert.equal((await ensureWfLt001Enrollment('sub_1', CONTACT_ID, shared)).status, 'ENROLLED');
  assert.equal(removes, 2);
  assert.equal(adds, 2);
});

test('errore 5xx durante add: retry limitato al side effect e successo senza nuovo remove', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  let removes = 0;
  let adds = 0;
  const outcome = await ensureWfLt001Enrollment('sub_1', CONTACT_ID, deps(ledger, {
    removeContactFromWorkflow: async () => { removes += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => {
      adds += 1;
      if (adds < 3) throw new WorkflowOperationError('add', 'temporary GHL failure', { status: 503, retryable: true });
      return { status: 200, succeeded: true };
    },
  }));
  assert.equal(outcome.status, 'ENROLLED');
  assert.equal(removes, 1);
  assert.equal(adds, 3);
});

test('WF_LT_001_ID assente: COMPLETED resta tale, enrollment bloccato senza chiamate GHL', async () => {
  const original = process.env.WF_LT_001_ID;
  delete process.env.WF_LT_001_ID;
  try {
    const ledger = new InMemoryLedger();
    await completed(ledger, 'sub_1');
    let calls = 0;
    const outcome = await ensureWfLt001Enrollment('sub_1', CONTACT_ID, deps(ledger, {
      removeContactFromWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
      addContactToWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
    }));
    assert.equal(outcome.status, 'BLOCKED_CONFIG');
    assert.equal((await ledger.get('sub_1'))?.status, 'COMPLETED');
    assert.equal(calls, 0);
  } finally {
    if (original !== undefined) process.env.WF_LT_001_ID = original;
  }
});

test('contactId assente: enrollment bloccato e nessuna chiamata GHL', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1', null);
  let calls = 0;
  const outcome = await ensureWfLt001Enrollment('sub_1', null, deps(ledger, {
    removeContactFromWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
  }));
  assert.equal(outcome.status, 'BLOCKED_CONFIG');
  assert.equal(calls, 0);
});

test('Redis lock non raggiungibile: nessuna eccezione, COMPLETED resta tale, nessuna chiamata GHL', async () => {
  const ledger = new InMemoryLedger();
  await completed(ledger, 'sub_1');
  let calls = 0;
  const outcome = await ensureWfLt001Enrollment('sub_1', CONTACT_ID, deps(ledger, {
    lockClient: {
      set: async () => { throw new Error('redis unreachable'); },
      eval: async () => 0,
    },
    removeContactFromWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
  }));
  assert.equal(outcome.status, 'FAILED_LOCK');
  assert.equal(calls, 0);
  const entry = await ledger.get('sub_1');
  assert.equal(entry?.status, 'COMPLETED');
  assert.equal(entry?.workflowEnrollmentStatus, 'FAILED_LOCK');
});

test('submission non COMPLETED: nessun enrollment', async () => {
  const ledger = new InMemoryLedger();
  await ledger.claim('sub_1', CONTACT_ID);
  await ledger.update('sub_1', { status: 'EMAIL_SENT' });
  let calls = 0;
  const outcome = await ensureWfLt001Enrollment('sub_1', CONTACT_ID, deps(ledger, {
    removeContactFromWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
    addContactToWorkflow: async () => { calls += 1; return { status: 200, succeeded: true }; },
  }));
  assert.equal(outcome.status, 'NOT_STARTED');
  assert.equal(calls, 0);
});
