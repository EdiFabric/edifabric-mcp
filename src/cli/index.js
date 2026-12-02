#!/usr/bin/env node
// The edifabric command. See main.js.
import { main } from './main.js';

process.exitCode = await main(process.argv.slice(2));
