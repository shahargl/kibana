# `@remotable` DX PoC: Directives over Wrappers

Builds on [PR #309820](https://github.com/elastic/kibana/pull/309820) (same worker runtime and scheduling, different developer-facing API).

---

## 1. Current PoC — why it's a DX problem

In the original PoC, **every step contributor has to think about local vs. remote execution**:

1. **Every step is written and registered twice.** Adding a step like `cases.setTitle` means registering it locally, then also writing a [worker wrapper class](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/set_title_step.ts#L17-L22) and registering it again in [`remote/index.ts`](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/index.ts#L124-L129). Cases ended up with **33 near-identical wrapper files**.
2. **Every coordinator client call is hand-wired in 3 places.** Exposing `cases.bulkUpdate` to workers requires a typed token interface, a [coordinator method](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/client_operations.ts#L119-L125), and a [worker proxy](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/create_workflow_client.ts#L36).

```ts
// BEFORE: required on top of your normal step + local registration

// 1. remote/set_title_step.ts (repeated 33x, once per step)
export class SetTitleStep implements RemoteWorkflowStep {
  constructor(@inject(CasesClientOperationsToken) private readonly api: CasesClientOperationsApi) {}
  async run(...args) {
    return runCasesStep(this.api, setTitleStepDefinition, ...args);
  }
}

// 2. remote/index.ts (second registration — easy to forget)
{
  kind: WorkflowStepKind,
  stepType: 'cases.setTitle',
  modulePath: require.resolve('./set_title_step'),
  exportName: 'SetTitleStep',
}
```

---

## 2. The idea — Next.js-style directives (`'use worker'` / `'use coordinator'`)

Most Kibana developers just want to build a feature (like adding a workflow step) without learning worker threads, remote manifests, DI tokens, or RPC wiring. Borrowing Next.js's `'use client'` / `'use server'` model lets us **pay the remoting complexity once at the boundary instead of on every step**: the platform/product team declares what runs in workers, the plugin owner declares which APIs stay on the coordinator, and step contributors write ordinary code that works the same locally and remotely — with no second registration to drift out of sync.

| Role | Owns | Writes |
| --- | --- | --- |
| **Workflows team** | How steps execute in workers | `'use worker'` once on [`defineWorkerSteps`](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L25-L36) |
| **Cases team (plugin owner)** | What APIs cross the boundary | `'use coordinator'` on [`client_operations_source.ts`](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L8-L25) + [one shared adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53) |
| **Step contributor (N+1 step)** | Step business logic | Normal step + **one registration**. No wrappers, no directives, no `server/remote/` edits. |

---

## 3. How it looks in practice

These are **three separate user stories** owned by different teams at very different frequencies: everyday step contributors adding a step (**A**), the Workflows team setting up the extension point once (**B**), and the Cases team occasionally exposing a new client API (**C**).

### A. Step contributor (everyday): adding the next step (`cases.markReviewed`)

We added a brand-new step ([`mark_reviewed.ts`](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/mark_reviewed.ts)) using the existing `bulkUpdate` operation. The entire registration in [`workflows/registry.ts`](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L24-L28):

```ts
// AFTER: single registration used by BOTH local execution and the worker bundle
{
  stepType: 'cases.markReviewed',
  modulePath: require.resolve('./steps/mark_reviewed'),
  exportName: 'markReviewedStepDefinition',
}
```

- **Zero files touched under `server/remote/`.**
- Across Cases, **31 of 33 step wrappers were deleted** (2 exceptions remain: `addAttachments` and `createCaseFromTemplate`, which don't fit the uniform `factory(getClient)` signature).
- Same pattern verified on a second plugin (`alerting_v2`).

### B. Workflows team (one-time): `'use worker'` so one list feeds local + worker

Workflows marks its registration helper once; the bundler discovers steps from it and Cases's single [`createCasesWorker`](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53) adapter wraps any step factory on demand:

```ts
// workflows_extensions — written once by Workflows
export function defineWorkerSteps(registry) {
  'use worker';
  // ...
}
```

### C. Cases team (only when a new API is needed): `'use coordinator'`

```ts
// BEFORE: handwritten worker proxy + coordinator method + token interface
// worker:      bulkUpdate: (...args) => restoreCasesErrorName(api.caseBulkUpdate(scopeId, args))
// coordinator: caseBulkUpdate(scopeId, args) { return this.#call(scopeId, ..., (c) => c.cases.bulkUpdate(...args)); }

// AFTER: declare the allowed operation once; shared provider wires both sides of the RPC
// client_operations_source.ts
'use coordinator';
export const cases = {
  bulkUpdate: (client, ...args) => client.cases.bulkUpdate(...args),
};

// client_operations_provider.ts (explicit RPC name mapping)
export const bindings = { cases: { bulkUpdate: 'caseBulkUpdate' } } as const;
```

---

### Where we should push DX next (not built yet)

This PoC proves the responsibility split, **not** the final ergonomics — most of today's savings come from a shared adapter + single registry, and `modulePath`/`exportName` strings are a regression from normal TypeScript imports.

Next step if we invest in compiler support:
1. Keep normal typed registration (`registerStep(setTitleStepDefinition)`) — compiler derives worker entries automatically.
2. Turn `'use coordinator'` exports into RPC calls directly — no separate `bindings` map or plugin adapter.
3. Fail at build time with a clear import chain when a worker imports something coordinator-only.

---

[Full diff vs. original PoC](https://github.com/shahargl/kibana/commit/1ec341cad1b6227a7d4f69c839fa32ea4bbbe3ca) · [Live tests, timings & reproduction](./compare/README.md)
