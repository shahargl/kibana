/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import type { ApiClientFixture } from '@kbn/scout';
import { expect } from '@kbn/scout/api';
import type { Actor, Workflows } from '../fixtures';
import { apiTest, publicAccess, workflowPath, workflowYaml } from '../fixtures';

const scheduled = 'scheduled\n    with:\n      every: 1m';
const TRIGGER_TIMEOUT = 180_000;
const DISPATCH_TIMEOUT = 100_000;

const trackUnexpectedCreation = (
  workflows: Workflows,
  creator: Actor,
  id: string,
  saved: boolean
) => {
  if (saved) workflows.track(id, creator);
};

const enableTrigger = async (workflows: Workflows, editor: Actor, trigger: string) => {
  const yaml = workflowYaml('owner', trigger);
  const { id } = await workflows.create({
    yaml: yaml.replace('enabled: true', 'enabled: false'),
    access_control: publicAccess,
  });
  const saved = await workflows.update(
    id,
    { description: 'Edited before activation', enabled: true },
    editor
  );
  expect(saved.lastUpdatedBy).toBe(editor.username);
  return id;
};

const expectOwnerRun = async (
  apiClient: ApiClientFixture,
  workflows: Workflows,
  creator: Actor,
  id: string,
  trigger: string
) => {
  const latest = async (): Promise<string | undefined> => {
    const history = await apiClient.get(`${workflowPath}/${id}/executions`, {
      headers: creator.headers,
    });
    expect(history).toHaveStatusCode(200);
    return history.body.results[0]?.id;
  };
  await expect.poll(latest, { timeout: DISPATCH_TIMEOUT }).toBeDefined();
  const executionId = await latest();
  if (!executionId) throw new Error(`Missing ${trigger} execution`);
  const run = await workflows.wait(executionId);
  expect(run).toMatchObject({
    triggeredBy: trigger,
    effectiveIdentity: { mode: 'owner', username: creator.username },
    stepExecutions: [{ output: { username: creator.username } }],
  });
  return run;
};

apiTest.describe('Owner workflow triggers', { tag: '@local-stateful-classic' }, () => {
  for (const trigger of [scheduled, 'alert', 'cases.caseCreated']) {
    apiTest(
      `${trigger.split('\n')[0]} rejects Initiator on creation and bulk import`,
      async ({ apiClient, creator, workflows }) => {
        const { headers } = creator;
        const body = {
          id: `scout-run-as-${randomUUID()}`,
          yaml: workflowYaml('initiator', trigger),
        };
        const create = await apiClient.post(workflowPath, { headers, body });
        trackUnexpectedCreation(workflows, creator, body.id, create.statusCode === 200);
        expect(create).toHaveStatusCode(400);
        expect(create.body.message).toContain('Run as initiator does not support');
        const imported = await apiClient.post('api/workflows', {
          headers,
          body: { workflows: [body] },
        });
        expect(imported).toHaveStatusCode(200);
        trackUnexpectedCreation(workflows, creator, body.id, imported.body.failed.length === 0);
        expect(imported.body.failed).toMatchObject([
          { id: body.id, error: expect.stringContaining('Run as initiator does not support') },
        ]);
        expect(await apiClient.get(`${workflowPath}/${body.id}`, { headers })).toHaveStatusCode(
          404
        );
      }
    );
  }

  for (const trigger of ['alert', 'cases.caseCreated'] as const) {
    apiTest(`${trigger} does not offer Initiator`, async ({ workflows, apiClient, creator }) => {
      const { id, yaml, version } = await workflows.create({
        yaml: workflowYaml('owner', trigger),
      });
      const workflow = await workflows.read(id);
      expect(workflow.run_as_permissions?.initiator.allowed).toBe(false);
      const response = await apiClient.put(`${workflowPath}/${id}`, {
        headers: creator.headers,
        body: { yaml: workflowYaml('initiator', trigger) },
      });
      expect(response).toHaveStatusCode(400);
      expect(await workflows.read(id)).toMatchObject({ yaml, version });
    });
  }

  apiTest(
    'scheduled tick runs as the creator after an editor saves',
    async ({ apiClient, workflows, creator, editor }) => {
      apiTest.setTimeout(TRIGGER_TIMEOUT);
      const id = await enableTrigger(workflows, editor, scheduled);
      try {
        const run = await expectOwnerRun(apiClient, workflows, creator, id, 'scheduled');
        expect(run.executedBy ?? '').toBe('');
      } finally {
        await workflows.update(id, { enabled: false });
      }
    }
  );

  apiTest(
    'a new case starts an event run as the creator',
    async ({ apiClient, workflows, creator, editor, admin }) => {
      apiTest.setTimeout(TRIGGER_TIMEOUT);
      const id = await enableTrigger(workflows, editor, 'cases.caseCreated');
      const headers = admin.headers;
      const created = await apiClient.post('api/cases', {
        headers,
        body: {
          title: `Run as ${id}`,
          description: 'Scout workflow event',
          owner: 'cases',
          tags: [],
          severity: 'low',
          settings: { syncAlerts: false },
          connector: { id: 'none', name: 'none', type: '.none', fields: null },
        },
      });
      expect(created).toHaveStatusCode(200);
      try {
        await expectOwnerRun(apiClient, workflows, creator, id, 'cases.caseCreated');
      } finally {
        const params = new URLSearchParams({ ids: JSON.stringify([created.body.id]) });
        expect(await apiClient.delete(`api/cases?${params}`, { headers })).toHaveStatusCode(204);
      }
    }
  );

  apiTest(
    'a matching alert runs as the creator after an editor saves',
    async ({ apiClient, esClient, workflows, creator, editor, admin }) => {
      apiTest.setTimeout(TRIGGER_TIMEOUT);
      const id = await enableTrigger(workflows, editor, 'alert');
      const headers = admin.headers;
      const index = `scout-run-as-${randomUUID()}`;
      try {
        await esClient.index({
          index,
          refresh: 'wait_for',
          document: { '@timestamp': new Date().toISOString(), sample: 1 },
        });
        const rule = await apiClient.post('api/alerting/rule', {
          headers,
          body: {
            name: `Run as ${id}`,
            rule_type_id: '.es-query',
            consumer: 'alerts',
            tags: [],
            params: {
              searchType: 'esqlQuery',
              esqlQuery: { esql: `FROM ${index} METADATA _id | KEEP _id, sample` },
              timeWindowSize: 5,
              timeWindowUnit: 'm',
              threshold: [0],
              thresholdComparator: '>',
              size: 100,
              aggType: 'count',
              groupBy: 'row',
              excludeHitsFromPreviousRun: true,
              timeField: '@timestamp',
            },
            schedule: { interval: '1m' },
            actions: [
              {
                id: 'system-connector-.workflows',
                group: 'query matched',
                params: {
                  subAction: 'run',
                  subActionParams: { workflowId: id, summaryMode: false },
                },
              },
            ],
          },
        });
        expect(rule).toHaveStatusCode(200);
        try {
          await expectOwnerRun(apiClient, workflows, creator, id, 'alert');
        } finally {
          expect(
            await apiClient.delete(`api/alerting/rule/${rule.body.id}`, { headers })
          ).toHaveStatusCode(204);
        }
      } finally {
        await esClient.indices.delete({ index, ignore_unavailable: true });
      }
    }
  );
});
