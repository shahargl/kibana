# Workflows: Run as Owner and Initiator

**Epic:** [Configurable workflow execution identity · #15718](https://github.com/elastic/security-team/issues/15718) · **Flag:** `workflowsManagement.runAsModes.enabled` (off by default)

[Reviewer guide: tickets, PRs and code paths](review/README.md) · [Rules](#the-rules) · [Save and execution flows](#how-it-works) · [Structural changes](#structural-changes) · [Decisions before rollout](#decisions-before-rollout)

## The problem

Historically, editing a scheduled workflow could change whose permissions it ran with. Saving the schedule replaced its credential with the last editor's. A manual run of the same YAML used the caller's permissions.

There are two parts to the fix:

- [Service accounts](https://github.com/elastic/security-team/issues/19544) let a workflow run independently of a person. Provisioning and binding the account are separate work.
- [Owner](https://github.com/elastic/security-team/issues/20786) makes the creator's identity stable across edits and triggers. [Initiator](https://github.com/elastic/security-team/issues/20785) makes running as the authenticated caller an explicit choice.

This design adds the two user modes and defines [how authors choose among all three](https://github.com/elastic/security-team/issues/20784).

## What we're building

```yaml
settings:
  run_as: owner          # the creator
  # run_as: initiator    # the authenticated caller
  # run_as: kibana/my-sa # an existing service account
```

Omitting `run_as` preserves the trigger's existing behavior. It does **not** select Initiator. The server never adds a mode on create, bulk create, import or copy.

### Access and Run as: two settings, one save

| | [Access (ACL)](https://github.com/elastic/security-team/issues/18215) | [Run as](https://github.com/elastic/security-team/issues/19581) |
| --- | --- | --- |
| Controls | Who can view, edit, run or manage this workflow | The workflow's execution identity |
| Stored in | `access_control` and `owner_id` on the workflow document | `settings.run_as` in YAML |
| Export, import and copy | Grants stay in the source space | The choice travels, not the credential. `owner` refers to the creator of the new workflow. |
| Changed by | A user with `manage` | An editor authorized for the destination mode |

The two settings need one save because choosing Owner delegates the creator's permissions to people who can run the workflow. Saving the YAML first and restricting access later would leave a previously public workflow runnable as its creator between writes.

| Entry point | Before | Proposed panel |
| --- | --- | --- |
| Header | ![Access control only](images/before_access.png) | ![Owner selected above the access list](images/after_owner.png) |
| YAML editor | ![Service account picker](images/before_yaml.png) | ![All three modes and access in the YAML picker](images/after_yaml.png) |

These are layout prototypes. The Owner prototype predates the **Public** override below. Both entry points edit the same draft: **Apply** stages the YAML and access changes, **Cancel** discards the panel edits, and **Save** persists both.

## The rules

The [save check](../../server/services/workflow_run_as.ts) compares the old and proposed `run_as` **after** checking edit access. The [picker](../../../../../../../src/platform/packages/shared/kbn-workflows/common/run_as_permissions.ts) reports the available destinations for the current user.

1. **Only the creator can select Owner or Initiator, switch between them, or clear either back to legacy behavior.**
   - Bob creates an Initiator workflow. Alice cannot switch it to Owner, even if she manages its ACL.
   - **Upgraded pre-Run-as workflows:** a legacy workflow that predates `run_as_owner` (and is not already in a user mode) lets its existing ACL `owner_id` opt into Owner or Initiator, stamping `run_as_owner` atomically on that save. Pre-ACL workflows with neither `run_as_owner` nor `owner_id` return `owner_has_no_profile`.
2. **An editor can change steps without taking ownership.** Selecting Owner is the creator's consent to use their permissions.
   - On a private Owner workflow, Alice must grant Bob Editor access to let him change what runs as Alice. Executor lets him start it, not change it. Neither grant lets him publish it.
   - Editing includes connector references. The design delegates the configured identity's permissions; it does not implement the [proposed per-connector check on save](https://github.com/elastic/security-team/issues/21299). Sharing must explain that delegation.
3. **Entering Owner defaults to private, including on an existing public workflow.** Neither the previous public setting nor a previous list of editors counts as consent.
   - To share with specific people, keep **Private** and assign roles before the first save. [User search](../../server/api/routes/workflows/access_control.ts) requires create permission for a draft and manage access for a saved workflow. The create request includes the selected users and roles alongside `yaml`.
   - To create it public, choose **Public** in that save or send `"access_control": { "access_mode": "public", "entries": [] }` alongside `yaml`. The same override works on a bulk-create item or update.
   - Subsequent saves that stay in Owner preserve sharing. Administrators retain the existing ACL behavior: they can read and manage private workflows but need a grant to edit or run them. Changing admin visibility is an ACL follow-up.
4. **An editor with bind permission can switch to a service account.** Only the creator can select a user mode again.
   - Bob binds an account to Alice's workflow. Bob cannot select Owner for Alice. Today Alice also needs `manage_security` to remove the binding. If she lacks it, the save fails and the workflow stays bound.
   - **Technical debt:** once Security supports scoped unbinding, remove that extra requirement for the creator. Verify the old binding is gone before running under the new identity. [Editing without changing a binding](https://github.com/elastic/security-team/issues/20787) is separate work.
5. **Initiator requires an authenticated caller.** Reject schedules, events and alert actions on save, including when adding a trigger to an existing Initiator workflow. A missing or unusable identity never falls back to another one.

## How it works

### Saving Owner

An **activation** is one uninterrupted period in Owner mode. Ordinary edits keep the activation. Leaving Owner ends it. Returning creates a new UUID and key, even if the YAML is identical.

```mermaid
sequenceDiagram
  participant UI as Editor
  participant WF as Workflows
  participant DB as Workflow index
  participant TM as Task Manager
  UI->>WF: Save YAML + optional access_control
  WF->>WF: Verify creator, destination, triggers and sharing
  WF->>DB: Write YAML, activation ID and ACL together
  alt Stale draft
    DB-->>WF: Conflict
    WF-->>UI: 409, keep the draft
  else Entered Owner
    WF->>TM: Create execution-credential ESO from creator request
    alt Credential created
      WF-->>UI: Saved
    else Provisioning failed
      WF-->>UI: Saved, repair required
    end
  end
```

The [workflow write](../occ_writes.md) and [credential provisioning](../../server/services/owner_credential_provider.ts) are **not one transaction**. A conflict changes neither setting and creates no key. A failed provisioning attempt leaves a saved workflow that cannot run until its creator repairs it.

| API signal | Recovery |
| --- | --- |
| `run_as_needs_repair` | Only the creator can [replace the current activation's key](../../server/api/routes/internal/repair_run_as.ts): `POST /internal/workflows/{id}/_repair_run_as` → `204`. No YAML edit. |
| `run_as_error: missing_metadata` | Recover the creator or activation record. A new key cannot establish who consented. |
| `run_as_error: access_denied` | Restore the owner's Workflows access in this space. |
| `run_as_error: unavailable` | Retry the check. An unavailable check does not mean the key is invalid. |

### Starting a run

```mermaid
flowchart TD
  A["Authenticated start"] --> B{"Can the caller run this workflow?"}
  B -->|No| D["Reject before creating a run"]
  B -->|Yes| C{"Saved run_as"}
  C -->|Owner| O{"Valid activation, creator access and key?"}
  C -->|Initiator| I["Use authenticated caller"]
  C -->|Service account| S["Use bound account"]
  C -->|Omitted| L["Keep existing trigger behavior"]
  O -->|No| D
  O -->|Yes| R["Record starter and effective identity separately"]
  I --> R
  S --> R
  L --> R
```

[`resolveRunRequest`](../../../workflows_execution_engine/server/lib/resolve_run_request.ts) keeps `starterRequest` for [admission](https://github.com/elastic/security-team/issues/16989), attribution and dispatch. Only `runRequest` supplies the workflow's execution identity. Replacing the request globally would credit the owner with starting the run and recheck the wrong person in the queue.

| Path | What changes |
| --- | --- |
| Manual, API and bulk | Resolve each item independently. [Owner](../../../workflows_execution_engine/server/lib/resolve_owner_request.ts) checks the saved definition, current activation, live Workflows execute privilege and key. [Initiator](../../../workflows_execution_engine/server/lib/resolve_initiator_request.ts) uses the authenticated caller. |
| Editor test | Owner accepts the complete saved definition, even if disabled. Unsaved steps, single-step tests and debugging cannot use the owner's credential. |
| [Queue](../../../workflows_execution_engine/server/execution_functions/run_workflow.ts) | Recheck the admitted profile against the current ACL. If a public workflow became private, the owner's access cannot stand in for the starter's. |
| [Schedule](../../../workflows_execution_engine/server/lib/resolve_scheduled_run.ts) | No human starter. Skip a stale tick without creating a run. A current tick that fails the owner check records a failed execution. |
| [Events and alerts](https://github.com/elastic/security-team/issues/20061) | Owner uses the saved identity. Run as does not grant [permission to receive events or see results](https://github.com/elastic/security-team/issues/20918). |
| [Child workflow](https://github.com/elastic/security-team/issues/20917) | The parent's effective identity must be allowed to start the child. It is the caller for an Initiator child. An Owner child uses its own creator. Child version selection is separate. |
| [Approval, retry and resume](https://github.com/elastic/security-team/issues/20704) | Continue the original task. [Record the responder](https://github.com/elastic/security-team/issues/20562) separately. If the owner loses access, an approval stays pending; a timed wake stops before the next step. |

## Structural changes

### Workflow document and API

| Field | What it stores | Why |
| --- | --- | --- |
| [`run_as_owner`](../../server/services/workflow_identities.ts) | Immutable `{ profile_uid?, username, realm }`, resolved by the server at creation (or stamped when an upgraded legacy workflow's ACL `owner_id` opts into a user mode). Ambiguous lookup returns 503. Redacted from `toDto` when `!permissions.manage` and omitted from `mget`. | Without it, the server would have to trust a reusable `createdBy` username or the reassignable ACL `owner_id`. Redaction keeps `profile_uid` and `realm` private to managers, matching `owner_id`. |
| `workflowUid` (existing) | The workflow instance, independent of the public ID. | Without it, a deleted and recreated workflow could inherit the old instance's owner credential. |
| `run_as_activation_id` | UUID written on entry to Owner and cleared on exit. | Without it, a delayed repair or cleanup could modify the credential from a later Owner period. |
| `run_as_permissions` | Per-caller `{ allowed, reason? }` for each destination. | Without it, both UI entry points would have to duplicate server authorization. |
| `if_last_updated_at` alongside `version` | The revision the editor loaded, including access-only changes. | Without it, a stale draft could overwrite a sharing change that did not bump the YAML version. |

`WorkflowIdentities.getProfileId` stays on `userProfile.getCurrentProfileId` regardless of `workflowsManagement.runAsModes.enabled`, so flipping the flag does not alter existing ACL read behavior. Only creator resolution (`getCreationFields` / `resolveCreatorIdentity`) uses the strict fail-closed principal lookup.

### Execution record

| [Stored field](../../../workflows_execution_engine/server/lib/build_workflow_execution_document.ts) | What it records | Why |
| --- | --- | --- |
| `triggeredBy`, `executedBy`, `executedByUser` | Trigger and starter. Scheduled Owner runs store `scheduled` and omit both user fields. | Without it, a timer could be attributed to the last editor. |
| `effectiveIdentity` | User `{ type: 'user', mode, username, realm, profileUid?, activationId? }` or `{ type: 'service_account', id }`. Absent for legacy runs. | Without it, history would have to infer past permissions from today's workflow. |
| `effectiveIdentity.mode` | `owner` or `initiator`. | Without it, the creator starting their own workflow looks identical in both modes. |
| `effectiveIdentity.profileUid` | Effective user's profile, when available. | Without it, filtering by username can conflate different users. |
| `effectiveIdentity.activationId` | Owner activation at admission. | Without it, a queued or paused execution could resume under a later grant. |
| `admittedProfileUid` | Top-level, internal profile for private starts and all explicit user-mode (`owner` / `initiator`) starts, including public and scheduled Owner runs. Unmapped and omitted from API responses. | Without it, the worker may only have the owner's request when it needs to recheck the starter. |

The [execution index and data stream](../../../workflows_execution_engine/server/repositories/data_access_layer/mappings/workflow_executions_mappings.ts) map `mode`, `profileUid` and `activationId` as keywords under `effectiveIdentity`. [`WORKFLOW_EXECUTIONS_DATA_STREAM_DEFINITION.version`](../../../workflows_execution_engine/server/repositories/data_access_layer/implementations/data_stream/data_stream_definitions/workflow_executions.ts) moves from 4 to 5 so existing streams pick up those fields. See [execution history and template variables](../../README.md#execution-identities-in-templates-and-history).

### Where the owner key lives

| Component | Design | Why |
| --- | --- | --- |
| [Owner credential helpers](../../../../../../../src/platform/packages/shared/kbn-workflows/server/lib/owner_credential.ts) | `execution-credential` Encrypted Saved Object with owner type `workflow:owner-identity` (registered via `taskManager.registerCredentialOwner`, which returns an owner-scoped `ExecutionCredentialClientContract`), logical ID `<workflowUid>:<activationId>` (prefixed by Task Manager to `workflow:owner-identity:<workflowUid>:<activationId>`). Parameters bind it to the workflow, activation, space and creator, and shared verification helpers (`checkOwnerProfilesExecuteAccess`, `authenticateOwnerCredentialRequest`, `verifyStoredOwnerCredential`, `withVerifiedOwnerCredential`) keep management status/repair and execution checks aligned inside `withRequest` callbacks. | Without it, Workflows would need its own encrypted credential store and invalidation lifecycle, and management vs. engine checks could drift. |
| [Recurring schedule](../../server/tasks/workflow_task_scheduler.ts) | Keyless in Owner mode. Each tick must match `definitionHash`, `workflowUid` and `activationId`. Pre-existing 9.6 keyed tasks without `definitionHash` continue through the legacy path. | Without the activation check, leaving Owner and restoring identical YAML would make an old tick valid again. |
| [`taskManager.registerCredentialOwner`](../../../task_manager/server/execution_credentials/execution_credential_store.ts) | Returns an owner-scoped client (`create`, `replace`, `removeIfExists`, `withRequest`) on `execution-credential` ESOs. Enforces per-owner namespacing, verifies non-empty `expected.params`, grants/rotates/invalidates ES & UIAM API keys via Task Manager's existing strategy and `invalidate-api-keys` task (cleaning up partial invalidation markers on failure), surfaces typed `ExecutionCredentialDecryptionError` for repair, and passes a scoped request to `withRequest` without emitting task-run telemetry (`recordTelemetry: false`). | Without it, Workflows would have to handle decrypted keys, select between Elasticsearch and UIAM credentials, or piggyback on disabled `task` saved objects. |

Leaving Owner or purging the workflow removes the `execution-credential` saved object and marks its API keys for invalidation. Disabling or soft-deleting it does not end the activation. The dedicated `execution-credential` ESO is also the stepping stone to the [shared credential service](https://github.com/elastic/kibana/issues/298026) without changing activation boundaries.

## Decisions before rollout

| Decision | Current design and remaining gap |
| --- | --- |
| [Default and migration](https://github.com/elastic/security-team/issues/15718) | The epic calls for Owner on new workflows. Only the eligible blank manual UI template proposes Owner today. Confirm the scope and decide how existing definitions migrate. |
| [Creator access and recovery](https://github.com/elastic/security-team/issues/20786) | A live Workflows privilege check does not establish that a stored key reflects later index privilege changes or account removal. Product and Security need to define revocation and recovery when the creator is unavailable. No automatic rotation today. |
| [Delegated editing](https://github.com/elastic/security-team/issues/20787) | Review public sharing and connector delegation with Product Security. Confirm whether importing or copying Owner YAML counts as consent to create a key for the new creator. |
| [Initiator coverage](https://github.com/elastic/security-team/issues/20785) | The story allows manual runs alongside a disabled schedule. Kibana has no per-trigger disable switch, so the design rejects any schedule. Confirm the supported callers, including agent calls. |
| [Service account transitions](https://github.com/elastic/security-team/issues/21298) | Confirm the temporary unbind restriction until scoped removal is available. |

### Delivery order

Older nodes interpret any `run_as` value as a service account ID, and older nodes' full workflow rewrites (restore, bulk overwrite, managed sync) drop unknown fields such as `run_as_owner`. Reserve the keywords and ship compatible readers before enabling writers. The flag stays `false` until the foundation PRs clear the mixed-version and rollback window; it gates new choices and key provisioning, not reads. Unsupported paths must reject the mode during mixed-version operation and rollback.

1. **Foundation:** [mode guard · #310939](https://github.com/elastic/kibana/pull/310939) (merged), [execution schema · #312241](https://github.com/elastic/kibana/pull/312241) (merged), [creator metadata · #312250](https://github.com/elastic/kibana/pull/312250) (merged), [starter separation · #312275](https://github.com/elastic/kibana/pull/312275) (merged), and [execution-credential ESO · #312508](https://github.com/elastic/kibana/pull/312508) (open; replaces [#310940](https://github.com/elastic/kibana/pull/310940), indexes `ownerType` as `keyword` for reconciliation).
2. **Execution:** [mode refusal guard (`6a`) · #312680](https://github.com/elastic/kibana/pull/312680) (open) and [save/repair (`6b`)](https://github.com/elastic/security-team/issues/21298), [Owner starts](https://github.com/elastic/security-team/issues/21300), [schedules and resume](https://github.com/elastic/security-team/issues/21301), then [Initiator](https://github.com/elastic/security-team/issues/21302).
3. **Authoring, telemetry and hardening:** [shared panel](https://github.com/elastic/security-team/issues/21303), [history · #312450](https://github.com/elastic/kibana/pull/312450) (open), [Scout suites (`13b`)](https://github.com/elastic/security-team/issues/21305), [background credential reconciliation (PR 14 · #21603)](https://github.com/elastic/security-team/issues/21603) following Security's stale-binding cleanup pattern ([#300605](https://github.com/elastic/kibana/pull/300605)), and [rollout telemetry & rollback verification (PR 15 · #21604)](https://github.com/elastic/security-team/issues/21604) starting with [optional `runAsMode` execution telemetry · #312686](https://github.com/elastic/kibana/pull/312686) (open).

### Rollout stages

1. **Stage 1 — Infrastructure:** Merge PRs 1–12, `13b`, [PR 14 (#21603)](https://github.com/elastic/security-team/issues/21603), and [PR 15 (#21604)](https://github.com/elastic/security-team/issues/21604) behind `workflowsManagement.runAsModes.enabled: false`; verify upgrade, rollback, [cross-trigger behavior](https://github.com/elastic/security-team/issues/19711), and Serverless/UIAM.
2. **Stage 2 — Opt-in:** Enable `workflowsManagement.runAsModes.enabled` for explicit Owner and Initiator selection while observing mode adoption and failures via `workflows_execution` telemetry (`runAsMode`) and structured credential lifecycle logs.
3. **Stage 3 — Default:** Roll out [template default (`13a` · #21305)](https://github.com/elastic/security-team/issues/21305) independently for eligible new workflows, leaving existing workflows unchanged. The [Scout suites](../../test/scout_run_as) exercise the flag locally, including [9.6 scheduled-workflow upgrade compatibility](../../test/scout_run_as/api/tests/legacy_upgrade.spec.ts).
