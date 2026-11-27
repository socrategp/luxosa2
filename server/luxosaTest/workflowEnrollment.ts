import {
  addContactToWorkflow as realAddContactToWorkflow,
  removeContactFromWorkflow as realRemoveContactFromWorkflow,
  WorkflowOperationError,
  type WorkflowOperation,
  type WorkflowOperationResult,
} from './ghlClient.js';
import {
  acquireLock,
  releaseLock,
  startLockRenewal,
  type LockClient,
} from './distributedLock.js';
import type {
  Ledger,
  LedgerEntry,
  WorkflowEnrollmentState,
  WorkflowEnrollmentStatus,
} from './ledger.js';

const WORKFLOW_LOCK_PREFIX = 'luxosa-test:wf-lt-001-lock:';
const WORKFLOW_LOCK_TTL_MS = 60_000;
const WORKFLOW_LOCK_MAX_WAIT_MS = 10_000;
const MAX_OPERATION_ATTEMPTS = 3;

export interface WorkflowEnrollmentOutcome {
  status: WorkflowEnrollmentStatus;
  workflowId: string | null;
  attempt: number;
  errorMessage?: string;
}

export interface WorkflowEnrollmentDeps {
  ledger: Ledger;
  addContactToWorkflow: typeof realAddContactToWorkflow;
  removeContactFromWorkflow: typeof realRemoveContactFromWorkflow;
  lockClient?: LockClient;
  sleep: (ms: number) => Promise<void>;
}

function resolveDeps(overrides: Partial<WorkflowEnrollmentDeps>): WorkflowEnrollmentDeps {
  if (!overrides.ledger) throw new Error('workflow enrollment requires a ledger');
  return {
    ledger: overrides.ledger,
    addContactToWorkflow: overrides.addContactToWorkflow ?? realAddContactToWorkflow,
    removeContactFromWorkflow: overrides.removeContactFromWorkflow ?? realRemoveContactFromWorkflow,
    lockClient: overrides.lockClient,
    sleep: overrides.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
  };
}

function getWorkflowId(): string | null {
  const value = process.env.WF_LT_001_ID?.trim();
  return value || null;
}

function logEnrollment(input: {
  submissionId: string;
  contactId: string;
  workflowId: string;
  operation: WorkflowOperation | 'lock' | 'config';
  result: string;
  attempt: number;
  status?: number | null;
  requestId?: string | null;
}) {
  console.info('[luxosa-test][workflow-enrollment]', JSON.stringify({ ...input, timestamp: new Date().toISOString() }));
}

function isNewer(candidate: LedgerEntry, current: WorkflowEnrollmentState): boolean {
  if (candidate.createdAt !== current.submissionCreatedAt) {
    return candidate.createdAt > current.submissionCreatedAt;
  }
  return candidate.submissionId > current.submissionId;
}

async function callWithRetry(
  operation: WorkflowOperation,
  call: () => Promise<WorkflowOperationResult>,
  context: { submissionId: string; contactId: string; workflowId: string },
  deps: WorkflowEnrollmentDeps,
): Promise<WorkflowOperationResult> {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      const result = await call();
      logEnrollment({ ...context, operation, result: result.notEnrolled ? 'NOT_ENROLLED' : 'SUCCEEDED', attempt, status: result.status, requestId: result.requestId });
      return result;
    } catch (err) {
      const workflowError = err instanceof WorkflowOperationError ? err : null;
      logEnrollment({
        ...context,
        operation,
        result: workflowError?.ambiguous ? 'UNKNOWN' : 'FAILED',
        attempt,
        status: workflowError?.status,
        requestId: workflowError?.requestId,
      });
      if (!workflowError?.retryable || workflowError.ambiguous || attempt >= MAX_OPERATION_ATTEMPTS) throw err;
      await deps.sleep(attempt === 1 ? 200 : 500);
    }
  }
}

// Never throws: the caller has already marked the submission COMPLETED, and
// an enrollment failure (ledger read, Redis lock, config write) must not
// turn that into UNKNOWN or a 500 — it is recorded on the enrollment fields
// only, and a retry of the same submissionId resumes from there.
export async function ensureWfLt001Enrollment(
  submissionId: string,
  contactId: string | null,
  overrides: Partial<WorkflowEnrollmentDeps>,
): Promise<WorkflowEnrollmentOutcome> {
  try {
    return await runWfLt001Enrollment(submissionId, contactId, resolveDeps(overrides));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logEnrollment({
      submissionId,
      contactId: contactId ?? 'missing',
      workflowId: getWorkflowId() ?? 'missing',
      operation: 'lock',
      result: 'FAILED_LOCK',
      attempt: 0,
    });
    try {
      await overrides.ledger?.update(submissionId, {
        workflowEnrollmentStatus: 'FAILED_LOCK',
        workflowEnrollmentRequestId: null,
        workflowEnrollmentError: message,
      });
    } catch {
      // Ledger unavailable: the outcome below is still returned to the caller.
    }
    return { status: 'FAILED_LOCK', workflowId: getWorkflowId(), attempt: 0, errorMessage: message };
  }
}

async function runWfLt001Enrollment(
  submissionId: string,
  contactId: string | null,
  deps: WorkflowEnrollmentDeps,
): Promise<WorkflowEnrollmentOutcome> {
  const workflowId = getWorkflowId();
  const entry = await deps.ledger.get(submissionId);

  if (!entry || entry.status !== 'COMPLETED') {
    return { status: 'NOT_STARTED', workflowId, attempt: 0, errorMessage: 'submission is not COMPLETED' };
  }

  if (!contactId || !workflowId) {
    const message = !contactId ? 'contactId is required for workflow enrollment' : 'WF_LT_001_ID is not configured';
    await deps.ledger.update(submissionId, {
      workflowEnrollmentStatus: 'BLOCKED_CONFIG',
      workflowEnrollmentRequestId: null,
      workflowEnrollmentError: message,
    });
    logEnrollment({
      submissionId,
      contactId: contactId ?? 'missing',
      workflowId: workflowId ?? 'missing',
      operation: 'config',
      result: 'BLOCKED_CONFIG',
      attempt: entry.workflowEnrollmentAttempt ?? 0,
    });
    return { status: 'BLOCKED_CONFIG', workflowId, attempt: entry.workflowEnrollmentAttempt ?? 0, errorMessage: message };
  }

  const lockKey = `${WORKFLOW_LOCK_PREFIX}${workflowId}:${contactId}`;
  const lock = await acquireLock(lockKey, {
    ttlMs: WORKFLOW_LOCK_TTL_MS,
    maxWaitMs: WORKFLOW_LOCK_MAX_WAIT_MS,
    client: deps.lockClient,
  });
  if (!lock.acquired || !lock.token) {
    const message = 'workflow enrollment lock timeout';
    await deps.ledger.update(submissionId, {
      workflowEnrollmentStatus: 'FAILED_LOCK',
      workflowEnrollmentRequestId: null,
      workflowEnrollmentError: message,
    });
    logEnrollment({ submissionId, contactId, workflowId, operation: 'lock', result: 'FAILED_LOCK', attempt: entry.workflowEnrollmentAttempt ?? 0 });
    return { status: 'FAILED_LOCK', workflowId, attempt: entry.workflowEnrollmentAttempt ?? 0, errorMessage: message };
  }

  const renewal = startLockRenewal(lockKey, lock.token, {
    ttlMs: WORKFLOW_LOCK_TTL_MS,
    client: deps.lockClient,
  });

  try {
    const current = await deps.ledger.getWorkflowEnrollment(contactId, workflowId);
    if (current?.submissionId === submissionId && current.status === 'ENROLLED') {
      return { status: 'ENROLLED', workflowId, attempt: current.attempt };
    }
    if (current && current.submissionId !== submissionId && !isNewer(entry, current)) {
      await deps.ledger.update(submissionId, {
        workflowEnrollmentStatus: 'SUPERSEDED',
        workflowEnrollmentError: null,
      });
      return { status: 'SUPERSEDED', workflowId, attempt: entry.workflowEnrollmentAttempt ?? 0 };
    }

    const attempt = Math.max(entry.workflowEnrollmentAttempt ?? 0, current?.submissionId === submissionId ? current.attempt : 0) + 1;
    const context = { submissionId, contactId, workflowId };

    const persist = async (
      status: WorkflowEnrollmentStatus,
      operation: WorkflowOperation | null,
      httpStatus: number | null,
      requestId: string | null,
      errorMessage: string | null,
    ) => {
      if (!renewal.hasOwnership()) throw new Error('workflow enrollment lock ownership lost');
      const state: WorkflowEnrollmentState = {
        contactId,
        workflowId,
        submissionId,
        submissionCreatedAt: entry.createdAt,
        status,
        attempt,
        lastOperation: operation,
        lastHttpStatus: httpStatus,
        lastRequestId: requestId,
        errorMessage,
        updatedAt: new Date().toISOString(),
      };
      await deps.ledger.setWorkflowEnrollment(state);
      await deps.ledger.update(submissionId, {
        workflowEnrollmentStatus: status,
        workflowEnrollmentAttempt: attempt,
        workflowEnrollmentRequestId: requestId,
        workflowEnrollmentError: errorMessage,
      });
    };

    const resumeAddOnly = current?.submissionId === submissionId && current.status === 'FAILED_ADD';
    if (!resumeAddOnly) {
      await persist('REMOVING', 'remove', null, null, null);
      try {
        const result = await callWithRetry(
          'remove',
          () => deps.removeContactFromWorkflow(contactId, workflowId),
          context,
          deps,
        );
        await persist('ADDING', 'add', result.status, result.requestId ?? null, null);
      } catch (err) {
        const workflowError = err instanceof WorkflowOperationError ? err : null;
        const status: WorkflowEnrollmentStatus = workflowError?.ambiguous ? 'UNKNOWN_REMOVE' : 'FAILED_REMOVE';
        const message = err instanceof Error ? err.message : String(err);
        await persist(status, 'remove', workflowError?.status ?? null, workflowError?.requestId ?? null, message);
        return { status, workflowId, attempt, errorMessage: message };
      }
    } else {
      await persist('ADDING', 'add', current.lastHttpStatus, current.lastRequestId, null);
    }

    try {
      const result = await callWithRetry(
        'add',
        () => deps.addContactToWorkflow(contactId, workflowId),
        context,
        deps,
      );
      await persist('ENROLLED', 'add', result.status, result.requestId ?? null, null);
      return { status: 'ENROLLED', workflowId, attempt };
    } catch (err) {
      const workflowError = err instanceof WorkflowOperationError ? err : null;
      const status: WorkflowEnrollmentStatus = workflowError?.ambiguous ? 'UNKNOWN_ADD' : 'FAILED_ADD';
      const message = err instanceof Error ? err.message : String(err);
      await persist(status, 'add', workflowError?.status ?? null, workflowError?.requestId ?? null, message);
      return { status, workflowId, attempt, errorMessage: message };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      await deps.ledger.update(submissionId, {
        workflowEnrollmentStatus: 'FAILED_LOCK',
        workflowEnrollmentRequestId: null,
        workflowEnrollmentError: message,
      });
    } catch {
      // Keep the already-completed business transaction authoritative even
      // when the technical enrollment ledger is temporarily unavailable.
    }
    return { status: 'FAILED_LOCK', workflowId, attempt: entry.workflowEnrollmentAttempt ?? 0, errorMessage: message };
  } finally {
    renewal.stop();
    try {
      await releaseLock(lockKey, lock.token, { client: deps.lockClient });
    } catch {
      // Owner-safe lock has a TTL; release failure must not replace the
      // enrollment outcome already determined above.
    }
  }
}
