# Remotable: before vs. after

## `'use worker'` — one registration instead of two

**Workflows** marks its [registration helper](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L25-L35) once so the worker build can discover steps:

```ts
export function defineWorkerSteps(registry) {
  'use worker';
  // ...
}
```

**Step author:** same `cases.setTitle` handler. The [shared Cases adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53) replaces the [per-step class](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/set_title_step.ts#L17-L22).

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

## `'use coordinator'` — expose a client operation once, reuse it across steps

**Cases** declares [what runs on the coordinator](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L8-L25). The [shared provider](../../core/packages/remote/common/src/coordinator_directives.ts) builds both sides of the RPC.

```diff
- // Worker proxy
- bulkUpdate: (...args) => restoreCasesErrorName(api.caseBulkUpdate(scopeId, args)),
-
- // Coordinator method
- caseBulkUpdate(scopeId, args) {
-   return this.#call(scopeId, 'cases.bulkUpdate', args, (client) =>
-     client.cases.bulkUpdate(...args)
-   );
- }
+ // client_operations_source.ts
+ 'use coordinator';
+ export const cases = {
+   bulkUpdate: (client, ...args) => client.cases.bulkUpdate(...args),
+ };
+
+ // client_operations_provider.ts — still explicit
+ bulkUpdate: 'caseBulkUpdate',
```
