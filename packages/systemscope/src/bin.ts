#!/usr/bin/env node
import { run } from './cli.ts';
import { exitQuietlyOnClosedPipe } from './pipes.ts';

exitQuietlyOnClosedPipe(process.stdout);
exitQuietlyOnClosedPipe(process.stderr);
process.exitCode = await run(process.argv);
