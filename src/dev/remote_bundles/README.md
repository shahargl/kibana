# Should step authors need to know where their code runs?

## 1. Current PoC: register the same step twice

In the [original PoC](https://github.com/elastic/kibana/pull/309820), registering `cases.setTitle` locally doesn't make it available in a worker.
Someone on the Cases team also has to write a [wrapper](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/set_title_step.ts#L17-L22) and [register it separately](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/index.ts#L124-L129).

```ts
// The wrapper just calls the existing step (simplified).
class SetTitleStep {
  async run(...args) {
    return runCasesStep(this.api, setTitleStepDefinition, ...args);
  }
}
```

For `setStatus`, repeat with `setStatusStepDefinition`. Forget the second registration and the step works locally but is missing from the worker.

## 2. Idea: borrow Next.js's `use client` / `use server` convention

Instead of teaching every step author how to wire up a worker, let the teams that own each side declare what runs where:

- **Workflows** puts `'use worker'` on its [registration helper](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L25-L35). The worker build reads the same list of steps as local execution.
- **Cases** puts `'use coordinator'` on its [client operations](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L8-L25). The worker can ask Kibana to update a case, while the actual Cases client stays in Kibana.

Cases still writes [one shared adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53). It replaced 31 per-step wrappers.

## 3. In practice: add `cases.markReviewed`

We wrote the [step](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/mark_reviewed.ts) using the existing `bulkUpdate` operation and [registered it once](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L24-L28):

```ts
{
  stepType: 'cases.markReviewed',
  modulePath: require.resolve('./steps/mark_reviewed'),
  exportName: 'markReviewedStepDefinition',
}
```

That same entry works locally and in the worker. **The step author wrote no wrapper, added no directives and touched no remote files.**
