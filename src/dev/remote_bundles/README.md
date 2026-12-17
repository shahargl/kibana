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

Borrowing Next.js's `'use client'` / `'use server'` model lets us **pay the remoting complexity once at the boundary instead of on every step**: the platform/product team declares what runs in workers, the plugin owner declares which APIs stay on the coordinator, and contributors write ordinary TypeScript that works the same locally and remotely — with no second registration to drift out of sync.

| Role | Owns | Writes |
| --- | --- | --- |
| **Workflows team** | How steps execute in workers | `'use worker'` once on [`defineWorkerSteps`](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L180-L185) |
| **Cases team (plugin owner)** | What APIs cross the boundary | `'use coordinator'` on [`client_operations_source.ts`](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L8-L37) + [one shared adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L34-L72) |
| **Step contributor (N+1 step)** | Step business logic | Normal step + **one typed ES import**. No wrappers, no directives, no `server/remote/` edits. |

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

We added a brand-new step ([`mark_reviewed.ts`](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/mark_reviewed.ts)) using the existing `bulkUpdate` operation. The entire registration in [`workflows/registry.ts`](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L52-L95) is a normal typed ES import — no `modulePath`, no `exportName`, no duplicated `stepType` string:

```ts
// AFTER: plain TypeScript — shared by BOTH local execution and the worker bundle
import { markReviewedStepDefinition } from './steps/mark_reviewed';

export const casesStepRegistry = defineWorkerSteps({
  kind: WorkflowStepKind,
  adapter: createCasesWorker,
  steps: [
    getCaseStepDefinition,
    markReviewedStepDefinition,
    // ...all 34 Cases steps, including conditional/deferred ones:
    { factory: setExtendedFieldsStepDefinition, flag: 'templates' },
    { factory: createCaseFromTemplateStepDefinition, options: ['templates'] },
    { factory: addAttachmentsWorkerStepDefinition, flag: 'attachments', localRegistration: 'deferred' },
  ],
});
```

- **Zero files touched under `server/remote/`.**
- **All 33 Cases step wrapper files were deleted (0 custom wrappers remain)** — including `addAttachments` (coordinator keeps deferred schema setup via `localRegistration: 'deferred'`, worker runs the handler through the shared adapter) and `createCaseFromTemplate` (runtime `options: ['templates']` flag passed by the shared adapter).
- Full IDE support (autocomplete, go-to-definition, safe rename) — the bundler statically extracts module paths, export names, and `stepType` IDs from the TypeScript AST.
- Same pattern verified on a second plugin ([`alerting_v2`](../../../x-pack/platform/plugins/shared/alerting_v2/server/lib/workflow_extensions/registry.ts)).

### B. Workflows team (one-time): `'use worker'` so one list feeds local + worker

Workflows marks its registration helper once; the bundler discovers steps from it and Cases's single [`createCasesWorker`](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L34-L72) adapter wraps any step factory on demand:

```ts
// workflows_extensions — written once by Workflows
export function defineWorkerSteps(registry) {
  'use worker';
  // ...
}
```

### C. Cases team (only when a new API is needed): `'use coordinator'`

```ts
// BEFORE: handwritten worker proxy + coordinator method + token interface + bindings map
// worker:      bulkUpdate: (...args) => restoreCasesErrorName(api.caseBulkUpdate(scopeId, args))
// coordinator: caseBulkUpdate(scopeId, args) { return this.#call(scopeId, ..., (c) => c.cases.bulkUpdate(...args)); }

// AFTER: declare the allowed operation ONCE — no separate bindings map or provider file
// client_operations_source.ts
'use coordinator';
export const cases = {
  bulkUpdate: (client, ...args) => client.cases.bulkUpdate(...args),
};
```

- [`coordinatorFromSource`](../../core/packages/remote/common/src/coordinator_directives.ts) derives both coordinator RPC handlers and worker client proxies directly from `client_operations_source.ts` (no separate `client_operations_provider.ts` / `bindings` map).
- During worker bundling, the [`use-coordinator-transform`](build.ts#L266) esbuild plugin ([`transformCoordinatorForWorker`](coordinator_directives.ts#L193)) strips coordinator implementations and coordinator-only imports out of `'use coordinator'` modules, emitting lightweight wire metadata (for grouped clients) or direct RPC stubs (for standalone `export async function` calls via worker-side `AsyncLocalStorage` scope propagation).

### D. Build-time worker boundary diagnostics

If a worker step accidentally pulls in a coordinator-only module (like `SavedObjectsClient`, `ElasticsearchService`, or a coordinator-only package), bundling fails with the exact per-step import chain and fix hint ([`formatBoundaryViolations`](build.ts#L46)):

```text
Worker bundle boundary violation(s):

- cases.setTitle imports coordinator-only core server internal service "src/core/packages/saved-objects/server-internal/src/service/saved_objects_client.ts":
    x-pack/platform/plugins/shared/cases/server/workflows/steps/simple_steps.ts
    -> x-pack/platform/plugins/shared/cases/server/client/index.ts
    -> src/core/packages/saved-objects/server-internal/src/service/saved_objects_client.ts
  Fix: Move this call into a 'use coordinator' module and invoke it through the coordinator RPC boundary instead.
```

---

## 4. What's still open for productionizing

- **Standalone `'use coordinator'` functions in real plugins:** the bundler transform (`transformCoordinatorForWorker`) and worker-side `AsyncLocalStorage` runtime (`runWithCoordinatorScope` / `invokeCoordinatorFunction` / `bindCoordinatorFunctions`) are built and tested over real `MessageChannel` RPC, so plugins without a large existing client facade can expose plain `async function`s without writing a client proxy or DI token at all.
- **Compiler integration:** currently runs via the standalone `src/dev/remote_bundles/cli.ts` bundler; moving discovery and transforms into Kibana's build/optimizer pipeline would make worker compilation automatic during dev and release builds.

**North star:** remotability should be a property of *how* code is executed, not a separate programming model every Kibana developer has to learn — and removing it shouldn't require rewriting business logic.

---

[Phase 2 deep dive (`PHASE_2.md`)](./PHASE_2.md) · [Live tests, timings & reproduction](./compare/README.md)
