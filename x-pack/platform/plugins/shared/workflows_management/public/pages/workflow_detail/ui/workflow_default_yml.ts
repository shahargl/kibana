/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

const defaultYaml = (owner: boolean) => `name: New workflow
enabled: false
description: This is a new workflow
${owner ? 'settings:\n  run_as: owner\n' : ''}triggers:
  - type: manual
    inputs:
      - name: message
        type: string
        default: "hello world"

steps:
  - name: hello_world_step
    type: console
    with:
      message: "{{ inputs.message }}"
`;

export const workflowDefaultYaml = defaultYaml(false);
export const workflowOwnerYaml = defaultYaml(true);
