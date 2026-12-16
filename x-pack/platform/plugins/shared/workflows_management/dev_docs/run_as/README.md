# Run as: workflow execution identity

**Design status:** Owner and Initiator are behind `workflowsManagement.runAsModes.enabled`,
off by default. This document describes the design and its [release decisions](#rollout-and-open-decisions),
not a change to the production default.

Historically, a workflow ran with the permissions of its last editor. There are two parts to
the fix. Service accounts let a workflow run independently of any person. The other part adds
**Owner**, then makes **Initiator** explicit. This design covers the two user modes and a
common way to choose and display all three identities. Service account provisioning and
binding remain separate.

Suppose Alice creates a workflow, Bob starts it and Carol approves a step. Who can start it,
whose permissions does it use, and who approved it?

- **Owner:** Bob needs permission to start the workflow. Its steps run as Alice, before and
  after Carol approves. Editing the steps does not make Bob the owner.
- **Initiator:** Bob needs permission to start it and the steps run as Bob. Carol's approval
  does not lend the workflow her permissions.
- **Service account:** Bob can run a workflow already bound to an account without being able
  to bind that account himself. The steps run as the account.

In all three cases history credits Bob with starting the run. The approval records Carol
separately. A scheduled run has a trigger, not a human starter.

## What the author chooses

```yaml
name: Report execution identity
enabled: true
settings:
  run_as: owner
triggers:
  - type: manual
steps:
  - name: report
    type: console
    with:
      message: >-
        Started by {{ execution.executedBy }}.
        Ran as {{ execution.effectiveIdentity.username }}
        ({{ execution.effectiveIdentity.mode }}).
```

`settings.run_as` accepts `owner`, `initiator` or a service account ID. **Omitting it is
not shorthand for Initiator.** Omission keeps legacy behavior. With the flag enabled, only
the blank manual UI template proposes Owner for an eligible creator. The server does not
inject a mode into an API request, import, copy or existing workflow.

### Access and identity are different settings

**Access (ACL)** answers who may view, edit, run or manage this workflow in this space.
`access_control` and `owner_id` live on the workflow document, outside YAML. A user needs
both the appropriate space privilege and the workflow grant. A Viewer cannot run, an
Executor can run, and an Editor can also change the steps. None of those grants alone
confers `manage`.

**Run as** answers whose permissions a step uses. The mode belongs in the YAML, but the
creator, credentials and grants do not. Export carries the definition, including the mode
or service account ID. Creating a new workflow by copying or importing it establishes a
new creator. `owner` in Bob's copy means Bob, not Alice. Updating an existing workflow is
not a transfer of ownership.

Previously the header opened Access control and the YAML picker only offered service
accounts. The target is one **Access and Run as** panel from either entry point. Both
edit the same draft. Apply stages the mode in YAML and sharing alongside it, preserving
comments and unsaved steps. Cancel discards only the panel edits. Save persists both.
The access-only route never rewrites the definition.

## Rules for changing a workflow

1. **Check the destination, not just whether the request contains `run_as`.** The server
   compares the saved and proposed values. Only the creator can enter Owner or Initiator,
   switch between them, or return from either to no `run_as`. An edit that keeps the same
   value requires edit access, not another act of consent.
   - Bob creates an Initiator workflow. Alice cannot switch it to Owner, even as an admin.
   - Alice creates an Owner workflow. Bob cannot switch it to Initiator or remove `run_as`.
     To let Bob change steps that run with her permissions, Alice grants him Editor access
     or explicitly shares the workflow publicly.
2. **Choosing Owner is consent.** Only the creator's save can establish the owner
   credential. An editor's save cannot replace it with the editor's credential.
   - Bob can change steps, including connector references. The design does not check on
     every save that Bob could execute each connector directly. This is a delegation
     decision, not a consequence of YAML validation. The panel warns Alice when she shares.
3. **Entering Owner defaults to private; private is not required.** This applies on
   creation and on a change into Owner. Previous public access is not consent to share.
   - Alice can select Public in the same UI save. In the create, bulk-create item or update
     API, send `"access_control": { "access_mode": "public", "entries": [] }` alongside
     `yaml`. That choice applies to this workflow only. Every Workflows editor in the
     space can then change steps that run as Alice. To share with named users in the UI,
     save privately first, then add them.
   - Later edits that stay in Owner preserve sharing. Changing sharing requires `manage`.
     Bob cannot remove Alice or publish a private workflow just because he can edit it.
4. **An editor with bind permission can select a service account.** Only Alice can
   subsequently choose Owner or Initiator for her workflow.
   - Today, removing a service account binding also requires `manage_security`. If Bob
     binds the account and Alice lacks that privilege, neither can switch it back alone.
     A rejected change keeps the binding and execution identity intact.
   - **Follow-up:** when Security supports scoped unbinding, let the creator with edit
     access remove this workflow's binding without `manage_security`. Verify removal and
     the next run's identity. Do not leave a live binding behind.
5. **Initiator requires an authenticated starter.** A schedule, event or alert action
   cannot supply one. Reject incompatible definitions when creating, importing or updating,
   including when adding a trigger to an existing Initiator workflow.
6. **Never substitute another identity.** If Alice loses Workflows access, Bob's valid
   grant is not enough. If her credential is missing, running as Bob is not a fallback.

Administrators retain the existing ACL behavior: they can read and manage a private
workflow, but need an explicit grant to edit or execute it. Granting themselves Editor
does not make them the creator. Whether management should imply visibility of the
definition is a separate ACL product decision.

## Saving and activating Owner

An **activation** is one uninterrupted period in Owner mode. Alice enters Owner, leaves
for a service account, then returns to Owner with identical YAML. The two definitions
have the same hash but represent different grants of consent. Each activation gets a new
UUID and credential. Ordinary edits within an activation keep its UUID.

1. [Resolve the creator](../../server/services/workflow_identities.ts) from the authenticated
   principal and profile. A principal that cannot own a workflow is different from a failed
   lookup. An ambiguous lookup fails with 503 rather than silently creating an ownerless
   public workflow. Never accept a caller-supplied creator.
2. [Prepare the save](../../server/services/workflow_run_as.ts). Check edit, mode, trigger
   and sharing permissions. On entry, generate `run_as_activation_id`, set the ACL owner
   to the creator's profile and apply the private default unless access was supplied.
   Clear the activation on exit.
3. [Write the workflow](../../server/services/workflow_crud_service.ts). YAML, activation
   and access are one document write. Updates use `version` and `if_last_updated_at` to
   catch stale drafts, including access-only changes that leave the YAML version alone.
   A conflict returns 409 and changes neither setting. See [concurrent writes](../occ_writes.md).
4. **After the write**, [reconcile the credential](../../server/services/owner_credential_provider.ts).
   Create it from Alice's request on entry, or invalidate the previous activation's
   credential on exit. The workflow and Task Manager are **not** one transaction. If
   provisioning fails, the definition stays saved but cannot run as Owner until repaired.

Disabling and re-enabling does not create a new activation. Soft deletion prevents new
runs but retains the identity task. Purging the workflow removes it. A later workflow
that reuses the same public ID has a different `workflowUid`.

### Credential storage and repair

The temporary store is a disabled `workflow:owner-identity` Task Manager task. It never
executes work. Its [ID](../../../../../../../src/platform/packages/shared/kbn-workflows/server/lib/owner_identity_task.ts)
is `workflow:<workflowUid>:owner-identity:<activationId>`. Its parameters identify the
workflow instance, activation, space and owner. Task Manager handles credential creation,
encryption, selection and invalidation. Without it, Workflows would need to implement
its own encrypted credential store.

[Task Manager's `getFakeRequestForTask(taskId, expected)`](../../../task_manager/server/lib/get_fake_request_for_task.ts)
checks the expected task type and parameters and returns a scoped request, not a raw key.
Without it, Workflows would need to choose between Elasticsearch and UIAM credentials
and reconstruct the user profile itself.
`TaskStore.getWithDecryptedApiKeys` reads the task and credentials together. Without it,
a concurrent replacement could pair the checked task with a different version's credentials.
Regeneration replaces the whole credential set so an old key cannot survive a partial refresh.

The intended replacement is the [shared credential service](https://github.com/elastic/kibana/issues/298026).
Migration must preserve activation boundaries and move existing credentials before retiring
the tasks. Both the management provider and execution-time request resolution use Task Manager today.

- `run_as_needs_repair` means the creator can replace a missing or invalid credential
  without changing YAML. [Repair](../../server/api/routes/internal/repair_run_as.ts) calls
  `POST /internal/workflows/{id}/_repair_run_as` and returns 204 on success. The server
  verifies the current activation again so a delayed repair cannot revive an old one.
- `run_as_error` distinguishes `missing_metadata`, `access_denied` and `unavailable`.
  Recover the owner metadata, restore access or retry the check, respectively. A new key
  cannot fix those conditions.

## Starting and continuing a run

[The execution engine](../../../workflows_execution_engine/server/lib/resolve_run_request.ts)
keeps `starterRequest` and `runRequest` separate. Simply replacing Bob's request with Alice's
would change who gets credit, whose access the worker checks and how the run is dispatched.

- **Manual, API and bulk starts.** Check the caller's space privilege and current ACL
  first. Resolve each run independently, including queued items in a mixed batch.
  [Owner](../../../workflows_execution_engine/server/lib/resolve_owner_request.ts) checks the
  saved definition, current activation, creator profile, live Workflows execute privilege
  in this space and stored credential. [Initiator](../../../workflows_execution_engine/server/lib/resolve_initiator_request.ts)
  uses the authenticated starter. A scoped API key identifies its user as the starter.
- **Editor tests.** Owner accepts the complete latest saved definition, including a saved
  test of a disabled workflow. Unsaved changes, individual step tests, debugging and input
  overrides that change step behavior cannot run under the owner's credential.
- **Queue.** The [worker](../../../workflows_execution_engine/server/execution_functions/run_workflow.ts)
  checks the admitted profile against current access. If Bob loses his grant while waiting,
  Alice's access cannot admit him. An Owner run also has to match its original activation.
- **Schedules.** The [recurring task](../../server/tasks/workflow_task_scheduler.ts) is
  keyless in Owner mode. Its parameters include `definitionHash`, `workflowUid` and
  `activationId`, not the last editor's credential. [Each tick](../../../workflows_execution_engine/server/lib/resolve_scheduled_run.ts)
  must match all three. A stale tick is skipped; a current tick that cannot establish
  owner access records a failed execution. Events and alert actions also use the saved
  Owner identity, not the editor who enabled them.
- **Child workflows.** The parent's effective user starts the child and must be allowed
  to execute it. If Bob starts Alice's Owner parent, an Initiator child runs as Alice.
  An Owner child created by Carol runs as Carol, provided Alice can start it.
- **Approval and timed waits.** Continue the existing task, retaining its identity.
  [Interactive resume](../../../workflows_execution_engine/server/execution_functions/resume_waiting_workflow_execution.ts)
  rejects approval while Alice lacks access; the same pending approval can be retried
  after restoration. A timed wake-up that fails its check stops before the next step.
  An old execution never adopts a later activation's key. Carol appears in `resumedBy`
  and the approval output's `respondedBy`, not in place of Bob or Alice.

## What is stored and why

### Workflow and API

- `settings.run_as` is the portable definition choice. Without it, copying YAML loses the
  author's choice of identity.
- `run_as_owner: { profile_uid?, username, realm }` is the immutable creator record.
  Without it, the server would have to infer identity from a reusable `createdBy` name
  or the independently managed ACL owner, `owner_id`.
- `run_as_activation_id` identifies the current Owner period. Without it, delayed cleanup,
  repair, schedule ticks and paused runs could affect a later period with identical YAML.
- `access_control` and `owner_id` describe sharing in this space. Without separate access
  state, exporting a definition could carry grants intended only for its source space.
- `run_as_permissions` gives the caller an `allowed` decision and optional `reason` for
  `owner`, `initiator` and `service_account`. Without it, each picker would have to
  reproduce server authorization. The server still enforces the rules on every write.

### Execution record

History is a snapshot, not a lookup of today's workflow settings. In the Alice/Bob/Carol
example, the [stored execution](../../../workflows_execution_engine/server/lib/build_workflow_execution_document.ts)
includes these fields at the start of the run (illustrative IDs):

```json
{
  "triggeredBy": "manual",
  "executedBy": "u_bob",
  "executedByUser": { "username": "bob", "name": "Bob", "profileUid": "u_bob" },
  "admittedProfileUid": "u_bob",
  "effectiveIdentity": {
    "type": "user",
    "mode": "owner",
    "username": "alice",
    "realm": "example",
    "profileUid": "u_alice",
    "activationId": "activation-1"
  }
}
```

- `triggeredBy`, `executedBy` and `executedByUser` describe the trigger and starter.
  Without this distinction, a timer could be attributed to the last editor. A scheduled
  Owner execution records `scheduled` and omits both starter fields.
- `effectiveIdentity` describes whose permissions the steps used. Without it, Bob starting
  Alice's workflow would look like Bob executing the steps. Service accounts retain
  `{ type: 'service_account', id }`; legacy runs have no explicit identity.
- `effectiveIdentity.mode` distinguishes `owner` from `initiator`. Without it, Alice
  starting her own workflow looks identical in both modes.
- `effectiveIdentity.profileUid` identifies the effective user's profile when available.
  Without it, history filters would conflate users who shared a username over time.
- `effectiveIdentity.activationId` pins an Owner execution to its original activation.
  Without it, a queued or paused run could resume with a newly granted credential.
- `admittedProfileUid` is a **top-level, internal** field. For private and delegated Owner
  starts it preserves the profile admitted to run, even when the workflow starts public.
  Without it, a workflow made private while queued could be checked against Alice instead
  of Bob. It is unmapped and stripped from execution API responses.

The [execution mappings](../../../workflows_execution_engine/server/repositories/data_access_layer/mappings/workflow_executions_mappings.ts)
index `mode`, `profileUid` and `activationId` as keywords **under `effectiveIdentity`**.
The data stream mappings version moves from 1 to 2. Without explicit mappings these
values could be stored but not searched. See [templates and history](../../README.md#execution-identities-in-templates-and-history)
for the author-facing fields.

## Rollout and open decisions

Mixed-version clusters and rollback determine the order of delivery. Older nodes can
interpret any `run_as` value as a service account ID. Reserve the user-mode keywords and
ship compatible execution readers first. Then introduce creator metadata, credential
storage and writes. Reject unsupported start paths until each can honor the selected
identity. Enable the new template last. Turning the flag off must not reinterpret saved
workflows or silently run them as the caller.

Before enabling by default:

- **Product and Security:** agree on revocation guarantees. Checking live Workflows access
  does not guarantee that a stored key reflects every later change to index privileges
  or account status. Automatic key rotation is not part of this design.
- **Product and Security:** confirm delegated editing, including connectors and explicit
  public sharing, and whether importing or copying Owner YAML is sufficient consent to
  create a credential for the new creator.
- **Product:** confirm the blank-template default, migration policy for legacy definitions,
  the restriction on Initiator schedules and the temporary service account unbind limitation.
- **Engineering:** verify mixed-version reads, rollback and the supported trigger paths.
  Keep administrator visibility as an ACL follow-up. Do not treat a successful local
  stateful run as Serverless or UIAM coverage.

For local verification, use the [Run as Scout suites](../../test/scout_run_as) with the
`run_as` server configuration. Check the starter in history, the effective identity
reported by a real step and, for approvals, the recorded responder. A successful workflow
status alone does not establish that it ran as the right person.
