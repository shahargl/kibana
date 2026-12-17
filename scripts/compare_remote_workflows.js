/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

require('@kbn/setup-node-env');
require('@kbn/dev/remote_bundles/compare/benchmark')
  .main()
  .catch(function () {
    // Never print request errors, URLs, environment values or server responses.
    process.stderr.write('Benchmark setup failed. Check --help and the timing log paths.\n');
    process.exitCode = 1;
  });
