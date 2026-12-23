# Run as — Scout results, 15 December 2026

**B4 follow-up:** The full run below predates the decision to leave administrator visibility to the ACL team. With Kibana's original read and manage permissions restored, [11 access API tests](api/.scout/acl_baseline/html/index.html) and [6 sharing UI tests](ui/.scout/acl_baseline/html/index.html) passed. The admin starts with read-only access and grants themselves Executor. [Watch B4](ui/.scout/walkthrough/B4.mp4) · [Read the script](ui/.scout/walkthrough/B4.md)

**62 passed, 0 failed, 0 skipped, 0 retries.** Local stateful Kibana, classic deployment, `run_as` configuration. One worker, one suite at a time.

- [20 UI tests](ui/.scout/2026_12_15/html/index.html) · [JSON](ui/.scout/2026_12_15/test-results.json) · 3m 09s
- [42 API tests](api/.scout/2026_12_15/html/index.html) · [JSON](api/.scout/2026_12_15/test-results.json) · 5m 07s

The [previous run](scout_results_2026_12_14.md) had 40 API and 5 UI tests. This run adds 15 UI and 2 API tests. The links below open individual Playwright results on the machine that ran Scout. The test workflows were cleaned up; they are not live Kibana links.

## What changed since the three failures

- **B4 (superseded prototype):** Bob is an administrator but isn't on Alice's private workflow. He can [manage access and grant himself Viewer](ui/.scout/2026_12_15/html/index.html#?testId=867405787bac66651ab9-de0ea9cba9937d182a6b) without first getting the definition. With [an explicit Editor grant](api/.scout/2026_12_15/html/index.html#?testId=86b69ae9fec96ecfcbd3-485bd50332f953565f16), he can run it as Alice but cannot select either user mode.
- **C4b/C4c, temporary limitation:** Bob binds a service account. Alice created the workflow but lacks `manage_security`. [Both pickers](ui/.scout/2026_12_15/html/index.html#?testId=ba65426efbf03e02f353-668422a8c308b16edff9) explain why she can't switch back. The API rejects [Owner](api/.scout/2026_12_15/html/index.html#?testId=ba65426efbf03e02f353-299bc9a367cf2d303aa4) and [Initiator](api/.scout/2026_12_15/html/index.html#?testId=ba65426efbf03e02f353-72475e3e91ab05ee8a44) without changing the saved YAML or version. The next run still uses the service account.
- **C4b/C4c, authorized creator:** A creator with `manage_security` can restore [Owner in the UI](ui/.scout/2026_12_15/html/index.html#?testId=ba65426efbf03e02f353-b7c446a44acb7975c3a0) or [Initiator in the UI](ui/.scout/2026_12_15/html/index.html#?testId=ba65426efbf03e02f353-9fe4f2831e6842da6981). The API tests verify Elasticsearch sees [the creator](api/.scout/2026_12_15/html/index.html#?testId=ba65426efbf03e02f353-ee9cfd4f409c46ed0007) or [the starter](api/.scout/2026_12_15/html/index.html#?testId=ba65426efbf03e02f353-7983977c823f930274dd) on the next run.

Passing C4 tests cover the current restriction. **Unbinding without `manage_security` is still pending Security support.** See [follow-up and acceptance criteria](README.md#c4-returning-from-a-service-account).

## Browser checks

- First save: [private Owner default](ui/.scout/2026_12_15/html/index.html#?testId=867405787bac66651ab9-fb32632f1254891e7fab) and [one-time public override](ui/.scout/2026_12_15/html/index.html#?testId=867405787bac66651ab9-eb77ed743bf66ce37dc7).
- Editor: [draft preservation and Cancel](ui/.scout/2026_12_15/html/index.html#?testId=867405787bac66651ab9-45f187c6ef73966a65f3), [ACL-only save](ui/.scout/2026_12_15/html/index.html#?testId=867405787bac66651ab9-204956bff7b9b5838fa7), [non-creator restrictions](ui/.scout/2026_12_15/html/index.html#?testId=867405787bac66651ab9-4d217395ee4762163f32).
- Mode changes: [entering Owner resets sharing](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-6e290e4ecf616e67d210), [YAML picker switches to Initiator and saves](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-499e4a1e19528c9cb100). The latter caught the Apply button falling outside the viewport.
- Ordinary edits preserve [explicit public sharing](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-cad874daeff8ac8d4788) and [legacy behavior](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-bf357f7120c15c1e6fad).
- Search for a named user, grant [Viewer](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-1469965d75a3d8936a5a), [Executor](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-0e1fb6b7cd6aa7751bde) or [Editor](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-227852be7cd73b97dab0), then check the controls as that user.
- Unsaved [schedule](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-3b17f838f1a7fc251df3), [case event](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-f5addb60b5cbc840d4ec) and [alert](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-108d4df33b2f8c65b3cd) triggers disable Initiator, explain why, and allow it again once removed.
- [Execution history](ui/.scout/2026_12_15/html/index.html#?testId=6e1c9346963fbf8acdbd-aab58627e0026c6ccbed) displays both identities after a mode change. The first run's detail still shows the original Owner.

## API coverage

- [11 access and history tests](api/tests/access_and_history.spec.ts): private roles, grants and removal, creator-only changes, stale saves and filtering by the identity used at execution.
- [7 continuation tests](api/tests/continuations.spec.ts): parent and child identities, approvals, queued execution after access removal and stale Owner activations.
- [6 lifecycle tests](api/tests/lifecycle.spec.ts): connectors, disabled workflows, draft versus saved tests, cloning, import/export and deletion.
- [8 Run as tests](api/tests/run_as.spec.ts): defaults, normal edits, real step identity for self and delegated runs, legacy creation and schedule validation.
- [5 service account tests](api/tests/service_account_switch.spec.ts): running an existing binding and switching back with and without permission.
- [5 trigger tests](api/tests/triggers.spec.ts): Initiator restrictions and actual scheduler, case and alert dispatch.

Still manual: creator role loss before or during a run, Elasticsearch audit comparison, ownership-transfer and list actions. See the [coverage map](README.md#manual-scenario-cross-reference) for other boundaries.
