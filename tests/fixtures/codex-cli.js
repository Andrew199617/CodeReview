import * as filesystem from 'node:fs/promises';

/** @description Previously recorded calls in this test's working directory. */
const calls = JSON.parse(await filesystem.readFile('calls.json', 'utf8'));

/** @description Exit statuses selected by the test for successive CLI calls. */
const exitCodes = JSON.parse(await filesystem.readFile('exit-codes.json', 'utf8'));

process.exitCode = exitCodes[calls.length] ?? 0;
calls.push(process.argv.slice(2));
await filesystem.writeFile('calls.json', JSON.stringify(calls));
