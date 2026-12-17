# `@remotable` DX PoC — Phase 2: Compiler-Driven Ergonomics

Follows [Phase 1 (`README.md`)](./README.md) ([`7cb3400290c4`](https://github.com/shahargl/kibana/commit/7cb3400290c4)) and implements all four DX upgrades from its roadmap in [`34b5cd11f212`](https://github.com/shahargl/kibana/commit/34b5cd11f212).

---

## 1. Where Phase 1 still felt clunky

Phase 1 proved the responsibility split (`'use worker'` / `'use coordinator'`) and deleted 31 of 33 Cases wrappers, **but left four rough edges** where remoting still leaked into day-to-day code:

| Area | Original PoC (`dc977843cc76`) | Phase 1 (`7cb3400290c4`) | Phase 2 (`34b5cd11f212`) |
| --- | --- | --- | --- |
| **Step registration** | Separate wrapper class + `remote/index.ts` block | Single registry, but `require.resolve` + string `exportName` + duplicated `stepType` | Plain TypeScript ES imports; `stepType` & paths inferred statically from AST |
| **Cases custom wrappers** | 33 wrapper files | 2 left (`addAttachments`, `createCaseFromTemplate`) | **0 custom wrappers** — all 34 steps share `createCasesWorker` |
| **Coordinator RPC wiring** | Token + coordinator method + worker proxy per call | `'use coordinator'` source + separate `_provider.ts` `bindings` map | Single `'use coordinator'` file; bundler strips impls & supports direct async RPC functions |
| **Worker boundary errors** | Flat list of forbidden paths | Flat list of forbidden paths | Per-step import chain (`step → A → B → Forbidden`) + reason + fix hint |

---

## 2. The four upgrades shipped in Phase 2

### 1. Normal TypeScript step registration (no `modulePath` / `exportName` / `stepType` strings)

In Phase 1, registering a step meant giving up TypeScript type checking, go-to-definition, and safe rename refactoring.

```ts
// PHASE 1: stringly-typed descriptor
{
  stepType: 'cases.markReviewed',
  modulePath: require.resolve('./steps/mark_reviewed'),
  exportName: 'markReviewedStepDefinition',
}

// PHASE 2: plain ES import in cases/server/workflows/registry.ts
import { markReviewedStepDefinition } from './steps/mark_reviewed';

export const casesStepRegistry = defineWorkerSteps({
  kind: WorkflowStepKind,
  adapter: createCasesWorker,
  steps: [
    getCaseStepDefinition,
    markReviewedStepDefinition,
    // ...all 34 Cases steps
  ],
});
```

**How it works:**
- **Compile time (worker bundle):** [`collectWorkerBindingsFromAst`](worker_directives.ts#L329) reads the TypeScript AST of any `'use worker'` registry without executing plugin code. It resolves the ES imports for `adapter` and every step entry, and infers `stepType` by inspecting `createServerStepDefinition({ ...commonDef, id })` / `{ id, handler }` across local and imported spreads and ID constants.
- **Runtime (coordinator / Jest):** [`defineWorkerSteps`](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L180-L257) infers `Factory`, `Flag`, and `Option` types directly from `adapter` and invokes the real imported function references in `registerWorkerSteps` with zero `require()` calls.
- Verified across both [`cases/server/workflows/registry.ts`](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L52-L95) (34 steps) and [`alerting_v2/server/lib/workflow_extensions/registry.ts`](../../../x-pack/platform/plugins/shared/alerting_v2/server/lib/workflow_extensions/registry.ts#L13-L18) (1 step).

---

### 2. `'use coordinator'` bundler transform & eliminating the `bindings` map

In Phase 1, exposing a new client method still required updating a separate `client_operations_provider.ts` `bindings` map to assign wire names and keep worker bundles from pulling coordinator code.

```ts
// PHASE 1: two files (source + hand-maintained bindings map)
// client_operations_source.ts
'use coordinator';
export const cases = { bulkUpdate: (client, ...args) => client.cases.bulkUpdate(...args) };
// client_operations_provider.ts
export const bindings = { cases: { bulkUpdate: 'caseBulkUpdate' } } as const;

// PHASE 2: one file — client_operations_provider.ts is deleted
// client_operations_source.ts
'use coordinator';
export const cases = {
  bulkUpdate: (client, ...args) => client.cases.bulkUpdate(...args),
};
```

**How it works:**
- **Zero `bindings` boilerplate:** [`coordinatorFromSource`](../../core/packages/remote/common/src/coordinator_directives.ts#L135) derives both coordinator RPC handlers and worker proxies directly from `client_operations_source.ts` using deterministic `${group}__${method}` wire names (`cases__bulkUpdate`). It works identically against real handler functions on the coordinator and bundler-stripped string metadata inside packaged workers.
- **Bundler transform (`use-coordinator-transform`):** During worker bundling ([`build.ts`](build.ts#L266)), [`transformCoordinatorForWorker`](coordinator_directives.ts#L193) rewrites any `'use coordinator'` module before esbuild traces its imports — stripping all coordinator implementations and coordinator-only imports. In the packaged `workflows` bundle, `client_operations_source.ts` shrinks to **956 bytes and 0 imports**.
- **Direct standalone `'use coordinator'` functions:** The transform also supports top-level `export async function` / arrow exports, rewriting them into worker-side stubs that call [`invokeCoordinatorFunction`](../../core/packages/remote/common/src/coordinator_directives.ts#L173) over the active `AsyncLocalStorage` scope ([`runWithCoordinatorScope`](../../core/packages/remote/common/src/coordinator_directives.ts#L167)) bound on the coordinator via [`bindCoordinatorFunctions`](../../core/packages/remote/common/src/coordinator_directives.ts#L194).

```ts
// Supported directly by transformCoordinatorForWorker + AsyncLocalStorage scope:
// coordinator_ops.ts
'use coordinator';
import { secretDb } from './coordinator_only_db'; // stripped out of worker bundle
export async function renameItem(client: Client, id: string, title: string) {
  return client.rename(id, title);
}

// worker_step.ts — imports & calls directly; compiler emits the RPC stub
import { renameItem } from './coordinator_ops';
export const runStep = (id: string, title: string) => renameItem(id, title);
```

---

### 3. Zero custom Cases wrappers (34/34 steps on one shared adapter)

Phase 1 still kept two hand-written worker wrapper files (`create_case_from_template_step.ts` and `add_attachments_step.ts`) because `defineWorkerSteps` assumed every step shared a single `factory(getClient)` signature and local registration path.

Both wrapper files are now **deleted**. All 34 Cases steps live in one typed array in [`cases/server/workflows/registry.ts`](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L87-L95):

```ts
    { factory: setExtendedFieldsStepDefinition, flag: 'templates' },
    { factory: createCaseFromTemplateStepDefinition, options: ['templates'] },
    {
      factory: addAttachmentsWorkerStepDefinition,
      flag: 'attachments',
      localRegistration: 'deferred',
    },
```

**How the two former exceptions work now:**
- **`cases.createCaseFromTemplate`:** Declares `options: ['templates']`. That option is forwarded through [`build_executor.ts`](../../core/packages/remote/server-internal/src/build_executor.ts), [`build.ts`](build.ts), and [`graph_signature.ts`](../../core/packages/remote/server-internal/src/graph_signature.ts) to [`createCasesWorker`](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L34-L72), which queries `api.templatesEnabled(scopeId)` on the coordinator before calling the factory.
- **`cases.addAttachments`:** Separates coordinator-side schema setup from worker-side execution:
  - Coordinator registration uses `localRegistration: 'deferred'` so [`registerCaseWorkflowSteps`](../../../x-pack/platform/plugins/shared/cases/server/workflows/index.ts#L52-L61) keeps its `waitForStartServices()` dynamic schema loader (which waits for solution-contributed attachment types).
  - Worker execution runs [`addAttachmentsWorkerStepDefinition`](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/add_attachments_handler.ts#L42-L46) (4 lines, zero `UnifiedAttachmentTypeRegistry` dependency) through the same `createCasesWorker` adapter with `flag: 'attachments'`.
- Result: [`cases/server/remote/index.ts`](../../../x-pack/platform/plugins/shared/cases/server/remote/index.ts#L12-L22) is reduced to `contributions: casesStepRegistry` with **0** custom step entries.

---

### 4. Actionable build-time worker boundary diagnostics

Previously, accidentally importing a coordinator-only dependency into a worker step produced an opaque list of forbidden file paths with no indication of which step pulled it in or why.

[`formatBoundaryViolations`](build.ts#L46) now runs a BFS over esbuild's `metafile.inputs` from each step's entry module and reports the exact import chain, reason, and fix hint:

```text
Worker bundle boundary violation(s):

- cases.setTitle imports coordinator-only core server internal service "src/core/packages/saved-objects/server-internal/src/service/saved_objects_client.ts":
    x-pack/platform/plugins/shared/cases/server/workflows/steps/simple_steps.ts
    -> x-pack/platform/plugins/shared/cases/server/client/index.ts
    -> src/core/packages/saved-objects/server-internal/src/service/saved_objects_client.ts
  Fix: Move this call into a 'use coordinator' module and invoke it through the coordinator RPC boundary instead.
```

Categorized violations caught at build time:
- Coordinator provider modules (`placement: 'coordinator'`)
- Coordinator-only core server internals (`saved-objects/server-internal`, `elasticsearch/server-internal`, `http_server.ts` — while still allowing legitimate worker HTTP self-clients like `worker_http_provider.ts`)
- Build-time repo metadata packages (`@kbn/repo-info`, `@kbn/kibana-utils-repo-info`)
- UI or disallowed runtime packages (`react`, `react-dom`, `@elastic/eui`, `@kbn/kbn-router`, `**/public/**`)

---

## 3. Verification & how to reproduce

All checks were run against commit [`34b5cd11f212`](https://github.com/shahargl/kibana/commit/34b5cd11f212):

1. **Static manifest discovery (no plugin code executed):**
   ```sh
   npx tsx src/dev/remote_bundles/cli.ts --check
   # -> manifests: 15, adapted: 35 (all 34 Cases steps + 1 Alerting step)
   ```
2. **Packaged worker bundle & real worker-thread Cap'n Web RPC probe:**
   ```sh
   node -r @kbn/setup-node-env src/dev/remote_bundles/cli.ts workflows .scratch/directives/v3
   # -> 199 contributions, 35 adapted, forbidden_inputs.json: [], client_operations_source.ts: 956 B / 0 imports

   node -r @kbn/setup-node-env src/dev/remote_bundles/probe_directives.ts .scratch/directives/v3 cases.markReviewed
   node -r @kbn/setup-node-env src/dev/remote_bundles/probe_directives.ts .scratch/directives/v3 cases.setTitle
   # -> both passed on worker threadId: 1 with concurrent scoped fixtureWrites: ["alpha", "beta"]
   ```
3. **Unit & integration tests (96/96 passing):**
   - `src/dev/remote_bundles/{worker_directives,coordinator_directives,manifest}.test.ts` — **28/28** (static `stepType` inference, real esbuild `'use coordinator'` transform + standalone function RPC over `MessageChannel`, `formatBoundaryViolations`)
   - `x-pack/platform/plugins/shared/cases/server/{remote/native_steps,remote/client_operations,workflows/index}.test.ts` — **62/62** (including `cases.createCaseFromTemplate` and `cases.addAttachments` through the shared adapter)
   - `x-pack/platform/plugins/shared/alerting_v2/server/remote/create_alert_step.test.ts` — **5/5**
   - `src/core/packages/remote/server-internal/src/graph_signature.test.ts` — **1/1**
4. **TypeScript & ESLint:**
   - `node scripts/type_check` passed across `remote/common`, `remote/server-internal`, `workflows_extensions`, `cases`, `alerting_v2`, and `src/dev`.
   - `node scripts/eslint` passed with 0 errors and 0 warnings across all modified files.

---

## 4. What's left for productionizing

- **Adopt standalone `'use coordinator'` functions in plugins without an existing client facade** — the bundler transform and `AsyncLocalStorage` runtime are ready; Cases kept its grouped client proxy only because its 34 existing step handlers already take `getCasesClient`.
- **Wire into Kibana's build/optimizer pipeline** — replace the standalone `src/dev/remote_bundles/cli.ts` invocation with automatic bundle generation during dev and release builds.

---

[Back to Overview (`README.md`)](./README.md) · [Phase 2 commit (`34b5cd11f212`)](https://github.com/shahargl/kibana/commit/34b5cd11f212) · [Live benchmarks & reproduction](./compare/README.md)
