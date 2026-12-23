# Run as functional checks

[16 December results: 57 API and 26 browser tests](scout_results_2026_12_16.md) · [15 December](scout_results_2026_12_15.md) · [14 December](scout_results_2026_12_14.md)

Use the `run_as` server configuration, not a developer instance or the default Scout configuration. Start one stack, then run each suite in turn. Stop the stack with Ctrl-C when finished.

```sh
node scripts/scout start-server --arch stateful --domain classic --serverConfigSet run_as --logToFile
```

In a second terminal, from the repo root:

```sh
suite=x-pack/platform/plugins/shared/workflows_management/test/scout_run_as
node scripts/playwright test --config "$suite/api/playwright.config.ts" --project local --workers=1 --retries=0
node scripts/playwright test --config "$suite/ui/parallel.playwright.config.ts" --project local --workers=1 --retries=0 --trace=off
```

Append `--grep 'part of the test title'` to repeat one scenario. The tests create their own workflows. The editor, creator and administrator are different Scout profiles; no manual lab or external account is required. The alert uses a temporary index and rule; the connector calls the local Kibana status endpoint. Allow a minute for the scheduled tick.

Restart the stack if it predates the audit test. The local `run_as` config enables Elasticsearch `access_granted` events in `.scout/run_as_es/cluster-scout_audit.json` for I2. The test reads new events for a unique disposable index. A4, B3 and E2 temporarily change **only the Scout worker's custom role** and restore it in `finally`. Run the suites sequentially so that no other suite is reusing that role.

## B4: managing access to a private workflow

Alice creates a private Owner workflow. Bob is an administrator, but Alice hasn't shared it with him. Existing ACL rules let Bob read the workflow and manage sharing, not edit or run it. Enabling Run as must not change those rules.

- UI (`--grep 'administrator with Manage'`): Bob grants himself Executor access through Access control. He can now run the workflow but still can't edit it or choose Run as.
- API (`--grep 'distinguishes management'`): Bob grants himself Editor access. He can edit and run the workflow. The step runs as Alice, and only Alice can select Owner or Initiator.

**Separate ACL follow-up:** Should administrators be able to manage private workflows without automatically seeing their content? This is a product decision outside the Owner epic.

### Watch or read B4

[Watch the video](ui/.scout/walkthrough/B4.mp4) · [Read the timestamped script](ui/.scout/walkthrough/B4.md)

The video and script use the same scenario, expected result and captions. Timestamps mark the start of each action. The video highlights the controls once the assertions pass. Normal runs keep the five named steps but don't record or pause.

To record B4 again with the stack running, use the following from the repo root. Scout saves the WebM and Markdown together and attaches both to the Playwright result. FFmpeg converts the WebM to an MP4 for QuickTime. All three files stay in the ignored `.scout/walkthrough` folder.

```sh
ui=x-pack/platform/plugins/shared/workflows_management/test/scout_run_as/ui
out="$ui/.scout/walkthrough"
SCOUT_WALKTHROUGH=B4 node scripts/playwright test \
  --config "$ui/parallel.playwright.config.ts" --project local --workers=1 \
  --grep 'administrator with Manage' --retries=0 --trace=off --reporter=line --timeout=90000 \
  --output="$out/B4" &&
ffmpeg -loglevel error -y -threads 1 -ss 0.2 -i "$out/B4.webm" -an \
  -c:v libx264 -threads 2 -preset fast -crf 16 -pix_fmt yuv420p -movflags +faststart "$out/B4.mp4"
```

## C4: returning from a service account

Alice creates a workflow and Bob binds a service account. Today, Security requires `manage_security` to remove that binding. Only Alice can choose Owner or Initiator, so if she lacks this privilege **neither user can switch back**.

- C4b (Owner) and C4c (Initiator) check both outcomes. Without the privilege, both pickers explain the restriction, the API rejects the change, and the next run still uses the service account. With the privilege, the creator can switch back and the next run uses the selected identity.
- Follow-up when Security supports scoped unbinding: the original creator with edit access should be able to remove the binding without `manage_security`. Change the blocked-creator assertions to verify successful removal and the identity of the next run. Keep the non-creator restrictions.

## Manual scenario cross-reference

The 43 numbered Datadog flows describe user behaviors, not a test count. The five T checks are browser variants. The tests exercise Kibana's product decisions, including the intentional differences below.

### A. Identity and ownership

- A1, A2 — [Creation](api/tests/access_and_history.spec.ts) and [first save](ui/parallel_tests/access_and_run_as.spec.ts). The creator becomes the owner. A2 uses a scoped API key, not the browser session, and verifies the key user's profile on an Initiator workflow.
- A3, T13 — [Update](api/tests/access_and_history.spec.ts) accepts a description but ignores an attempted ownership change by the creator or an admin. The [sharing panel and list menu](ui/parallel_tests/run_as_transitions.spec.ts) have no transfer action.
- A4 — [Before admission](api/tests/continuations.spec.ts), the owner loses Workflows access. The executor keeps their grant but gets a 403 and no run. Restoring access lets the executor start a new Owner run.

### B. Access

- B1 — [Private by default](api/tests/run_as.spec.ts); the creator can [explicitly share on first save](ui/parallel_tests/access_and_run_as.spec.ts) without changing the next workflow's default.
- B2, B3 — [Viewer, Executor and Editor](api/tests/access_and_history.spec.ts). Only the latter two can run, and only with the space execute privilege. A grant alone never gives Manage. The [browser](ui/parallel_tests/run_as_transitions.spec.ts) checks the corresponding controls.
- B4 — [Admin read and management](#b4-managing-access-to-a-private-workflow), with a separate grant required to run or edit.
- B5 — [Queue](api/tests/continuations.spec.ts). Remove the runner's access while queued; no work runs under the owner's identity when the slot opens.
- B6, T2, T8 — [Non-creator view](ui/parallel_tests/access_and_run_as.spec.ts). Check the header, both disabled modes and the named creator tooltip in both pickers. The sharing warning is for the owner granting access, not a confirmation on every editor save.

### C. Selecting Run as

- C1, C8 — [Change modes](api/tests/access_and_history.spec.ts). The next run changes identity immediately; prior executions retain theirs.
- C2, C3, C5 — [Initiator to Owner](api/tests/run_as.spec.ts) and [Owner to Initiator or unset](api/tests/access_and_history.spec.ts) are creator-only. Ordinary YAML saves that preserve the mode are allowed.
- C4a–c, C6 — [Binding](api/tests/service_account_switch.spec.ts) and [unbinding in the browser](ui/parallel_tests/service_account_switch.spec.ts). An admin can bind but cannot select Owner or Initiator for someone else's workflow. See [the current unbind limitation](#c4-returning-from-a-service-account).
- C7 — [Access panel and YAML picker](ui/parallel_tests/run_as_transitions.spec.ts) edit the same mode. [Access-only saves](ui/parallel_tests/access_and_run_as.spec.ts) do not rewrite YAML.
- C9 — [Blank UI template](ui/parallel_tests/access_and_run_as.spec.ts) proposes Owner. [API YAML](api/tests/run_as.spec.ts) without a mode stays legacy.

### D. Starting a run

- D1–D3, D10 — [Manual runs](api/tests/run_as.spec.ts) as creator or editor and [private Executor runs](api/tests/access_and_history.spec.ts). Compare the starter with the user seen by the step.
- D4 — [API-key starts](api/tests/access_and_history.spec.ts) identify the key user as starter in both modes. Only Initiator executes as that user.
- D5, D6 — [Schedules, alerts and case events](api/tests/triggers.spec.ts) dispatch real Owner executions. Initiator is rejected at save time, not silently ignored. [Unsaved trigger changes](ui/parallel_tests/run_as_transitions.spec.ts) also update the picker.
- D7 — **Kibana Cases only.** A different person [creates a case](api/tests/triggers.spec.ts), which fires an event as the workflow owner. It does not forward an external user's identity. Slack and Datadog App Builder have no equivalent authenticated trigger here.
- D8 — [Child workflows](api/tests/continuations.spec.ts). The parent's effective user must have access to the child. The child's own mode determines whose permissions execute its steps.
- D9, T12 — [Saved, draft and step tests](api/tests/lifecycle.spec.ts). The [browser](ui/parallel_tests/run_as_transitions.spec.ts) submits both rejected actions and checks that neither the saved version nor history changes.

### E. During a run

- E1 — [Approval](api/tests/continuations.spec.ts) records the third user who responded without replacing the starter or the effective identity.
- E2 — [Loss of owner access](api/tests/continuations.spec.ts). Approval is rejected, stays pending and can be retried after restoration. A timed wait instead fails on wake-up before the next step.

### F–H. Editing, copying and lifecycle

- F1 — [Another editor changes steps](api/tests/run_as.spec.ts); the original owner remains the execution identity.
- F2 — [Connector delegation](api/tests/lifecycle.spec.ts). The editor cannot execute the test connector directly. Kibana allows metadata, unrelated steps and reuse of the connector in a shared Owner workflow. This differs from Datadog's save-time check.
- F3, H1, H2 — [Disable, enable and run from the list](ui/parallel_tests/run_as_transitions.spec.ts). [API lifecycle](api/tests/lifecycle.spec.ts) checks saved tests while disabled, soft deletion and private purge restrictions.
- G1, T20 — [Clone and import through the UI](ui/parallel_tests/run_as_transitions.spec.ts) give the caller a private Owner copy. [API copies](api/tests/lifecycle.spec.ts) execute as that caller.
- G2 — [Owner export](api/tests/lifecycle.spec.ts) and [service account export](api/tests/service_account_switch.spec.ts) contain only ID and YAML, including the mode or account ID but no person, grant or credential.

### I–J. Attribution and service accounts

- I1 — [Step templates](api/tests/run_as.spec.ts) render the starter, trigger, mode and effective user. Compare with Elasticsearch's answer.
- I2 — [Elasticsearch audit](api/tests/audit.spec.ts) attributes a document read to the owner's API key while execution history identifies the runner.
- I3 — [History filters](api/tests/access_and_history.spec.ts) and [browser list and detail](ui/parallel_tests/run_as_transitions.spec.ts) retain the original identity after a mode change.
- J1, J2 — [Service accounts](api/tests/service_account_switch.spec.ts). An editor cannot bind the account or read a disposable document as Initiator. After an authorized user binds the account, the same editor can run the workflow and the read succeeds.

Additional Kibana checks: [K1 draft handling](ui/parallel_tests/access_and_run_as.spec.ts), [K2 stale combined saves](api/tests/access_and_history.spec.ts), [K3 stale activation](api/tests/continuations.spec.ts). This suite does not test Serverless/UIAM, deactivating a user, removing individual Elasticsearch index privileges from an owner, or restoring a deleted workflow.
