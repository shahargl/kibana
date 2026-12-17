/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type {
  RemoteWorkflowStep,
  ServerHandlerStepDefinition,
} from '@kbn/workflows-extensions/server';
import { registerWorkerSteps } from '@kbn/workflows-extensions/server/step_registry/worker_step';
import { remoteModule } from '.';
import { CasesClientOperations } from './client_operations';
import { createCasesClientMock } from '../client/mocks';
import { CaseSchema } from '../../common/types/domain/case/v1';
import {
  createCaseRequestFixture,
  createCaseResponseFixture,
} from '../../common/fixtures/create_case';
import { createStepHandlerContext } from '../workflows/steps/test_utils';
import { casesStepRegistry } from '../workflows/registry';
import type { createCasesWorker } from './run_cases_step';

const contributions = remoteModule.contributions ?? [];

type Worker = new (api: CasesClientOperations) => RemoteWorkflowStep;
type Factory = Parameters<typeof createCasesWorker>[1];
const loadWorker = (id: string): Worker => {
  const entry = contributions.find(({ stepType }) => stepType === id);
  if (!entry) throw new Error(`Missing worker ${id}`);
  const { modulePath, exportName, adapter } = entry;
  if (!adapter) return jest.requireActual<Record<string, Worker>>(modulePath)[exportName];
  const adapt = jest.requireActual<Record<string, typeof createCasesWorker>>(adapter.modulePath)[
    adapter.exportName
  ];
  const factory = jest.requireActual<Record<string, Factory>>(modulePath)[exportName];
  return adapt(
    id,
    factory,
    adapter.flag as Parameters<typeof createCasesWorker>[2],
    adapter.options as Parameters<typeof createCasesWorker>[3]
  );
};

const GetCase = loadWorker('cases.getCase');
const SetTitle = loadWorker('cases.setTitle');
const SetExtendedFields = loadWorker('cases.setExtendedFields');
const CreateCaseStep = loadWorker('cases.createCase');
const CreateCaseFromTemplate = loadWorker('cases.createCaseFromTemplate');
const AddAttachments = loadWorker('cases.addAttachments');

it.each([true, false])(
  'registers only locally enabled non-deferred factories (templates: %s)',
  (templates) => {
    const ids: string[] = [];
    registerWorkerSteps(
      casesStepRegistry,
      (factory, { options }) =>
        factory(
          async () => createCasesClientMock(),
          Boolean(options?.includes('templates') && templates)
        ),
      { templates, attachments: true },
      ({ id }) => ids.push(id)
    );
    expect(ids.includes('cases.setExtendedFields')).toBe(templates);
    expect(ids.includes('cases.createCaseFromTemplate')).toBe(true);
    expect(ids.includes('cases.addAttachments')).toBe(false);
    expect(ids).toHaveLength(templates ? 33 : 32);
  }
);

it('registers all 34 Cases steps once via the shared adapter with zero custom wrappers', () => {
  const types = new Set(contributions.map(({ stepType }) => stepType));
  expect(types.has('cases.markReviewed')).toBe(true);
  expect(types.has('cases.addAttachments')).toBe(true);
  expect(types.has('cases.createCaseFromTemplate')).toBe(true);
  expect(contributions).toHaveLength(34);
  expect(types.size).toBe(contributions.length);
  expect(contributions.every(({ adapter }) => adapter?.exportName === 'createCasesWorker')).toBe(
    true
  );
});

it.each(contributions)('$stepType refuses missing executor-local context', async ({ stepType }) => {
  const Ctor = loadWorker(stepType);
  const api = new CasesClientOperations(
    {
      get: jest.fn(),
      getRunState: jest.fn().mockReturnValue({
        workflowRunId: 'trusted-run',
        workflowId: 'trusted-workflow',
        workflowName: 'Persisted',
        spaceId: 'default',
        admittedChildren: new Set(),
      }),
      getRunDefinitionFacts: jest.fn(),
      resolveStepType: jest.fn(),
      resolveStepOutputLimit: jest.fn(),
      admitChild: jest.fn(),
      getAbortSignal: () => new AbortController().signal,
    },
    jest.fn(),
    false,
    () => false
  );
  await expect(new Ctor(api).run('run', {}, {})).rejects.toThrow('executor-local handler context');
});

const createFixture = (templatesEnabled = false, canAddAttachments = false) => {
  const client = createCasesClientMock();
  const response = CaseSchema.parse({
    ...createCaseResponseFixture,
    comments: [],
    assignees: [],
    category: null,
    customFields: [],
  });
  client.cases.create.mockResolvedValue(response);
  client.cases.get.mockResolvedValue(response);
  client.cases.bulkUpdate.mockResolvedValue([response]);
  const request = {};
  const api = new CasesClientOperations(
    {
      get: jest.fn().mockReturnValue(request),
      getRunState: jest.fn().mockReturnValue({
        workflowRunId: 'trusted-run',
        workflowId: 'trusted-workflow',
        workflowName: 'Persisted',
        spaceId: 'default',
        admittedChildren: new Set(),
      }),
      getRunDefinitionFacts: jest.fn(),
      resolveStepType: jest.fn(),
      resolveStepOutputLimit: jest.fn(),
      admitChild: jest.fn(),
      getAbortSignal: () => new AbortController().signal,
    },
    jest.fn(async () => client),
    templatesEnabled,
    () => canAddAttachments
  );
  return { client, api, response };
};

const makeContext = (input: object) => {
  const context = createStepHandlerContext({ input });
  context.contextManager.getContext = jest
    .fn()
    .mockReturnValue({ execution: { id: 'run' }, workflow: { id: 'workflow', name: 'Workflow' } });
  return context;
};

it.each([
  { id: 'cases.getCase', Worker: GetCase, params: { include_comments: false } },
  { id: 'cases.setTitle', Worker: SetTitle, params: { title: 'Updated' } },
  { id: 'cases.setExtendedFields', Worker: SetExtendedFields, params: { fields: { priority: 2 } } },
])(
  'runs $id with the same local handler output and scoped calls',
  async ({ id, Worker, params }) => {
    const { client, api, response } = createFixture(true);
    const context = makeContext({ case_id: response.id, ...params });
    const definitions: Array<Pick<ServerHandlerStepDefinition, 'id' | 'handler'>> = [];
    registerWorkerSteps(
      casesStepRegistry,
      (factory, { options }) =>
        factory(async () => client, Boolean(options?.includes('templates'))),
      { templates: true, attachments: true },
      (step) => definitions.push(step)
    );
    const definition = definitions.find((step) => step.id === id);
    if (!definition || !('handler' in definition)) throw new Error(`Missing local step ${id}`);
    const local = await definition.handler(context);
    expect(local.error).toBeUndefined();
    const get = jest.fn(api.cases__get.bind(api));
    const update = jest.fn(api.cases__bulkUpdate.bind(api));
    Object.defineProperty(api, 'cases__get', { value: get });
    Object.defineProperty(api, 'cases__bulkUpdate', { value: update });
    const gate = jest.spyOn(api, 'assertConditionalStep');
    await expect(new Worker(api).run('scope', {}, { handlerContext: context })).resolves.toEqual(
      local
    );
    expect(get).toHaveBeenCalledWith('scope', client.cases.get.mock.calls[0]);
    if (id !== 'cases.getCase') {
      expect(update).toHaveBeenCalledWith('scope', client.cases.bulkUpdate.mock.calls[0]);
    }
    if (id === 'cases.setExtendedFields') {
      expect(gate).toHaveBeenCalledWith('scope', id);
    } else {
      expect(gate).not.toHaveBeenCalled();
    }
  }
);

it('resolves coordinator templatesEnabled option for cases.createCaseFromTemplate via the shared adapter', async () => {
  const { api } = createFixture(true);
  const spy = jest.spyOn(api, 'templatesEnabled');
  const context = makeContext({ case_template_id: 'tpl-1', owner: 'cases' });
  await new CreateCaseFromTemplate(api).run('scope', {}, { handlerContext: context });
  expect(spy).toHaveBeenCalledWith('scope');
});

it('gates cases.addAttachments through the shared adapter before calling the client', async () => {
  const { client, api } = createFixture(false, false);
  const gate = jest.spyOn(api, 'assertConditionalStep');
  const context = makeContext({ case_id: 'case-1', attachments: [] });
  await expect(
    new AddAttachments(api).run('scope', {}, { handlerContext: context })
  ).rejects.toThrow('not registered');
  expect(gate).toHaveBeenCalledWith('scope', 'cases.addAttachments');
  expect(client.cases.get).not.toHaveBeenCalled();
});

it('checks cancellation before the deployment gate and restores gate errors before any client calls', async () => {
  const { client, api } = createFixture();
  const gate = jest.spyOn(api, 'assertConditionalStep');
  const worker = new SetExtendedFields(api);
  const handlerContext = makeContext({});
  await expect(
    worker.run(
      'scope',
      {},
      {
        handlerContext: { ...handlerContext, abortSignal: AbortSignal.abort() },
      }
    )
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(gate).not.toHaveBeenCalled();
  await expect(worker.run('scope', {}, { handlerContext })).rejects.toThrow('not registered');
  expect(client.cases.get).not.toHaveBeenCalled();
  expect(client.cases.bulkUpdate).not.toHaveBeenCalled();
});

it('preserves transported client error names in handler results', async () => {
  const { api } = createFixture();
  Object.defineProperty(api, 'cases__get', {
    value: jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('missing'), { workflowCasesErrorName: 'NotFound' })
      ),
  });
  await expect(
    new GetCase(api).run('scope', {}, { handlerContext: makeContext({ case_id: 'id' }) })
  ).resolves.toMatchObject({ error: { name: 'NotFound', message: 'missing' } });
});

it('executes the original create handler and original lower-level client operation without reconstructing context', async () => {
  const { client, api } = createFixture();
  const context = makeContext(createCaseRequestFixture);
  const result = await new CreateCaseStep(api).run('run', {}, { handlerContext: context });
  expect(result).toEqual({
    output: { case: expect.objectContaining({ id: createCaseResponseFixture.id }) },
  });
  expect(client.cases.create).toHaveBeenCalledTimes(1);
  expect(client.cases.create).toHaveBeenCalledWith(
    expect.objectContaining({ title: createCaseRequestFixture.title })
  );
});
