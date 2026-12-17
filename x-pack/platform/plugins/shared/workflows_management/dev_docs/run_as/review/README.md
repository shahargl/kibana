# Reviewing Workflows Run as: Owner and Initiator

[Epic #15718](https://github.com/elastic/security-team/issues/15718) · [Technical design](../README.md) · [Before and after](../README.md#access-and-run-as-two-settings-one-save) · [Integrated branch](https://github.com/shahargl/kibana/tree/wf-run-as/13-opt-in-owner-template)

**Review snapshot: 17 December 2026.** Two draft PRs target `elastic/kibana:main`. The remaining changes are on the fork. Use the individual diffs below for review and the integrated branch to try the feature. The `security-team` tickets require Elastic GitHub access.

## Start here

Editing a scheduled workflow can replace the schedule's credential with the last editor's. Running the same definition manually can use a different identity again. The goal is to let the author choose whose permissions the steps use and to keep that choice stable across edits, triggers and approvals.

**The first review is about compatibility and credential handling.** Neither open PR enables Owner execution. They can be reviewed independently, alongside the execution record change.

| If you're reviewing… | Start with | Question to answer |
| --- | --- | --- |
| Workflows validation | [PR #310939 · files](https://github.com/elastic/kibana/pull/310939/files) | Do all write paths reject unsupported modes without breaking read-only validation or existing service accounts? |
| Task Manager / ResponseOps | [PR #310940 · files](https://github.com/elastic/kibana/pull/310940/files) | Does Task Manager check and use the same task revision? Does key regeneration remove obsolete credentials without dropping unrelated task fields? |
| Engine and storage | [Ticket 2 · isolated diff](https://github.com/shahargl/kibana/compare/2f7244eb2975...335664419bc0) | Can older executions still be read? Can a worker recheck the starter without confusing them with the person whose permissions run the steps? |
| Product, Security or UX | [Permission rules](../README.md#the-rules) and [two-user walkthrough](#try-it-with-two-users) | Is the delegation clear when the creator grants Editor access or explicitly makes an Owner workflow public? |

For the two open PRs, leave implementation feedback on the PR. For a product decision that affects multiple changes, use the [epic](https://github.com/elastic/security-team/issues/15718). **Reviewing the foundation does not imply approving production enablement.**

## What changed since the tickets were filed

Several ticket descriptions still reflect an earlier design. These differences are intentional in the branch:

- **The mode stays in YAML.** `settings.run_as` is `owner`, `initiator` or a service account ID. Omitting it preserves legacy behavior. Only the choice travels with the definition; the creator, grants, binding and credential do not. The [header and YAML picker](https://github.com/elastic/security-team/issues/19581) edit one draft.
- **Private is the default, not a requirement.** Entering Owner resets sharing to private unless the same save explicitly supplies access. An existing public setting is not consent. Subsequent edits in Owner preserve sharing.
- **Authorization follows the destination.** After the edit check, only the creator can choose either user mode or clear it back to legacy. An editor with bind permission may select a service account. Removing a binding currently also requires `manage_security`; a rejected switch leaves the binding intact.
- **Editor access delegates the configured identity's permissions.** The proposed extra connector check in ticket 7 is not in the stack. The warning when sharing, the implications of public access and the [editing story](https://github.com/elastic/security-team/issues/20787) need to be reviewed together.
- **The flag stays off.** Ticket 13 changes only the eligible blank manual UI template when enabled. API creation, bulk creation, copies and imports do not acquire a mode when their YAML omits it.

Product requirements: [choose a mode](https://github.com/elastic/security-team/issues/20784) · [Owner](https://github.com/elastic/security-team/issues/20786) · [Initiator](https://github.com/elastic/security-team/issues/20785) · [service accounts](https://github.com/elastic/security-team/issues/19544) · [per-workflow access](https://github.com/elastic/security-team/issues/18215).

## Ticket and PR map

The numbers match the original 13 tickets. There are 12 implementation changes. **Diff** links compare the specific commits for that change, not the entire branch against `main`. Source links later in this guide show the integrated behavior.

### Foundation

Review 1, 2 and 4 in parallel. Then review 3 on top of 2, and 5 on top of 1.

| Ticket | PR or isolated diff | What to verify |
| --- | --- | --- |
| [1 · Mode guard](https://github.com/elastic/security-team/issues/21293) | [Draft #310939](https://github.com/elastic/kibana/pull/310939) · [diff](https://github.com/shahargl/kibana/compare/33d87b20d26f...5a0d8b5d336e) | Reserve both keywords before any writer accepts them. Older code treats arbitrary strings as service account IDs. |
| [2 · Execution record](https://github.com/elastic/security-team/issues/21294) | [Diff](https://github.com/shahargl/kibana/compare/2f7244eb2975...335664419bc0) | Map the user identity in both storage backends. Keep the admission profile internal. |
| [3 · Starter vs. run identity](https://github.com/elastic/security-team/issues/21295) | [Diff](https://github.com/shahargl/kibana/compare/335664419bc0...5f8ca47180b0) | Preserve admission, dispatch and attribution when the step request differs from the starter request. |
| [4 · Task Manager](https://github.com/elastic/security-team/issues/21296) | [Draft #310940](https://github.com/elastic/kibana/pull/310940) · [diff](https://github.com/shahargl/kibana/compare/33d87b20d26f...30c3826d1107) | Verify the expected task before building a request. Replace the complete key set only on regeneration. |
| [5 · Creator and permissions](https://github.com/elastic/security-team/issues/21297) | [Diff](https://github.com/shahargl/kibana/compare/5a0d8b5d336e...2f434f911d64) | Resolve the creator on the server. Do not infer identity from a reusable username or the mutable ACL owner. |

**Open question for ResponseOps:** the current key selection path counts request resolution as a task run in UIAM telemetry. Should it count when the identity task itself never executes? See the [review question in #310940](https://github.com/elastic/kibana/pull/310940).

### Saving and executing

The [foundation merge](https://github.com/shahargl/kibana/commit/be470a4d82bd) joins 3, 4 and 5 on the fork. It is not a PR. Use it as the base for 6 so the review does not repeat the foundation.

| Ticket | Isolated diff | What to verify |
| --- | --- | --- |
| [6 · Save, credential and repair](https://github.com/elastic/security-team/issues/21298) | [Diff](https://github.com/shahargl/kibana/compare/be470a4d82bd...df26f280527d) | Save YAML, sharing and activation together. Provision after the write. Unsupported starts must fail rather than use the caller. |
| [7 · Connector checks](https://github.com/elastic/security-team/issues/21299) | No implementation | The issue remains open. The design delegates through Editor access instead of checking each connector against the editor on save. |
| [8 · Owner starts](https://github.com/elastic/security-team/issues/21300) | [Diff](https://github.com/shahargl/kibana/compare/df26f280527d...2dbfe7831774) | Cover manual, API, saved test, child, event, alert and bulk paths. Check both immediate and queued items. |
| [9 · Schedules and resume](https://github.com/elastic/security-team/issues/21301) | [Diff](https://github.com/shahargl/kibana/compare/2dbfe7831774...a3b41a8f7578) | A stale tick cannot use a later Owner grant. Approving a wait must not change the run identity. |
| [10 · Initiator](https://github.com/elastic/security-team/issues/21302) | [Diff](https://github.com/shahargl/kibana/compare/a3b41a8f7578...870428531817) | Carry the authenticated caller through retries and waits. Reject incompatible triggers on save. |

### Editor and history

| Ticket | Isolated diff | What to verify |
| --- | --- | --- |
| [11 · Access and Run as](https://github.com/elastic/security-team/issues/21303) | [Diff](https://github.com/shahargl/kibana/compare/870428531817...360ae0bd1811) | The header and YAML editor preserve comments and unsaved work. Apply stages changes; Save persists them. Repair is independent of edits. |
| [12 · Attribution](https://github.com/elastic/security-team/issues/21304) | [Diff](https://github.com/shahargl/kibana/compare/360ae0bd1811...eea23f122fb6) | Show and filter the recorded starter and effective identity, even after the workflow changes mode. |
| [13 · Opt-in template](https://github.com/elastic/security-team/issues/21305) | [Template](https://github.com/shahargl/kibana/compare/eea23f122fb6...ae2c9b91a7c8) · [Scout](https://github.com/shahargl/kibana/compare/ae2c9b91a7c8...ec9ad7daa916) | Only eligible new manual drafts propose Owner. Keep existing workflows unchanged. |

## Follow a change through the code

### 1. From the editor to the saved document

1. [RunAsPanel](../../../public/widgets/workflow_yaml_editor/ui/service_accounts/run_as_panel.tsx) stages the mode and sharing. [Draft access rules](../../../public/entities/workflows/store/workflow_detail/utils/run_as_access.ts) decide whether the selection belongs to the current mode. [Save thunk](../../../public/entities/workflows/store/workflow_detail/thunks/save_yaml_thunk.ts) sends `access_control` alongside `yaml`.
2. [Workflow preparation](../../../server/api/lib/workflow_prepare.ts) checks mode availability. [Creator lookup](../../../server/services/workflow_identities.ts) and [destination checks](../../../server/services/workflow_run_as.ts) enforce the choice independently of the [picker permissions](../../../../../../../../src/platform/packages/shared/kbn-workflows/common/run_as_permissions.ts).
3. [Access control](../../../server/services/workflow_access_control.ts) validates named grants against space privileges. [CRUD](../../../server/services/workflow_crud_service.ts) commits one [version-checked write](../../occ_writes.md). A conflict must not change either the definition or sharing, or create a key.

### 2. From consent to a usable credential

Start with [OwnerCredentialProvider](../../../server/services/owner_credential_provider.ts) and its [lifecycle tests](../../../server/services/owner_credential_provider.test.ts). An activation is one uninterrupted period in Owner mode. Ordinary edits keep it; leaving and returning creates a new one.

The [identity task](../../../../../../../../src/platform/packages/shared/kbn-workflows/server/lib/owner_identity_task.ts) is disabled and scoped to the workflow instance and activation. [Task Manager](../../../../task_manager/server/lib/get_fake_request_for_task.ts) validates the expected task and returns a request. [TaskStore](../../../../task_manager/server/task_store.ts) reads the task and its credentials together. Review the [request checks](../../../../task_manager/server/lib/get_fake_request_for_task.test.ts) and [regeneration tests](../../../../task_manager/server/task_store.test.ts) separately.

The workflow write and credential creation are not one transaction. If provisioning fails, the creator can [repair the current activation](../../../server/api/routes/internal/repair_run_as.ts) without editing YAML. Repair cannot reconstruct missing creator metadata or restore revoked Workflows privileges. The longer-term storage dependency is the [shared credential service](https://github.com/elastic/kibana/issues/298026).

### 3. From admission to the worker

Read [engine entry points](../../../../workflows_execution_engine/server/plugin.ts) → [request resolution](../../../../workflows_execution_engine/server/lib/resolve_run_request.ts) → [execution document](../../../../workflows_execution_engine/server/lib/build_workflow_execution_document.ts) → [worker](../../../../workflows_execution_engine/server/execution_functions/run_workflow.ts).

Two regressions are easy to miss in a successful run:

- **Access changes while queued.** A starter admitted to a public Owner workflow loses access when it goes private. The worker must recheck that starter, not the owner. `admittedProfileUid` is top-level and [removed from API responses](../../../server/api/lib/get_workflow_execution.ts).
- **The same YAML comes back.** Leave Owner and later restore identical YAML. The hash matches, but the grant changed. The [scheduler](../../../server/tasks/workflow_task_scheduler.ts) and [tick resolver](../../../../workflows_execution_engine/server/lib/resolve_scheduled_run.ts) compare `workflowUid` and `activationId` as well. A stale tick creates no execution. A paused run retains its original `effectiveIdentity.activationId`.

For trigger-specific review: [Owner](../../../../workflows_execution_engine/server/lib/resolve_owner_request.ts) · [Initiator](../../../../workflows_execution_engine/server/lib/resolve_initiator_request.ts) · [interactive resume](../../../../workflows_execution_engine/server/execution_functions/resume_waiting_workflow_execution.ts) · [bulk and child tests](../../../../workflows_execution_engine/server/plugin.bulk_schedule.test.ts) · [schedule tests](../../../../workflows_execution_engine/server/plugin.scheduled_task.test.ts).

### 4. From execution storage to history

Compare the [identity schema](../../../../../../../../src/platform/packages/shared/kbn-workflows/spec/schema.ts), [mappings](../../../../workflows_execution_engine/server/repositories/data_access_layer/mappings/workflow_executions_mappings.ts) and [stream version](../../../../workflows_execution_engine/server/repositories/data_access_layer/implementations/data_stream/constants.ts) with [execution filters](../../../common/execution_identity_filters.ts) and [display code](../../../public/shared/ui/execution_identity.tsx). `mode`, `profileUid` and `activationId` live under `effectiveIdentity`. A scheduled Owner run has a trigger but no human starter.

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

2. Confirm the second user cannot see the private workflow. In **Access and Run as**, give that user **Executor** access, apply and save.
3. Run it as the second user. History should identify the second user as the starter. The `authenticate` step should return the **creator's** username. Check the step output, not just the badge.
4. As the creator, change only `run_as` to `initiator` and save. Repeat the run as the second user. The step should now return the **second user's** username. The first execution should still show Owner.
5. Grant the second user **Editor**. They can edit a step but cannot select Owner. As the creator, try adding a schedule while in Initiator. Saving that combination should fail.

## Automated checks and their limits

The [published API suite](../../../test/scout_run_as/api/tests/run_as.spec.ts) covers private defaults, actual Elasticsearch identities for both modes, denied mode changes, stale edits and incompatible schedules. The [published UI suite](../../../test/scout_run_as/ui/parallel_tests/access_and_run_as.spec.ts) covers explicit public sharing on creation and disabled choices for a non-creator.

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

**Evidence boundary:** the [published snapshot](https://github.com/shahargl/kibana/tree/cfea7afb43ed) contains five API and two UI tests. The expanded local run on 16 December passed 57 API and 26 UI tests on stateful classic. That larger suite, subsequent picker fixes and named-user selection before the first save are not in this snapshot. The 83 passes predate that last change. The event test used Kibana Cases, not an external end-user handoff.

## What blocks rollout

The [release decisions](../README.md#decisions-before-rollout) are separate from the first PR reviews:

- **Product and Security:** define what happens when the creator leaves or loses index privileges. Checking live Workflows access does not guarantee that an existing key reflects every role change. Confirm delegation through editors, public sharing and consent when importing or copying Owner YAML.
- **Product:** confirm the default for non-UI creation, legacy migration, supported Initiator triggers and the temporary service-account unbind restriction. Administrator visibility remains an [ACL decision](https://github.com/elastic/security-team/issues/18215).
- **Engineering:** verify mixed-version reads and rollback, Serverless/UIAM, and [cross-trigger execution](https://github.com/elastic/security-team/issues/19711). Track [ordinary edits under an existing service account binding](https://github.com/elastic/security-team/issues/20787) separately from changing that binding.
