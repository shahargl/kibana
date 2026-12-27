# Reviewing Workflows Run as: Owner and Initiator

[Epic #15718](https://github.com/elastic/security-team/issues/15718) · [Technical design](../README.md) · [Before and after](../README.md#access-and-run-as-two-settings-one-save) · [Integrated branch](https://github.com/shahargl/kibana/tree/wf-run-as/13-opt-in-owner-template)

**Review snapshot: 23 December 2026.** Four foundation PRs are merged (`#310939`, `#312241`, `#312250`, `#312275`), four PRs are open against `elastic/kibana:main` (`#312508`, `#312680`, `#312450`, `#312686`), and tickets 6b, 8–11, 13a, and 13b sit refreshed on the fork (`shaharfork`) on top of `#312275` + `#312508`. Follow-up hardening is tracked in [#21603](https://github.com/elastic/security-team/issues/21603) (PR 14) and [#21604](https://github.com/elastic/security-team/issues/21604) (PR 15). Use the upstream PRs or isolated diffs below for review and the integrated branch to try the feature. The `security-team` tickets require Elastic GitHub access.

## Start here

Today, a workflow has no single stable execution identity across triggers and edits: editing a scheduled workflow replaces the schedule's credential with the last editor's, while running the same definition manually runs as the caller. The goal is to let the author choose the workflow's execution identity and keep that identity consistent across edits, triggers, retries, and approvals.

**The foundation wave (PRs 1–5) is about compatibility, identity separation, and credential handling.** None of PRs 1–5 enable Owner or Initiator execution (`workflowsManagement.runAsModes.enabled` stays `false`).

| If you're reviewing… | Start with | Question to answer |
| --- | --- | --- |
| Task Manager / ResponseOps | [PR #312508 · files](https://github.com/elastic/kibana/pull/312508/files) | Does `execution-credential` ESO (`taskManager.registerCredentialOwner` returning a scoped client with `create`/`replace`/`removeIfExists`/`withRequest`) keep credentials out of `task` SOs, enforce per-owner namespacing and param matching, rotate/invalidate ES & UIAM keys cleanly, surface typed decryption errors, and skip task-run telemetry? |
| Execution attribution | [PR #312450 · files](https://github.com/elastic/kibana/pull/312450/files) | Do execution history, filters, and Liquid templates accurately display and filter `executedBy` and `effectiveIdentity`? |
| Mode refusal & Owner save | [PR #312680 · files](https://github.com/elastic/kibana/pull/312680/files) · [`wf-run-as/06b-owner-save`](https://github.com/shahargl/kibana/compare/wf-run-as/06a-refuse-unsupported-modes...wf-run-as/06b-owner-save) | Do unsupported paths fail closed, and do atomic save, owner credential provisioning, shared verification, and owner-only repair preserve activation boundaries? |
| Rollout telemetry | [PR #312686 · files](https://github.com/elastic/kibana/pull/312686/files) | Does `workflows_execution` telemetry preserve `runAs` while adding optional `runAsMode` (`owner`, `initiator`, `service_account`)? |
| Product, Security or UX | [Permission rules](../README.md#the-rules) and [two-user walkthrough](#try-it-with-two-users) | Is the delegation clear when the creator grants Editor access or explicitly makes an Owner workflow public? |

For the open PRs, leave implementation feedback on the PR. For a product decision that affects multiple changes, use the [epic](https://github.com/elastic/security-team/issues/15718). **Reviewing the foundation does not imply approving production enablement.**

## What changed since the tickets were filed

Several ticket descriptions still reflect an earlier design. These differences are intentional in the branch:

- **The mode stays in YAML.** `settings.run_as` is `owner`, `initiator`, or a service account ID. Omitting it preserves legacy behavior (and hides the `Run as` header badge in the local worktree). Only the choice travels with the definition; the creator, grants, binding, and credential do not. The [header and YAML picker](https://github.com/elastic/security-team/issues/19581) edit one draft.
- **Private is the default, not a requirement.** Entering Owner sets `owner_id` to the creator's profile and resets sharing to private unless the same save explicitly supplies `access_control`. An existing public setting is not consent. Subsequent edits while staying in Owner preserve sharing.
- **Authorization follows the destination.** After the ordinary edit check, only the creator (`run_as_owner`) can select Owner or Initiator, switch between them, or clear either back to legacy. For upgraded pre-Run-as workflows without `run_as_owner` (and not already in a user mode) that already have a `workflowUid`, the local worktree lets the existing ACL `owner_id` opt into Owner or Initiator and stamps `run_as_owner` atomically on that save; genuine pre-`workflowUid` 9.6 workflows keep running on legacy paths, but cannot opt into Owner or Initiator (`missing_workflow_uid` / HTTP 400) because credentials and activations bind to `workflowUid`. An editor with `manage_security` (bind permission) may select a service account. Leaving a service account binding currently also requires `manage_security` on the server (`withWorkflowBindingChange`), so a creator without it receives a 403 and the binding stays intact. (On the pushed branch, the server enforces this while the UI picker does not yet disable those choices for that case.)
- **Metadata visibility and ACL read isolation.** `run_as_owner` is redacted in `toDto` whenever `!permissions.manage` (matching `owner_id` and `access_control`) and omitted from `mget`. `WorkflowIdentities.getProfileId` always stays on `userProfile.getCurrentProfileId` regardless of `workflowsManagement.runAsModes.enabled`.
- **Editor access delegates the workflow's execution identity.** The proposed extra per-connector check in ticket 7 is not in the stack. The warning when sharing, the implications of public access, and the [editing story](https://github.com/elastic/security-team/issues/20787) need to be reviewed together.
- **The flag stays off.** Ticket 13 changes only a new blank manual UI draft when `workflowsManagement.runAsModes.enabled` is true and the signed-in user has a user profile. API creation, bulk creation, copies, and imports do not acquire a mode when their YAML omits it.

Product requirements: [choose a mode](https://github.com/elastic/security-team/issues/20784) · [Owner](https://github.com/elastic/security-team/issues/20786) · [Initiator](https://github.com/elastic/security-team/issues/20785) · [service accounts](https://github.com/elastic/security-team/issues/19544) · [per-workflow access](https://github.com/elastic/security-team/issues/18215).

## Ticket and PR map

The numbers match the original 13 tickets. There are 12 implementation changes. **Diff** links compare the specific commits for that change, not the entire branch against `main`. Source links later in this guide show the integrated behavior.

### Foundation

PRs 1, 2, 3, and 5 are merged; PRs 4 (`#312508`, replacing `#310940`), 6a (`#312680`), 12 (`#312450`), and 15 telemetry (`#312686`) are open against `main`.

| Ticket | PR or isolated diff | Status | What to verify |
| --- | --- | --- | --- |
| [1 · Mode guard](https://github.com/elastic/security-team/issues/21293) | [PR #310939](https://github.com/elastic/kibana/pull/310939) | Merged | Reserve `owner` and `initiator` before any writer accepts them. Older code treats arbitrary strings as service account IDs. |
| [2 · Execution record](https://github.com/elastic/security-team/issues/21294) | [PR #312241](https://github.com/elastic/kibana/pull/312241) | Merged | Map `effectiveIdentity` user fields in both the plain index and the data stream (`WORKFLOW_EXECUTIONS_DATA_STREAM_DEFINITION.version` 4 → 5), traverse the discriminated union in the visual editor data-reference picker, and strip `admittedProfileUid` on reads before any writer persists it. |
| [3 · Starter vs. run identity](https://github.com/elastic/security-team/issues/21295) | [PR #312275](https://github.com/elastic/kibana/pull/312275) | Merged | Separate `starterRequest` (admission, attribution, dispatch) from `runRequest` (the workflow's execution identity), refuse reserved modes before inherited identity, add worker `hasExecutionAccess` recheck, and route interactive resumes through `resolveResumeRequest`. Defers persisting `admittedProfileUid` until PR 2 clears the rollback window. |
| [4 · Execution credentials](https://github.com/elastic/security-team/issues/21296) | [PR #312508](https://github.com/elastic/kibana/pull/312508) | Open | Dedicated `execution-credential` Encrypted Saved Object (`taskManager.registerCredentialOwner` returning an owner-scoped client with `create`/`replace`/`removeIfExists`/`withRequest`), wired into `invalidate-api-keys` (with partial marker cleanup on failure), surfacing typed `ExecutionCredentialDecryptionError`, reusing Task Manager's API-key strategy without creating disabled `task` saved objects. Supersedes [PR #310940](https://github.com/elastic/kibana/pull/310940). |
| [5 · Creator and permissions](https://github.com/elastic/security-team/issues/21297) | [PR #312250](https://github.com/elastic/kibana/pull/312250) | Merged | Resolve `run_as_owner` on the server at creation (returning 503 if ambiguous), redact `run_as_owner` for non-managers and `mget`, keep `getProfileId` on `userProfile.getCurrentProfileId`, store `run_as_activation_id`, and expose `run_as_permissions`. |

### Saving and executing

The [`wf-run-as/foundation`](https://github.com/shahargl/kibana/tree/wf-run-as/foundation) merge joins `#312275` and `#312508` on top of `main`. It is not a PR. Use it as the base for `6a` so the review does not repeat the foundation.

| Ticket | Isolated diff | What to verify |
| --- | --- | --- |
| [6a · Mode refusal guard](https://github.com/elastic/security-team/issues/21298) | [PR #312680](https://github.com/elastic/kibana/pull/312680) (Open) | Fail closed across all execution, schedule, retry, and recovery paths whenever `owner` or `initiator` is not yet supported rather than falling back to the caller. |
| [6b · Save, credential and repair](https://github.com/elastic/security-team/issues/21298) | [`wf-run-as/06b-owner-save`](https://github.com/shahargl/kibana/compare/wf-run-as/foundation...wf-run-as/06b-owner-save) | Save YAML, sharing, and activation ID together in one OCC write. Provision the `execution-credential` after the write and verify owner profiles/credentials via shared `@kbn/workflows/server` helpers. Provide owner-only repair. |
| [7 · Connector checks](https://github.com/elastic/security-team/issues/21299) | Open on GitHub (superseded in design) | No implementation: delegation goes through Editor access instead of checking each connector against the editor on save. |
| [8 · Owner starts](https://github.com/elastic/security-team/issues/21300) | [`wf-run-as/08-owner-runs`](https://github.com/shahargl/kibana/compare/wf-run-as/06b-owner-save...wf-run-as/08-owner-runs) | Cover manual, API, saved test, child, event, alert, and bulk paths using the shared owner credential verification helpers. Check both immediate and queued runs, and reject unsaved/ephemeral or single-step tests under Owner. |
| [9 · Schedules and resume](https://github.com/elastic/security-team/issues/21301) | [`wf-run-as/09-schedule-and-resume`](https://github.com/shahargl/kibana/compare/wf-run-as/08-owner-runs...wf-run-as/09-schedule-and-resume) | Bind Owner schedules to `definitionHash`, `workflowUid`, and `activationId` (keyless task) while keeping pre-existing legacy scheduled tasks working. Re-verify Owner activation on approval and wake without changing the run identity. |
| [10 · Initiator](https://github.com/elastic/security-team/issues/21302) | [`wf-run-as/10-initiator`](https://github.com/shahargl/kibana/compare/wf-run-as/09-schedule-and-resume...wf-run-as/10-initiator) | Run Initiator workflows as the authenticated caller across manual, API, saved/ephemeral test, single-step test, and child runs, carrying that identity through waits and retries. Reject scheduled, alert, and non-`manual`/non-`form` triggers on save (shared via `isInitiatorSupportedTriggerType`). |

### Editor and history

| Ticket | Isolated diff | What to verify |
| --- | --- | --- |
| [11 · Access and Run as](https://github.com/elastic/security-team/issues/21303) | [`wf-run-as/11-access-and-run-as`](https://github.com/shahargl/kibana/compare/wf-run-as/10-initiator...wf-run-as/11-access-and-run-as) | The header and YAML editor preserve comments and unsaved work (resolving YAML aliases before detecting Owner delegation). Apply stages changes; Save persists them. Owner credential repair is independent of YAML edits. Includes `exposed_config_keys` allowlist for `workflowsManagement.runAsModes.enabled`. |
| [12 · Attribution](https://github.com/elastic/security-team/issues/21304) | [PR #312450](https://github.com/elastic/kibana/pull/312450) (Open) | Show and filter the recorded starter (`executedBy`) and execution identity (`effectiveIdentity`), even after the workflow later changes mode. |
| [13a · Opt-in template (Stage 3)](https://github.com/elastic/security-team/issues/21305) | [`wf-run-as/13a-opt-in-owner-template`](https://github.com/shahargl/kibana/compare/wf-run-as/11-access-and-run-as...wf-run-as/13a-opt-in-owner-template) | Only eligible new blank manual UI drafts propose Owner when the flag is on (4-file isolated diff). Hold for Stage 3 so opt-in GA (Stage 2) ships independently of changing defaults. |
| [13b · Run as Scout suites](https://github.com/elastic/security-team/issues/21305) | [`wf-run-as/13b-run-as-scout`](https://github.com/shahargl/kibana/compare/wf-run-as/13a-opt-in-owner-template...wf-run-as/13b-run-as-scout) | End-to-end API (8 spec files, including 9.6 upgrade compatibility) and UI (3 spec files) Scout suites plus design and reviewer documentation. |

### Pre-rollout hardening (follow-ups)

| Ticket | PR / Status | Scope |
| --- | --- | --- |
| [14 · Credential reconciliation](https://github.com/elastic/security-team/issues/21603) | Open ticket (blocked on `#312508` + `6b`) | Recurring, bounded background reconciliation task following Security's stale workload binding cleanup ([PR #300605](https://github.com/elastic/kibana/pull/300605) / `resolveWorkflowWorkloads`), using `#312508`'s `ownerType` keyword mapping, preserving soft-deleted workflows, verifying both `workflowUid` and `run_as_activation_id`, and cleaning up orphans after crashes or space deletion. |
| [15 · Rollout telemetry & rollback verification](https://github.com/elastic/security-team/issues/21604) | [PR #312686](https://github.com/elastic/kibana/pull/312686) (Open — `runAsMode` telemetry) | Optional `runAsMode` dimension (`owner`, `initiator`, `service_account`) on `workflows_execution` telemetry while keeping `runAs` compatible, structured credential lifecycle failure logs, rollback Scout coverage (`enable → create Owner → disable`, purge-failure → reconciliation), and Serverless/UIAM Scout verification. Dedicated emergency execution flag and custom dashboard deferred pending explicit operational requirements. |

## Follow a change through the code

### 1. From the editor to the saved document

1. [RunAsPanel](../../../public/widgets/workflow_yaml_editor/ui/service_accounts/run_as_panel.tsx) stages the mode and sharing. [Draft access rules](../../../public/entities/workflows/store/workflow_detail/utils/run_as_access.ts) decide whether staged sharing stays attached to the current mode. [Save thunk](../../../public/entities/workflows/store/workflow_detail/thunks/save_yaml_thunk.ts) sends `access_control` alongside `yaml`.
2. [Workflow preparation](../../../server/api/lib/workflow_prepare.ts) checks mode availability. [Creator lookup](../../../server/services/workflow_identities.ts) and [destination checks](../../../server/services/workflow_run_as.ts) enforce authorization and trigger rules on the server independently of the [picker permissions](../../../../../../../../src/platform/packages/shared/kbn-workflows/common/run_as_permissions.ts).
3. [Access control](../../../server/services/workflow_access_control.ts) validates named grants against space privileges. [CRUD](../../../server/services/workflow_crud_service.ts) commits one [version-checked write](../../occ_writes.md). On a 409 conflict, neither the definition nor sharing changes and no owner credential is created.

### 2. From consent to a usable credential

Start with [OwnerCredentialProvider](../../../server/services/owner_credential_provider.ts) and its [lifecycle tests](../../../server/services/owner_credential_provider.test.ts). An activation is one uninterrupted period in Owner mode. Ordinary edits keep it; leaving Owner and returning creates a new UUID and key. Disabling or soft-deleting the workflow does not end the activation; leaving Owner or purging the workflow removes the credential.

The [owner credential helpers](../../../../../../../../src/platform/packages/shared/kbn-workflows/server/lib/owner_credential.ts) register `workflow:owner-identity` via `taskManager.registerCredentialOwner` (which returns an owner-scoped `ExecutionCredentialClientContract`, passed privately to the execution engine via `registerOwnerCredentialClient`), store an `execution-credential` Encrypted Saved Object keyed by `<workflowUid>:<activationId>`, and share profile/credential verification (`checkOwnerProfilesExecuteAccess`, `authenticateOwnerCredentialRequest`, `verifyStoredOwnerCredential`, `withVerifiedOwnerCredential`) across both management status/repair and execution inside `withRequest` callbacks. [`ExecutionCredentialStore`](../../../../task_manager/server/execution_credentials/execution_credential_store.ts) enforces owner-prefixed IDs and non-empty `expected.params`, grants/rotates/invalidates ES & UIAM API keys via Task Manager's existing strategy and `invalidate-api-keys` task, surfaces typed `ExecutionCredentialDecryptionError` for repair, and runs `withRequest` without emitting task-run telemetry (`recordTelemetry: false`). Review the [credential store tests](../../../../task_manager/server/execution_credentials/execution_credential_store.test.ts) and [invalidation tests](../../../../task_manager/server/invalidation/invalidate_api_keys_task.test.ts) separately.

The workflow write and credential creation are not one transaction. `afterWrite` provisions the credential after the OCC write commits; if provisioning fails, the ciphertext cannot be decrypted (`ExecutionCredentialDecryptionError`), or the stored key is later invalidated (`401`), detail-page `status()` flags `run_as_needs_repair` (workflow listing skips live per-row credential probes) and only the creator can [repair the current activation](../../../server/api/routes/internal/repair_run_as.ts) (`POST /internal/workflows/{id}/_repair_run_as` → `204`, treating concurrent create conflicts as already repaired after a recheck) without editing YAML. Repair cannot reconstruct missing creator metadata or restore revoked Workflows privileges. The longer-term storage dependency is the [shared credential service](https://github.com/elastic/kibana/issues/298026).

### 3. From admission to the worker

Read [engine entry points](../../../../workflows_execution_engine/server/plugin.ts) → [request resolution](../../../../workflows_execution_engine/server/lib/resolve_run_request.ts) → [execution document](../../../../workflows_execution_engine/server/lib/build_workflow_execution_document.ts) → [worker](../../../../workflows_execution_engine/server/execution_functions/run_workflow.ts).

Two regressions are easy to miss in a successful run:

- **Access changes while queued.** A starter admitted to a public Owner workflow loses access if the workflow goes private before the worker starts. `admittedProfileUid` is stored at the top level for private starts and all explicit user-mode (`owner` / `initiator`) starts (including public starts and scheduled Owner runs), kept unmapped, and omitted from [detail](../../../server/api/lib/get_workflow_execution.ts) and [list](../../../server/api/lib/search_workflow_executions.ts) API responses. The worker rechecks `admittedProfileUid` against the current ACL (`hasExecutionAccess`) rather than checking the owner. For rollout safety, PR 2 (`#312241`) shipped the read-side stripping first and PR 3 (`#312275`) adds `hasExecutionAccess` while deferring live writes of `admittedProfileUid` until PR 2 clears the rollback window.
- **The same YAML comes back.** Leave Owner and later restore identical YAML. The definition hash matches, but the grant changed. The [scheduler](../../../server/tasks/workflow_task_scheduler.ts) and [tick resolver](../../../../workflows_execution_engine/server/lib/resolve_scheduled_run.ts) compare `definitionHash`, `workflowUid`, and `activationId`. A stale tick creates no execution; a current tick whose owner check fails records a failed execution. Pre-existing legacy scheduled tasks without `definitionHash` continue through the legacy keyed-task path. A paused Owner run retains its original `effectiveIdentity.activationId` and fails approval (leaving the wait pending) or fails before the next step on wake if that activation is no longer valid.

For trigger-specific review: [Owner](../../../../workflows_execution_engine/server/lib/resolve_owner_request.ts) · [Initiator](../../../../workflows_execution_engine/server/lib/resolve_initiator_request.ts) · [interactive resume](../../../../workflows_execution_engine/server/execution_functions/resume_waiting_workflow_execution.ts) · [bulk and child tests](../../../../workflows_execution_engine/server/plugin.bulk_schedule.test.ts) · [schedule tests](../../../../workflows_execution_engine/server/plugin.scheduled_task.test.ts).

### 4. From execution storage to history

Compare the [identity schema](../../../../../../../../src/platform/packages/shared/kbn-workflows/spec/schema.ts), [mappings](../../../../workflows_execution_engine/server/repositories/data_access_layer/mappings/workflow_executions_mappings.ts), and [data stream definition (v4 → v5)](../../../../workflows_execution_engine/server/repositories/data_access_layer/implementations/data_stream/data_stream_definitions/workflow_executions.ts) with [execution identity helpers](../../../../../../../../src/platform/packages/shared/kbn-workflows/common/execution_identity.ts) and [display code](../../../public/shared/ui/execution_identity.tsx). `mode`, `profileUid`, and `activationId` live under `effectiveIdentity` and are mapped as keywords in both the plain index and the data stream. A scheduled Owner run stores `triggeredBy: 'scheduled'` and omits `executedBy` and `executedByUser` on the execution record and API responses (Liquid templates render `execution.executedBy` as `'schedule'`).

## Try it with two users

Use the integrated branch, not the guard PR. From a clean Kibana checkout, with the repository's pinned Node version:

```sh
git fetch https://github.com/shahargl/kibana.git refs/heads/wf-run-as/13-opt-in-owner-template
git switch --detach FETCH_HEAD
pnpm kbn bootstrap
```

For a development server, add this to `config/kibana.dev.yml` and restart Kibana:

```yaml
workflowsManagement.runAsModes.enabled: true
```

Use two ordinary users with Workflows privileges in the same test space. Sign in once as each so both profiles exist. Use separate browser profiles.

1. As the creator, open **Workflows → Create workflow**. Confirm the blank manual template proposes Owner and Private. Save this workflow:

   ```yaml
   name: Check execution identity
   enabled: true
   settings:
     run_as: owner
   triggers:
     - type: manual
   steps:
     - name: authenticate
       type: elasticsearch.request
       with:
         method: GET
         path: /_security/_authenticate?filter_path=username
   ```

2. Confirm the second user cannot see the private workflow. In **Access and Run as**, give that user **Executor** access, apply, and save.
3. Run it as the second user. History should identify the second user as the starter (`executedBy`). The `authenticate` step should return the **creator's** username. Check the step output, not just the badge.
4. As the creator, change only `run_as` to `initiator` and save. Repeat the run as the second user. The step should now return the **second user's** username. The first execution should still show Owner.
5. Grant the second user **Editor**. They can edit a step but cannot select Owner. As the creator, try adding a schedule while in Initiator. Saving that combination should fail.

## Automated checks and their limits

The [published API suite](../../../test/scout_run_as/api/tests/run_as.spec.ts) covers private defaults, actual Elasticsearch identities for both modes, denied mode changes, stale edits, and incompatible schedules. The [published UI suite](../../../test/scout_run_as/ui/parallel_tests/access_and_run_as.spec.ts) covers explicit public sharing on creation and disabled choices for a non-creator.

Run these from the integrated checkout. Scout starts its own stack with the [Run as configuration](../../../../../../../../src/platform/packages/shared/kbn-scout/src/servers/configs/config_sets/run_as/stateful/classic.stateful.config.ts). It does not need a second dev server.

```sh
# Terminal 1: keep this running for both suites.
node scripts/scout start-server --arch stateful --domain classic --serverConfigSet run_as --logToFile
```

```sh
# Terminal 2: run sequentially.
suite=x-pack/platform/plugins/shared/workflows_management/test/scout_run_as
node scripts/playwright test --config "$suite/api/playwright.config.ts" --project local --workers=1 --retries=0
node scripts/playwright test --config "$suite/ui/parallel.playwright.config.ts" --project local --workers=1 --retries=0 --trace=off
```

**Evidence boundary:** the pushed branch ([`wf-run-as/13-opt-in-owner-template`](https://github.com/shahargl/kibana/tree/wf-run-as/13-opt-in-owner-template)) includes the full Scout suite (8 API spec files including [`legacy_upgrade.spec.ts`](../../../test/scout_run_as/api/tests/legacy_upgrade.spec.ts), which passed 6/6 on 17 December for pre-9.7 scheduled-workflow upgrades and `owner_id` opt-in, plus 3 UI spec files), picker fixes (`needs_unbind_permission` disabling, hiding the `Run as: Not set` header badge, and named-user selection before the first save), upgraded legacy `owner_id` opt-in, YAML alias-aware Owner delegation detection, and unified `manual`/`form` Initiator trigger checks. An earlier local run on 16 December passed 57 API and 26 UI tests on stateful classic (predating the first-save sharing and 9.6 upgrade additions). The local event test used Kibana Cases rather than an external end-user handoff. Serverless/UIAM and rollback Scout runs are tracked in [ticket #21604](https://github.com/elastic/security-team/issues/21604).

## What blocks rollout

The [release decisions](../README.md#decisions-before-rollout) are separate from the first PR reviews:

- **Product and Security:** define what happens when the creator leaves or loses index privileges. Checking live Workflows access does not guarantee that a stored key reflects every role change. Confirm delegation through editors, public sharing, and consent when importing or copying Owner YAML.
- **Product:** confirm the default for non-UI creation, legacy migration, supported Initiator triggers, and the temporary service-account unbind restriction. Administrator visibility remains an [ACL decision](https://github.com/elastic/security-team/issues/18215).
- **Engineering:** keep `workflowsManagement.runAsModes.enabled` off until foundation PRs (especially PR 2's `admittedProfileUid` strip and PR 5's `run_as_owner` persistence) clear the mixed-version / rollback window so older nodes cannot leak `admittedProfileUid` or strip `run_as_owner` on full rewrites; verify Serverless/UIAM, land the local `legacy_upgrade.spec.ts` Scout suite with the stack, and verify [cross-trigger execution](https://github.com/elastic/security-team/issues/19711). Track [ordinary edits under an existing service account binding](https://github.com/elastic/security-team/issues/20787) separately from changing that binding.
