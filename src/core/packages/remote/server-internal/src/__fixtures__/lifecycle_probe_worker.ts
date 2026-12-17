/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import { setImmediate } from 'node:timers/promises';
import { parentPort, threadId, workerData } from 'node:worker_threads';
import { RpcTarget } from 'capnweb';
import { openPortSession } from '@kbn/core-remote-common';

interface Gateway {
  getCapability(id: string): { where(scopeId: string): Promise<string> };
}

class Probe extends RpcTarget {
  identify() {
    return threadId;
  }

  async waitForCancellation(scopeId: string) {
    return await gateway.getCapability('demo.echo').where(scopeId);
  }

  async stall(scopeId: string) {
    // Send the entry acknowledgement before blocking this worker's event loop.
    void this.waitForCancellation(scopeId);
    await setImmediate();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
    return threadId;
  }
}

const gateway = openPortSession<Gateway>(workerData.__kbnRemoteBundlePort, new Probe());
parentPort?.postMessage({ kind: 'ready' });
