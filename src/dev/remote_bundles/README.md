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

Most Kibana developers just want to build a feature (like adding a workflow step) without learning worker threads, remote manifests, DI tokens, or RPC wiring.

Borrowing Next.js's `'use client'` / `'use server'` model lets us **pay the remoting complexity once at the boundary instead of on every step**: the platform/product team declares what runs in workers, the plugin owner declares which APIs stay on the coordinator, and contributors write ordinary code that works the same locally and remotely — with no second registration to drift out of sync.

| Role | Owns | Writes |
| --- | --- | --- |
| **Workflows team** | How steps execute in workers | `'use worker'` once on [`defineWorkerSteps`](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L25-L36) |
| **Cases team (plugin owner)** | What APIs cross the boundary | `'use coordinator'` on [`client_operations_source.ts`](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L8-L25) + [one shared adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53) |
| **Step contributor (N+1 step)** | Step business logic | Normal step + **one registration**. No wrappers, no directives, no `server/remote/` edits. |

### Beyond Workflows — where else `'use worker'` applies

Workflows is just the first example. The same pattern works for **any Kibana extension point where a framework executes plugin-contributed handlers off the main event loop**:

- **Alerting rule types** — Alerting marks rule-type registration once; Security and Observability rule authors don't write worker wrappers.
- **Actions / Connectors** — Actions marks connector executors once; individual connector plugins register normally.
- **Task Manager background tasks** — plugins offload heavy or periodic task handlers without maintaining separate remote manifests.
- **Reporting & AI/Agent tools** — CPU-heavy or long-running handlers (report generation, data transforms, tool executors) contributed across solutions.

---

## 3. How it looks in practice

These are **three separate user stories**, owned by different teams and happening at very different frequencies:

- **Story A (everyday — any step contributor):** adding a new workflow step using existing capabilities.
- **Story B (one-time — Workflows team):** marking the step registration API as worker-capable.
- **Story C (occasionally — Cases team):** exposing a new Cases client API to workers.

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

## 4. How we can improve DX further (not built yet)

This PoC proves the responsibility split, **not** the final ergonomics. Most of today's savings come from a shared adapter and a single registry — which means we haven't yet unlocked what real compiler-driven directives could give us.

Four concrete upgrades for the next iteration:

### 1. Bring back normal TypeScript registration

Today's `modulePath` + `exportName` strings are a DX regression — you lose autocomplete, go-to-definition, and safe rename refactoring. The compiler should derive worker entries directly from normal registrations:

```ts
// TARGET: plain TypeScript — compiler discovers & bundles it automatically
registerStep(setTitleStepDefinition);
```

### 2. Turn `'use coordinator'` functions directly into RPC calls

Instead of maintaining a separate `bindings` map, DI tokens, and a plugin-specific adapter, a plugin owner should expose a typed function once and let workers import and call it normally (with execution scope / auth propagated automatically):

```ts
// cases/server/remote/operations.ts
'use coordinator';

export async function updateCase(input: UpdateCaseInput) {
  const client = await getScopedCasesClient();
  return client.cases.bulkUpdate(input);
}

// Worker step simply imports and calls it — compiler generates the RPC boundary
await updateCase(input);
```

### 3. Eliminate the remaining special-case wrappers

Steps like `addAttachments` (deferred schema setup using another plugin's registry) and `createCaseFromTemplate` (runtime feature flag) needed custom wrappers only because our adapter assumed a single `factory(getClient)` signature.

Separating **coordinator-side registration/schema setup** from **worker-side handler execution** removes the need for custom wrappers even when steps have complex plugin dependencies.

### 4. Actionable build-time boundary errors

Instead of failing at runtime when a worker accidentally pulls in a coordinator-only dependency, fail at build time with the exact import chain:

```text
cases.setTitle → getCasesClient → SavedObjectsClient
Error: SavedObjectsClient cannot be bundled into a worker.
Expose the needed operation from a 'use coordinator' module instead.
```

**North star:** remotability should be a property of *how* code is executed, not a separate programming model every Kibana developer has to learn — and removing it shouldn't require rewriting business logic.

---

[Full diff vs. original PoC](https://github.com/shahargl/kibana/commit/1ec341cad1b6227a7d4f69c839fa32ea4bbbe3ca) · [Live tests, timings & reproduction](./compare/README.md)
