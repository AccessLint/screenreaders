#!/usr/bin/env node
const { diagnostics } = require('../lib/diagnostics.js');

process.exitCode = diagnostics(process.argv.slice(2));
