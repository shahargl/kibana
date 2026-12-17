# Adding a Cases step: before vs. after

Same `cases.setTitle` handler. Here's what you write **besides the handler**.

| [Before](https://github.com/elastic/kibana/pull/309820) | [After](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L104-L108) |
| --- | --- |
| Register the step locally | Register it once for local and worker execution |
| Write a [worker class](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/set_title_step.ts#L17-L22) | Reuse the [shared Cases adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53) |
| Register the class in the [remote manifest](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/index.ts#L124-L129) | No manifest edit |

```diff
- // workflows/registry.ts — local only
- setTitleStepDefinition,
-
- // remote/set_title_step.ts — wrapper (types omitted)
- class SetTitleStep {
-   async run(...args) {
-     return runCasesStep(this.api, setTitleStepDefinition, ...args);
-   }
- }
-
- // remote/index.ts — worker only
- {
-   kind: WorkflowStepKind,
-   stepType: 'cases.setTitle',
-   modulePath: require.resolve('./set_title_step'),
-   exportName: 'SetTitleStep',
- }
+ // workflows/registry.ts — local + worker
+ {
+   stepType: 'cases.setTitle',
+   modulePath: require.resolve('./steps/simple_steps'),
+   exportName: 'setTitleStepDefinition',
+ }
```

**Next step:** `cases.markReviewed` reused `bulkUpdate`. We added the [step](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/mark_reviewed.ts)
and [one registration](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L24-L28). **Zero edits under `server/remote/`.**

**New client operation?** Cases still adds a [handler](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L25)
and an [RPC name](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_provider.ts#L17) instead of writing both sides of the RPC.
