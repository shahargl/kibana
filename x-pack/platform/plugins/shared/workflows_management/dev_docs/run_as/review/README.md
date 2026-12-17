# Reviewing Workflows Run as: Owner and Initiator

[Epic #15718](https://github.com/elastic/security-team/issues/15718) · [Technical design](../README.md) · [Before and after](../README.md#access-and-run-as-two-settings-one-save) · [Integrated branch](https://github.com/shahargl/kibana/tree/wf-run-as/13-opt-in-owner-template)

**Review snapshot: 17 December 2026.** Two draft PRs target `elastic/kibana:main`. The remaining changes are on the fork. Use the individual diffs below for review and the integrated branch to try the feature. The `security-team` tickets require Elastic GitHub access.

## Start here

Today, a workflow has no single stable execution identity across triggers and edits: editing a scheduled workflow replaces the schedule's credential with the last editor's, while running the same definition manually runs as the caller. The goal is to let the author choose the workflow's execution identity and keep that identity consistent across edits, triggers, retries, and approvals.

**The first review is about compatibility and credential handling.** Neither open PR enables Owner or Initiator execution. They can be reviewed independently, alongside the execution record change.

| If you're reviewing… | Start with | Question to answer |
| --- | --- | --- |
| Workflows validation | [PR #310939 · files](https://github.com/elastic/kibana/pull/310939/files) | Do all write paths reject unsupported modes without breaking read-only validation or existing service accounts? |
| Task Manager / ResponseOps | [PR #310940 · files](https://github.com/elastic/kibana/pull/310940/files) | Does Task Manager check and use the same task snapshot? Does key regeneration replace the full key set without dropping unrelated task fields? |
| Engine and storage | [Ticket 2 · isolated diff](https://github.com/shahargl/kibana/compare/2f7244eb2975...335664419bc0) | Can older executions still be read? Can a worker recheck the starter's access without confusing the starter with the workflow's execution identity? |
| Product, Security or UX | [Permission rules](../README.md#the-rules) and [two-user walkthrough](#try-it-with-two-users) | Is the delegation clear when the creator grants Editor access or explicitly makes an Owner workflow public? |

For the two open PRs, leave implementation feedback on the PR. For a product decision that affects multiple changes, use the [epic](https://github.com/elastic/security-team/issues/15718). **Reviewing the foundation does not imply approving production enablement.**

## What changed since the tickets were filed

Several ticket descriptions still reflect an earlier design. These differences are intentional in the branch:

- **The mode stays in YAML.** `settings.run_as` is `owner`, `initiator`, or a service account ID. Omitting it preserves legacy behavior. Only the choice travels with the definition; the creator, grants, binding, and credential do not. The [header and YAML picker](https://github.com/elastic/security-team/issues/19581) edit one draft.
- **Private is the default, not a requirement.** Entering Owner sets `owner_id` to the creator's profile and resets sharing to private unless the same save explicitly supplies `access_control`. An existing public setting is not consent. Subsequent edits while staying in Owner preserve sharing.
- **Authorization follows the destination.** After the ordinary edit check, only the creator (`run_as_owner`) can select Owner or Initiator, switch between them, or clear either back to legacy. An editor with `manage_security` (bind permission) may select a service account. Leaving a service account binding currently also requires `manage_security` on the server (`withWorkflowBindingChange`), so a creator without it receives a 403 and the binding stays intact. (On the pushed branch, the server enforces this while the UI picker does not yet disable those choices for that case.)
- **Editor access delegates the workflow's execution identity.** The proposed extra per-connector check in ticket 7 is not in the stack. The warning when sharing, the implications of public access, and the [editing story](https://github.com/elastic/security-team/issues/20787) need to be reviewed together.
- **The flag stays off.** Ticket 13 changes only a new blank manual UI draft when `workflowsManagement.runAsModes.enabled` is true and the signed-in user has a user profile. API creation, bulk creation, copies, and imports do not acquire a mode when their YAML omits it.

Product requirements: [choose a mode](https://github.com/elastic/security-team/issues/20784) · [Owner](https://github.com/elastic/security-team/issues/20786) · [Initiator](https://github.com/elastic/security-team/issues/20785) · [service accounts](https://github.com/elastic/security-team/issues/19544) · [per-workflow access](https://github.com/elastic/security-team/issues/18215).

## Ticket and PR map

The numbers match the original 13 tickets. There are 12 implementation changes. **Diff** links compare the specific commits for that change, not the entire branch against `main`. Source links later in this guide show the integrated behavior.

### Foundation

Review 1, 2, and 4 in parallel. Then review 3 on top of 2, and 5 on top of 1.

| Ticket | PR or isolated diff | What to verify |
| --- | --- | --- |
| [1 · Mode guard](https://github.com/elastic/security-team/issues/21293) | [Draft #310939](https://github.com/elastic/kibana/pull/310939) · [diff](https://github.com/shahargl/kibana/compare/33d87b20d26f...5a0d8b5d336e) | Reserve `owner` and `initiator` before any writer accepts them. Older code treats arbitrary strings as service account IDs. |
| [2 · Execution record](https://github.com/elastic/security-team/issues/21294) | [Diff](https://github.com/shahargl/kibana/compare/2f7244eb2975...335664419bc0) | Map `effectiveIdentity` user fields in both the plain index and the data stream (mapping version 1 → 2). Keep `admittedProfileUid` unmapped and omitted from API responses. |
| [3 · Starter vs. run identity](https://github.com/elastic/security-team/issues/21295) | [Diff](https://github.com/shahargl/kibana/compare/335664419bc0...5f8ca47180b0) | Separate `starterRequest` (admission, attribution, dispatch) from `runRequest` (the workflow's execution identity) so delegated runs do not credit or recheck the wrong user. |
| [4 · Task Manager](https://github.com/elastic/security-team/issues/21296) | [Draft #310940](https://github.com/elastic/kibana/pull/310940) · [diff](https://github.com/shahargl/kibana/compare/33d87b20d26f...30c3826d1107) | Read the task and decrypted keys in one snapshot, verify expected `taskType` and `params` before building a fake request, and replace the full key set only on `regenerateApiKey`. |
| [5 · Creator and permissions](https://github.com/elastic/security-team/issues/21297) | [Diff](https://github.com/shahargl/kibana/compare/5a0d8b5d336e...2f434f911d64) | Resolve `run_as_owner` on the server at creation (returning 503 if ambiguous rather than trusting a reusable username or mutable ACL owner), store `run_as_activation_id`, and expose `run_as_permissions`. |

**Open question for ResponseOps:** the current key selection path counts request resolution as a task run in UIAM telemetry. Should it count when the identity task itself never executes? See the [review question in #310940](https://github.com/elastic/kibana/pull/310940).

### Saving and executing

The [foundation merge](https://github.com/shahargl/kibana/commit/be470a4d82bd) joins 3, 4, and 5 on the fork. It is not a PR. Use it as the base for 6 so the review does not repeat the foundation.

| Ticket | Isolated diff | What to verify |
| --- | --- | --- |
| [6 · Save, credential and repair](https://github.com/elastic/security-team/issues/21298) | [Diff](https://github.com/shahargl/kibana/compare/be470a4d82bd...df26f280527d) | Save YAML, sharing, and activation ID together in one OCC write. Provision the identity task after the write. Unsupported starts must fail rather than fall back to the caller. |
| [7 · Connector checks](https://github.com/elastic/security-team/issues/21299) | No implementation | The issue remains open. The design delegates through Editor access instead of checking each connector against the editor on save. |
| [8 · Owner starts](https://github.com/elastic/security-team/issues/21300) | [Diff](https://github.com/shahargl/kibana/compare/df26f280527d...2dbfe7831774) | Cover manual, API, saved test, child, event, alert, and bulk paths. Check both immediate and queued runs, and reject unsaved/ephemeral or single-step tests under Owner. |
| [9 · Schedules and resume](https://github.com/elastic/security-team/issues/21301) | [Diff](https://github.com/shahargl/kibana/compare/2dbfe7831774...a3b41a8f7578) | Bind Owner schedules to `definitionHash`, `workflowUid`, and `activationId` (keyless task) while keeping pre-existing legacy scheduled tasks working. Re-verify Owner activation on approval and wake without changing the run identity. |
| [10 · Initiator](https://github.com/elastic/security-team/issues/21302) | [Diff](https://github.com/shahargl/kibana/compare/a3b41a8f7578...870428531817) | Run Initiator workflows as the authenticated caller across manual, API, saved/ephemeral test, single-step test, and child runs, carrying that identity through waits and retries. Reject scheduled, alert, and non-`manual`/non-`page` event triggers on save. |

### Editor and history

| Ticket | Isolated diff | What to verify |
| --- | --- | --- |
| [11 · Access and Run as](https://github.com/elastic/security-team/issues/21303) | [Diff](https://github.com/shahargl/kibana/compare/870428531817...360ae0bd1811) | The header and YAML editor preserve comments and unsaved work. Apply stages changes; Save persists them. Owner credential repair is independent of YAML edits. |
| [12 · Attribution](https://github.com/elastic/security-team/issues/21304) | [Diff](https://github.com/shahargl/kibana/compare/360ae0bd1811...eea23f122fb6) | Show and filter the recorded starter (`executedBy`) and execution identity (`effectiveIdentity`), even after the workflow later changes mode. |
| [13 · Opt-in template](https://github.com/elastic/security-team/issues/21305) | [Template](https://github.com/shahargl/kibana/compare/eea23f122fb6...ae2c9b91a7c8) · [Scout](https://github.com/shahargl/kibana/compare/ae2c9b91a7c8...ec9ad7daa916) | Only eligible new blank manual UI drafts propose Owner when the flag is on. Keep existing workflows and non-UI creation unchanged. |

## Follow a change through the code

### 1. From the editor to the saved document

1. [RunAsPanel](../../../public/widgets/workflow_yaml_editor/ui/service_accounts/run_as_panel.tsx) stages the mode and sharing. [Draft access rules](../../../public/entities/workflows/store/workflow_detail/utils/run_as_access.ts) decide whether staged sharing stays attached to the current mode. [Save thunk](../../../public/entities/workflows/store/workflow_detail/thunks/save_yaml_thunk.ts) sends `access_control` alongside `yaml`.
2. [Workflow preparation](../../../server/api/lib/workflow_prepare.ts) checks mode availability. [Creator lookup](../../../server/services/workflow_identities.ts) and [destination checks](../../../server/services/workflow_run_as.ts) enforce authorization and trigger rules on the server independently of the [picker permissions](../../../../../../../../src/platform/packages/shared/kbn-workflows/common/run_as_permissions.ts).
3. [Access control](../../../server/services/workflow_access_control.ts) validates named grants against space privileges. [CRUD](../../../server/services/workflow_crud_service.ts) commits one [version-checked write](../../occ_writes.md). On a 409 conflict, neither the definition nor sharing changes and no identity task is created.

### 2. From consent to a usable credential

Start with [OwnerCredentialProvider](../../../server/services/owner_credential_provider.ts) and its [lifecycle tests](../../../server/services/owner_credential_provider.test.ts). An activation is one uninterrupted period in Owner mode. Ordinary edits keep it; leaving Owner and returning creates a new UUID and key. Disabling or soft-deleting the workflow does not end the activation; leaving Owner or purging the workflow removes the task.

The [identity task](../../../../../../../../src/platform/packages/shared/kbn-workflows/server/lib/owner_identity_task.ts) is disabled and scoped to the workflow instance (`workflowUid`) and activation (`activationId`). [TaskStore](../../../../task_manager/server/task_store.ts) reads the task and its decrypted credentials in one snapshot (`getWithDecryptedApiKeys`), and [Task Manager](../../../../task_manager/server/lib/get_fake_request_for_task.ts) validates `taskType` and `params` before returning a scoped request. Review the [request checks](../../../../task_manager/server/lib/get_fake_request_for_task.test.ts) and [regeneration tests](../../../../task_manager/server/task_store.test.ts) separately.

The workflow write and credential creation are not one transaction. `afterWrite` provisions the task after the OCC write commits; if provisioning fails or the stored key is later invalidated (`401`), `status()` flags `run_as_needs_repair` and only the creator can [repair the current activation](../../../server/api/routes/internal/repair_run_as.ts) (`POST /internal/workflows/{id}/_repair_run_as` → `204`) without editing YAML. Repair cannot reconstruct missing creator metadata or restore revoked Workflows privileges. The longer-term storage dependency is the [shared credential service](https://github.com/elastic/kibana/issues/298026).

### 3. From admission to the worker

Read [engine entry points](../../../../workflows_execution_engine/server/plugin.ts) → [request resolution](../../../../workflows_execution_engine/server/lib/resolve_run_request.ts) → [execution document](../../../../workflows_execution_engine/server/lib/build_workflow_execution_document.ts) → [worker](../../../../workflows_execution_engine/server/execution_functions/run_workflow.ts).

Two regressions are easy to miss in a successful run:

- **Access changes while queued.** A starter admitted to a public Owner workflow loses access if the workflow goes private before the worker starts. `admittedProfileUid` is stored at the top level for private starts and all explicit user-mode (`owner` / `initiator`) starts (including public starts and scheduled Owner runs), kept unmapped, and omitted from [detail](../../../server/api/lib/get_workflow_execution.ts) and [list](../../../server/api/lib/search_workflow_executions.ts) API responses. The worker rechecks `admittedProfileUid` against the current ACL (`hasExecutionAccess`) rather than checking the owner.
- **The same YAML comes back.** Leave Owner and later restore identical YAML. The definition hash matches, but the grant changed. The [scheduler](../../../server/tasks/workflow_task_scheduler.ts) and [tick resolver](../../../../workflows_execution_engine/server/lib/resolve_scheduled_run.ts) compare `definitionHash`, `workflowUid`, and `activationId`. A stale tick creates no execution; a current tick whose owner check fails records a failed execution. Pre-existing legacy scheduled tasks without `definitionHash` continue through the legacy keyed-task path. A paused Owner run retains its original `effectiveIdentity.activationId` and fails approval (leaving the wait pending) or fails before the next step on wake if that activation is no longer valid.

For trigger-specific review: [Owner](../../../../workflows_execution_engine/server/lib/resolve_owner_request.ts) · [Initiator](../../../../workflows_execution_engine/server/lib/resolve_initiator_request.ts) · [interactive resume](../../../../workflows_execution_engine/server/execution_functions/resume_waiting_workflow_execution.ts) · [bulk and child tests](../../../../workflows_execution_engine/server/plugin.bulk_schedule.test.ts) · [schedule tests](../../../../workflows_execution_engine/server/plugin.scheduled_task.test.ts).

### 4. From execution storage to history

Compare the [identity schema](../../../../../../../../src/platform/packages/shared/kbn-workflows/spec/schema.ts), [mappings](../../../../workflows_execution_engine/server/repositories/data_access_layer/mappings/workflow_executions_mappings.ts), and [stream version](../../../../workflows_execution_engine/server/repositories/data_access_layer/implementations/data_stream/constants.ts) with [execution filters](../../../common/execution_identity_filters.ts) and [display code](../../../public/shared/ui/execution_identity.tsx). `mode`, `profileUid`, and `activationId` live under `effectiveIdentity` and are mapped as keywords in both the plain index and the data stream. A scheduled Owner run stores `triggeredBy: 'scheduled'` and omits `executedBy` and `executedByUser` on the execution record and API responses (Liquid templates render `execution.executedBy` as `'schedule'`).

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

**Evidence boundary:** the pushed branch ([`wf-run-as/13-opt-in-owner-template`](https://github.com/shahargl/kibana/tree/wf-run-as/13-opt-in-owner-template)) contains 5 API and 2 UI Scout tests. An expanded local run on 16 December passed 57 API and 26 UI tests on stateful classic, but that larger suite, subsequent picker fixes (such as disabling user modes when the creator lacks `manage_security` to unbind a service account), and named-user selection before the first save are not on the pushed branch yet. The 83 passes predate that last change. The local event test used Kibana Cases rather than an external end-user handoff. Pre-existing 9.6 scheduled-workflow compatibility (legacy keyed tasks without `definitionHash`) is currently covered by Jest unit tests (`plugin.scheduled_task.test.ts`), not by a Scout upgrade test.

## What blocks rollout

The [release decisions](../README.md#decisions-before-rollout) are separate from the first PR reviews:

- **Product and Security:** define what happens when the creator leaves or loses index privileges. Checking live Workflows access does not guarantee that a stored key reflects every role change. Confirm delegation through editors, public sharing, and consent when importing or copying Owner YAML.
- **Product:** confirm the default for non-UI creation, legacy migration, supported Initiator triggers, and the temporary service-account unbind restriction. Administrator visibility remains an [ACL decision](https://github.com/elastic/security-team/issues/18215).
- **Engineering:** verify mixed-version reads and rollback, Serverless/UIAM, 9.6 scheduled-workflow upgrade behavior end to end, and [cross-trigger execution](https://github.com/elastic/security-team/issues/19711). Track [ordinary edits under an existing service account binding](https://github.com/elastic/security-team/issues/20787) separately from changing that binding.
