# Remotable: before vs. after

## 1. Adding the next step (N+1)

**Before:** write the step, register it locally, write a worker class, register that class in the remote manifest.

**After:** write the step and register it once.

We added [`cases.markReviewed`](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/mark_reviewed.ts) using the existing `bulkUpdate` operation.
This was the [entire registration](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L24-L28):

```ts
{
  stepType: 'cases.markReviewed',
  modulePath: require.resolve('./steps/mark_reviewed'),
  exportName: 'markReviewedStepDefinition',
}
```

**No edits under `server/remote/`. No directives in the step.**

## 2. `'use worker'` — how one registration serves both paths

**Workflows** marks its [registration helper](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L25-L35) once so the worker build can discover steps:

```ts
export function defineWorkerSteps(registry) {
  'use worker';
  // ...
}
```

**Cases** replaced 31 handwritten worker classes with [one shared adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53).
Here's what changed for [`cases.setTitle`](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/set_title_step.ts#L17-L22). The handler stayed the same.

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

## 3. `'use coordinator'` — what if the step needs a new client operation?

**Cases** declares the [operation](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L8-L25) and its [RPC name](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_provider.ts#L17) once. The [shared provider](../../core/packages/remote/common/src/coordinator_directives.ts) builds both sides of the RPC.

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
