/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { getOwnerIdentityTaskId, getOwnerIdentityTaskParams } from './owner_identity_task';

describe('owner identity task', () => {
  const owner = { profile_uid: 'uid1', username: 'alice', realm: 'native' };
  const workflow = {
    workflowUid: 'uid',
    run_as_activation_id: 'activation',
    run_as_owner: owner,
    id: 'reusable-name',
  };

  it('binds the identity to the space, creator, document and activation', () => {
    const expected = {
      workflowUid: 'uid',
      activationId: 'activation',
      spaceId: 'space',
      owner,
    };
    expect(getOwnerIdentityTaskParams(workflow, 'space')).toEqual(expected);
    expect(getOwnerIdentityTaskId(expected)).toBe('workflow:uid:owner-identity:activation');
  });

  it.each([
    { workflowUid: undefined },
    { run_as_activation_id: undefined },
    { run_as_owner: undefined },
    { run_as_owner: { ...owner, profile_uid: undefined } },
  ])('refuses incomplete metadata (%j)', (patch) => {
    expect(getOwnerIdentityTaskParams({ ...workflow, ...patch }, 'space')).toBeUndefined();
  });
});
