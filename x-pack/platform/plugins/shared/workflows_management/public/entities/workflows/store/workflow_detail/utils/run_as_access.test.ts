/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { parseDocument } from 'yaml';
import {
  getInitiatorRestriction,
  isOwnerMode,
  isPersistedOwnerMode,
  readRunAs,
} from './run_as_access';

describe('run_as_access', () => {
  describe('getInitiatorRestriction', () => {
    it('allows manual and form triggers, matching backend Initiator permissions', () => {
      const yaml = ['name: test', 'triggers:', '  - type: manual', '  - type: form'].join('\n');
      expect(getInitiatorRestriction(parseDocument(yaml))).toBeUndefined();
    });

    it.each([
      ['page', 'has_event_trigger'],
      ['cases.updated', 'has_event_trigger'],
      ['scheduled', 'has_schedule'],
      ['alert', 'has_alert_action'],
    ] as const)('rejects %s trigger with %s', (type, expected) => {
      const yaml = ['name: test', 'triggers:', '  - type: manual', `  - type: ${type}`].join('\n');
      expect(getInitiatorRestriction(parseDocument(yaml))).toBe(expected);
    });
  });

  describe('readRunAs / isOwnerMode / isPersistedOwnerMode', () => {
    const aliasedOwnerYaml = [
      'name: Aliased owner',
      'x-mode: &owner_mode owner',
      'settings:',
      '  run_as: *owner_mode',
    ].join('\n');

    it('resolves YAML aliases in settings.run_as', () => {
      expect(readRunAs(parseDocument(aliasedOwnerYaml))).toBe('owner');
      expect(isOwnerMode(aliasedOwnerYaml)).toBe(true);
    });

    it('prefers workflow.definition.settings.run_as over raw YAML for persisted workflows', () => {
      expect(
        isPersistedOwnerMode({
          yaml: 'name: test\n',
          definition: {
            name: 'test',
            enabled: true,
            version: '1',
            triggers: [{ type: 'manual' }],
            steps: [],
            settings: { run_as: 'owner' },
          },
        })
      ).toBe(true);

      expect(
        isPersistedOwnerMode({
          yaml: aliasedOwnerYaml,
          definition: null,
        })
      ).toBe(true);
    });
  });
});
