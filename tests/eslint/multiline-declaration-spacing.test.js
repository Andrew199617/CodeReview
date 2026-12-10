import { RuleTester } from 'eslint';
import * as rule from '#ESLINT/blank-line-after-multiline-callback.js';
import { sourceExample } from './source-example.js';

/** @description Checks the three-line versus four-line declaration boundary. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } });

/** @description Four-line object initializer at the minimum required span. */
const fourLines = sourceExample`
    const options = {
        shell: false,
        buffer: false
    };
`;

/** @description Three-line object initializer remains grouped with following statements. */
const threeLines = sourceExample`
    const options = {
        shell: false
    };
`;

/** @description Invocation object containing a multiline function property. */
const loggedInvocation = sourceExample`
    const loggedInvocation = {
        onStderr: message =>
        {
            consume(message);
        }
    };
`;

/**
 * @description Verifies exact separation after complete declarations.
 * @param {string} declaration Variable declaration to inspect.
 * @returns {object} Invalid spacing case and its whitespace fix.
 */
function missingPadding(declaration)
{
    return { code: `${declaration}\nconst permissionArgs = permissions();`, output: `${declaration}\n\nconst permissionArgs = permissions();`, errors: [{ messageId: 'spacing' }] };
}

tester.run('multiline declaration spacing threshold', rule, {
    valid: [
        fourLines,
        `${fourLines}\n\nnext();`,
        `${threeLines}\nnext();`,
        'const scalar = 1;\nconst next = 2;',
        'const options = { shell: false };\nnext();',
        'const scalar =\n    compute();\nnext();',
        'const values = [\n    first\n];\nnext();',
        `function execute() {\n${fourLines}\n}\nnext();`,
        `switch(value) { case 1:\n${fourLines}\ncase 2: next(); }`,
        'const options = {\n    nested: {\n        first: 1,\n        second: 2\n    },\n    enabled: true\n};',
        'consume(\n    first,\n    second,\n    third\n);\nnext();'
    ],
    invalid: [
        missingPadding(fourLines),
        missingPadding(loggedInvocation),
        missingPadding(fourLines.replace('const options', 'let options')),
        missingPadding(fourLines.replace('const options', 'var options')),
        missingPadding(`export ${fourLines}`),
        missingPadding(fourLines.replace('const options', 'const scalar = 1, options')),
        missingPadding('const values = [\n    first,\n    second\n];'),
        missingPadding('const result = compute(\n    first,\n    second\n);'),
        missingPadding(`${fourLines} // trailing`),
        {
            code: `${fourLines}\n// next operation\nnext();`,
            output: `${fourLines}\n\n// next operation\nnext();`,
            errors: [{ messageId: 'spacing' }]
        },
        {
            code: `function execute() {\n${fourLines}\nnext();\n}`,
            output: `function execute() {\n${fourLines}\n\nnext();\n}`,
            errors: [{ messageId: 'spacing' }]
        },
        {
            code: `${fourLines}\n\n\nnext();`,
            output: `${fourLines}\n\nnext();`,
            errors: [{ messageId: 'spacing' }]
        },
        {
            code: `${fourLines.replaceAll('\n', '\r\n')}\r\nnext();`,
            output: `${fourLines.replaceAll('\n', '\r\n')}\r\n\r\nnext();`,
            errors: [{ messageId: 'spacing' }]
        }
    ]
});
