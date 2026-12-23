# Run as — Scout results, 14 December 2026

**42 passed · 3 failed · 45 tests** on local stateful Kibana, classic deployment, `run_as` configuration, one worker.

- **API:** 38 passed, 2 failed, 0 skipped, 0 flaky. Started 15:11 UTC+2, duration 4m 52s. [Playwright report](api/.scout/reports/index.html) · [JSON results](api/.scout/reports/test-results.json#L1983)
- **UI:** 4 passed, 1 failed. Ran around 15:00 UTC+2, duration 55.6s. [Five UI results](#editor-and-access-panel) · [Failure screenshot](ui/.scout/test-artifacts/access_and_run_as-Access-a-aef9a--can-open-access-management-local/test-failed-1.png)

## What needs a decision or fix

1. **B4 — An administrator can manage access through the API but cannot open the panel.** The API returned `manage: true`, `edit: false`, `execute: false`. The editor correctly showed a read-only workflow, but **Access and Run as** stayed disabled for the full 10-second assertion. The [header](../../public/pages/workflow_detail/ui/workflow_detail_header.tsx#L543) gates the panel on saving the workflow. Access management should be available independently of editing the definition. [UI evidence](ui/.scout/test-artifacts/access_and_run_as-Access-a-aef9a--can-open-access-management-local/error-context.md)
2. **C4b and C4c — The creator is offered a mode the server won't save.** An editor with bind permission switched to a service account. Another user successfully ran the workflow as that account. The original creator then saw `allowed: true` for the original mode, but both saves returned **403**: `Modifying a service-account workflow requires manage_security.` The [binding service](../../server/services/workflow_service_account_binding.ts#L20) applies this check when removing a binding too. Decide whether the creator may unbind without that privilege. The picker and save operation need to enforce the same rule. [Owner failure](api/.scout/test-artifacts/service_account_switch-Run-37e9e-he-creator-returns-to-owner-local/error-context.md) · [Initiator failure](api/.scout/test-artifacts/service_account_switch-Run-2b0a1-reator-returns-to-initiator-local/error-context.md)

**Manual lab correction, not a product failure:** RA 23 has no `concurrency.key`, so two starts can both run. The passing B5 test gives both starts the same explicit key and confirms that the second is queued before removing the grant. This report does not change the manual workflow.

## How to read the results

Each numbered item is one Scout test. Scenario codes refer to the [manual coverage map](README.md#manual-scenario-cross-reference); several tests can cover one scenario. A passing item describes the observed behavior that matched the expectation. For a negative test, a rejected save or failed workflow can be the expected result.

**Run** opens the individual Playwright result in the local HTML report. **Record** points to that test in the JSON file if your editor does not open HTML fragments. **Spec** opens the test source. These are Scout results, not links to live Kibana executions: the suite removed its temporary workflows and shut down the stack. A later Scout run may replace `.scout` artifacts. The results below are a dated snapshot.

### Sharing and history

**11 passed.** [Source](api/tests/access_and_history.spec.ts)

1. **PASS · A2 — Create as a different caller.** The API caller became the private workflow's owner. Elasticsearch returned that caller's username on execution. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-328e456250ffc1fd191f) · [Record](api/.scout/reports/test-results.json#L185) · [Spec](api/tests/access_and_history.spec.ts#L23)
2. **PASS · B2/B3 — Viewer grant.** The viewer could read but had no execute, edit or manage permission. Removing the grant made the workflow return 404. YAML and version stayed unchanged. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-aec2f97e4975833774ce) · [Record](api/.scout/reports/test-results.json#L268) · [Spec](api/tests/access_and_history.spec.ts#L44)
3. **PASS · B2/B3 — Executor grant.** The executor could read and execute, not edit or manage. Removing the grant restored 404 without changing YAML or version. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-54d939a1cf88cc03272a) · [Record](api/.scout/reports/test-results.json#L304) · [Spec](api/tests/access_and_history.spec.ts#L44)
4. **PASS · B2/B3 — Editor grant.** The editor could read, execute and edit, not manage access. Removing the grant restored 404 without changing YAML or version. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-6777532bb4d6ed08f89c) · [Record](api/.scout/reports/test-results.json#L340) · [Spec](api/tests/access_and_history.spec.ts#L44)
5. **PASS · D2 — Private executor starts Owner.** The executor was recorded as starter. Both the effective identity and the Elasticsearch step identified the creator. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-f5445f4cc33b42fb8384) · [Record](api/.scout/reports/test-results.json#L376) · [Spec](api/tests/access_and_history.spec.ts#L85)
6. **PASS · D2 — Private editor starts Owner.** The editor started the run, but Elasticsearch executed the step as the creator. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-f12d0ff3b1e8e13d64d5) · [Record](api/.scout/reports/test-results.json#L412) · [Spec](api/tests/access_and_history.spec.ts#L85)
7. **PASS · B4/C6 — Admin permissions.** The admin initially had read and manage only. After an explicit Editor grant, edit and execute became available, but Owner and Initiator remained creator-only. Compare UI test 44. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-485bd50332f953565f16) · [Record](api/.scout/reports/test-results.json#L448) · [Spec](api/tests/access_and_history.spec.ts#L103)
8. **PASS · K2 — Stale combined save.** After another tab saved, the stale description and public visibility change returned 409. The newer description and private grants survived together. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-166f7d25bdfa22669a8f) · [Record](api/.scout/reports/test-results.json#L488) · [Spec](api/tests/access_and_history.spec.ts#L122)
9. **PASS · C3 — Editor selects Initiator.** A non-creator's attempt to change Owner to Initiator returned 403. The saved YAML and version did not change. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-852fb3bca3aa6a235859) · [Record](api/.scout/reports/test-results.json#L524) · [Spec](api/tests/access_and_history.spec.ts#L151)
10. **PASS · C3 — Editor removes Owner.** Omitting the existing mode also returned 403 and left the saved definition unchanged. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-9991c8bf1672995de221) · [Record](api/.scout/reports/test-results.json#L560) · [Spec](api/tests/access_and_history.spec.ts#L151)
11. **PASS · C1/C8/I3 — Switch modes and query history.** Initiator → Owner defaulted to private. After explicit sharing and a switch back, the same starter ran as caller → creator → caller. History filters returned the original identities and modes, not the current setting. [Run](api/.scout/reports/index.html#?testId=86b69ae9fec96ecfcbd3-bda395a7078187c27cb7) · [Record](api/.scout/reports/test-results.json#L596) · [Spec](api/tests/access_and_history.spec.ts#L168)

### Children, approvals and queued runs

**7 passed.** [Source](api/tests/continuations.spec.ts)

12. **PASS · D8a — Owner parent → private Initiator child.** The parent retained the editor as starter. The child ran as the parent's effective user, the creator. [Run](api/.scout/reports/index.html#?testId=306ac97a4e4f9e6d96a7-5fe6ea8fcc24ba76f967) · [Record](api/.scout/reports/test-results.json#L649) · [Spec](api/tests/continuations.spec.ts#L45)
13. **PASS · E1b — Third party approves Initiator.** Both Elasticsearch steps ran as the original starter. Approval did not replace the starter or effective identity. [Run](api/.scout/reports/index.html#?testId=306ac97a4e4f9e6d96a7-391e2174751254e1673d) · [Record](api/.scout/reports/test-results.json#L685) · [Spec](api/tests/continuations.spec.ts#L85)
14. **PASS · D8a — Owner parent → private Owner child.** Exactly one child ran. Parent and child both executed as the creator; the parent retained the original starter. [Run](api/.scout/reports/index.html#?testId=306ac97a4e4f9e6d96a7-e9531b3c03266e9b701e) · [Record](api/.scout/reports/test-results.json#L721) · [Spec](api/tests/continuations.spec.ts#L45)
15. **PASS · E1a — Third party approves Owner.** Both Elasticsearch steps returned the creator's username. The editor remained the starter, not the approver. [Run](api/.scout/reports/index.html#?testId=306ac97a4e4f9e6d96a7-e2ea0008f5432d48813e) · [Record](api/.scout/reports/test-results.json#L757) · [Spec](api/tests/continuations.spec.ts#L85)
16. **PASS · D8b — Initiator parent → private child.** The caller did not have child access. The parent failed at the child step and the child's history stayed empty. [Run](api/.scout/reports/index.html#?testId=306ac97a4e4f9e6d96a7-8477b4ba6fba34e6817a) · [Record](api/.scout/reports/test-results.json#L793) · [Spec](api/tests/continuations.spec.ts#L119)
17. **PASS · B5 — Remove an executor while queued.** The second run was confirmed queued before removal. Once the first run finished, the second failed before the Elasticsearch step. [Run](api/.scout/reports/index.html#?testId=306ac97a4e4f9e6d96a7-49475386b5cd63e13c67) · [Record](api/.scout/reports/test-results.json#L829) · [Spec](api/tests/continuations.spec.ts#L142)
18. **PASS · K3 — Restore identical Owner YAML.** Switching away and back invalidated the paused run even with byte-identical YAML. A fresh run completed as the creator. [Run](api/.scout/reports/index.html#?testId=306ac97a4e4f9e6d96a7-e04fe4f238ddca4b50d5) · [Record](api/.scout/reports/test-results.json#L865) · [Spec](api/tests/continuations.spec.ts#L178)

### Editing, testing and copies

**6 passed.** [Source](api/tests/lifecycle.spec.ts)

19. **PASS · F2 — Reuse a connector.** An editor saved a description and added a second reference to the local HTTP connector. Both calls completed and Elasticsearch reported the creator. [Run](api/.scout/reports/index.html#?testId=1f1785dee40219527314-abf23f01a02fc186ba15) · [Record](api/.scout/reports/test-results.json#L918) · [Spec](api/tests/lifecycle.spec.ts#L49)
20. **PASS · D9/F3/H2 — Disable, Test, re-enable.** Normal Run returned 400 while disabled. Saved Test worked and was marked as a test. After re-enabling, normal Run worked. Both used the creator's identity. [Run](api/.scout/reports/index.html#?testId=1f1785dee40219527314-6111d01a238e3f25ec8d) · [Record](api/.scout/reports/test-results.json#L954) · [Spec](api/tests/lifecycle.spec.ts#L99)
21. **PASS · D9/T12 — Draft and single-step tests.** Both an unsaved Owner draft and an individual step test returned 400. The original YAML remained at version 1. [Run](api/.scout/reports/index.html#?testId=1f1785dee40219527314-23d4352698a19855a532) · [Record](api/.scout/reports/test-results.json#L990) · [Spec](api/tests/lifecycle.spec.ts#L136)
22. **PASS · G1a/T20 — Clone.** Cloning a public Owner workflow created a new private ID owned by the caller. The copy ran as that caller and the original stayed unchanged. [Run](api/.scout/reports/index.html#?testId=1f1785dee40219527314-066ada8e001ee1314917) · [Record](api/.scout/reports/test-results.json#L1026) · [Spec](api/tests/lifecycle.spec.ts#L158)
23. **PASS · G1b/G2 — Export and import.** The export entry contained only ID and YAML. Importing with a new ID preserved Owner mode but not the grants. The importer owned and ran the private copy. [Run](api/.scout/reports/index.html#?testId=1f1785dee40219527314-955ebf5f806fc02f36d6) · [Record](api/.scout/reports/test-results.json#L1062) · [Spec](api/tests/lifecycle.spec.ts#L174)
24. **PASS · F3/H1 — Soft delete.** An editor deleted the workflow. Reading or starting it as the creator then returned 404. Restore was not exercised. [Run](api/.scout/reports/index.html#?testId=1f1785dee40219527314-79d2ed8cc7cfda8605f0) · [Record](api/.scout/reports/test-results.json#L1098) · [Spec](api/tests/lifecycle.spec.ts#L199)

### Creator, starter and execution identity

**8 passed.** [Source](api/tests/run_as.spec.ts)

25. **PASS · B1 — Owner defaults to private.** The creator could choose both user modes. An unrelated editor received 404 on both read and run. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-818892692d9d25eeaab7) · [Record](api/.scout/reports/test-results.json#L1151) · [Spec](api/tests/run_as.spec.ts#L27)
26. **PASS · A1/D2/D4/D10/I1 — Editor starts public Owner.** The last editor and starter were the editor, but the owner stayed the creator. The manual, non-test run reported the creator in the template, Elasticsearch output and history. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-e2c18ccf790c372cb8f8) · [Record](api/.scout/reports/test-results.json#L1187) · [Spec](api/tests/run_as.spec.ts#L46)
27. **PASS · A1/D3/D4/I1 — Editor starts public Initiator.** The same editor was both starter and effective user. The template, Elasticsearch output and history agreed. The creator did not change. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-0cfe421371f41e3b8fc4) · [Record](api/.scout/reports/test-results.json#L1223) · [Spec](api/tests/run_as.spec.ts#L46)
28. **PASS · C2/C5 — Ordinary save versus mode change.** An editor could resend Initiator with a description change but could not select Owner. A stale creator save returned 409 and did not undo the edit. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-60b6d4e9743c54124370) · [Record](api/.scout/reports/test-results.json#L1259) · [Spec](api/tests/run_as.spec.ts#L107)
29. **PASS · D5 — Initiator with a schedule.** Saving an unsupported schedule returned 400 with a schedule-specific message. The prior YAML and version survived. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-b14b472e964a6b27cbb5) · [Record](api/.scout/reports/test-results.json#L1295) · [Spec](api/tests/run_as.spec.ts#L150)
30. **PASS · C9 — Omit `run_as` on API creation.** The workflow stayed public, the YAML was unchanged and no mode was added. Compare the blank UI draft in test 41. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-4033e68c56d24d2dc308) · [Record](api/.scout/reports/test-results.json#L1331) · [Spec](api/tests/run_as.spec.ts#L167)
31. **PASS · D1/F1/I1 — Creator starts Owner after a step edit.** The creator ran the editor's new report step. Its output identified the creator as both starter and effective user, in Owner mode. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-d49750f7e48a918a223c) · [Record](api/.scout/reports/test-results.json#L1367) · [Spec](api/tests/run_as.spec.ts#L179)
32. **PASS · D3/F1/I1 — Creator starts Initiator after a step edit.** The report identified the creator as starter and effective user, in Initiator mode. The last editor did not become the run identity. [Run](api/.scout/reports/index.html#?testId=1d50e22b9b4bd6ba9309-570d8008e21c60495e5a) · [Record](api/.scout/reports/test-results.json#L1403) · [Spec](api/tests/run_as.spec.ts#L179)

### Service account transitions

**1 passed · 2 failed.** [Source](api/tests/service_account_switch.spec.ts)

33. **PASS · C4a/J1/J2 — Run an existing binding.** The editor lacked bind permission but could start the workflow. The editor was recorded as starter and Elasticsearch returned the service account ID. [Run](api/.scout/reports/index.html#?testId=ba65426efbf03e02f353-4dfe9b4dc198d1be349b) · [Record](api/.scout/reports/test-results.json#L1456) · [Spec](api/tests/service_account_switch.spec.ts#L36)
34. **FAIL · C4b — Owner → service account → Owner.** Expected the creator to restore Owner and run as the creator. Binding and delegated execution passed. Restoring Owner returned 403 despite `allowed: true`; the final run was not reached. [Run](api/.scout/reports/index.html#?testId=ba65426efbf03e02f353-35dc332c83585d5a4c6a) · [Record](api/.scout/reports/test-results.json#L1492) · [Spec](api/tests/service_account_switch.spec.ts#L57)
35. **FAIL · C4c — Initiator → service account → Initiator.** Expected the creator to restore Initiator and run as the caller. Binding and delegated execution passed. Restoring Initiator returned the same 403; the final run was not reached. [Run](api/.scout/reports/index.html#?testId=ba65426efbf03e02f353-04b1e89c55b035954bd0) · [Record](api/.scout/reports/test-results.json#L1586) · [Spec](api/tests/service_account_switch.spec.ts#L57)

### Scheduled, event and alert starts

**5 passed.** [Source](api/tests/triggers.spec.ts)

36. **PASS · D6a — Alert restrictions.** Initiator was unavailable for an alert workflow. Attempting the change returned 400 without changing the saved YAML or version. [Run](api/.scout/reports/index.html#?testId=ee8d87a20ef9aa3582bc-20433de56d5a07db6697) · [Record](api/.scout/reports/test-results.json#L1746) · [Spec](api/tests/triggers.spec.ts#L61)
37. **PASS · D6b — Case event restrictions.** Initiator was unavailable for `cases.caseCreated`. Attempting the change returned 400 and preserved the prior definition. [Run](api/.scout/reports/index.html#?testId=ee8d87a20ef9aa3582bc-1cdd3adc26d6985cefdd) · [Record](api/.scout/reports/test-results.json#L1817) · [Spec](api/tests/triggers.spec.ts#L61)
38. **PASS · D5 — Scheduled tick.** After an editor saved and enabled the workflow, a real scheduled run had no human starter. The effective identity and Elasticsearch output both identified the creator. [Run](api/.scout/reports/index.html#?testId=ee8d87a20ef9aa3582bc-358fec973f31a677cd6b) · [Record](api/.scout/reports/test-results.json#L1853) · [Spec](api/tests/triggers.spec.ts#L76)
39. **PASS · D6b/D7 — Case creation.** Creating a local case triggered `cases.caseCreated`, not a manual start. The run used the workflow creator's identity. [Run](api/.scout/reports/index.html#?testId=ee8d87a20ef9aa3582bc-368ce7339ad8bc8fb667) · [Record](api/.scout/reports/test-results.json#L1902) · [Spec](api/tests/triggers.spec.ts#L90)
40. **PASS · D6a — Alert rule.** A local rule matched a synthetic document and dispatched an alert run. The creator, not the last editor, was the effective user and the user returned by Elasticsearch. [Run](api/.scout/reports/index.html#?testId=ee8d87a20ef9aa3582bc-0c042c5022ff6785c93b) · [Record](api/.scout/reports/test-results.json#L1942) · [Spec](api/tests/triggers.spec.ts#L118)

### Editor and access panel

**4 passed · 1 failed.** The final five-test UI run used the Playwright line reporter with tracing off. The older two-test HTML report does not describe this run. The four passing tests have source links but no individual saved execution pages.

41. **PASS · B1/C9/K1 — Public on first save.** The blank Owner draft started private. Choosing Public showed the connector warning and saved a public Owner workflow at version 1. The next blank draft was private again. [Spec](ui/parallel_tests/access_and_run_as.spec.ts#L41)
42. **PASS · C7/T8 — Apply and Cancel.** Applying Owner preserved the unsaved name and inline YAML comment. Canceling a later Public selection kept the draft private and left the saved Initiator workflow public at version 1. [Spec](ui/parallel_tests/access_and_run_as.spec.ts#L73)
43. **PASS · B2 — Access-only save.** Switching from private to public enabled Save. The new visibility persisted without changing the YAML or incrementing the workflow version. [Spec](ui/parallel_tests/access_and_run_as.spec.ts#L117)
44. **FAIL · B4 — Manage without Edit.** Expected the admin to open the panel for a private workflow without being able to edit its steps. The API confirmed manage permission, but the button stayed disabled. The test never reached the panel. [Spec](ui/parallel_tests/access_and_run_as.spec.ts#L147) · [Failure details](ui/.scout/test-artifacts/access_and_run_as-Access-a-aef9a--can-open-access-management-local/error-context.md) · [Screenshot](ui/.scout/test-artifacts/access_and_run_as-Access-a-aef9a--can-open-access-management-local/test-failed-1.png)
45. **PASS · B6/T2 — Header and YAML picker agree.** A non-creator editor could inspect both controls. Both disabled Owner and Initiator and showed the creator's username. [Spec](ui/parallel_tests/access_and_run_as.spec.ts#L176)

## Not verified by these 45 tests

- **A3/T13, A4/E2, I2:** absence of ownership-transfer actions, loss of the creator's Workflows role before or during execution, and independent Elasticsearch audit evidence.
- **UI variants:** named-user search, autocomplete, tooltip wording, list actions and rendering history filters. API assertions cover the underlying behavior only where stated.
- **Other environments and paths:** API-key-specific attribution, Serverless/UIAM, external end-user triggers, third-party connectors and restoring a deleted workflow.

## Reproduce a failure

Follow the [single-worker setup](README.md#run-as-functional-checks). With the `run_as` stack running, run these commands one at a time from the repository root:

```sh
suite=x-pack/platform/plugins/shared/workflows_management/test/scout_run_as
node scripts/playwright test --config "$suite/api/playwright.config.ts" --project local --workers=1 --retries=0 --grep 'creator returns to'
node scripts/playwright test --config "$suite/ui/parallel.playwright.config.ts" --project local --workers=1 --retries=0 --trace=off --grep 'administrator with Manage'
```
