import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceExample } from './source-example.js';

test('source examples remove wrapper indentation and preserve relative indentation', () =>
{
    const example = sourceExample`
        function run()
        {
            work();
        }
    `;
    assert.equal(example, 'function run()\n{\n    work();\n}');
});

test('source examples indent every line of an interpolated fragment', () =>
{
    const fragment = sourceExample`
        first();

        second();
    `;
    const example = sourceExample`
        function run()
        {
            ${fragment}
        }
    `;
    assert.equal(example, 'function run()\n{\n    first();\n    \n    second();\n}');
});

test('source examples preserve deliberate blank lines and whitespace', () =>
{
    const whitespace = ' \t';
    const example = sourceExample`

        first();
        ${whitespace}

        second();

    `;
    assert.equal(example, '\nfirst();\n \t\n\nsecond();\n');
});

test('source examples retain escaped template syntax and backslashes', () =>
{
    const example = sourceExample`const label = \`item \${value}\`; const pattern = /\\w+/;`;
    assert.equal(example, `const label = \`item \${value}\`; const pattern = /\\w+/;`);
});

test('source examples support empty and single-line input', () =>
{
    assert.equal(sourceExample``, '');
    assert.equal(sourceExample`   `, '');
    assert.equal(sourceExample`first();`, 'first();');
    assert.equal(sourceExample`${'first();'} ${'second();'}`, 'first(); second();');
});
