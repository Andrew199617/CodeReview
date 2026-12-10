import { RuleTester } from 'eslint';
import * as rule from '#ESLINT/require-module-const-comment.js';
import { sourceExample } from './source-example.js';

/** @description Runs constant documentation checks with module syntax enabled. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 2022, sourceType: 'module' } });
tester.run('require-module-const-comment', rule, {
    valid: [
        sourceExample`
            // Default worker count.
            const LIMIT = 3;
        `,
        sourceExample`
            /** @description Default worker count. */
            export const LIMIT = 3;
        `,
        sourceExample`
            /* Shared state. */
            const state = {};
        `,
        sourceExample`function work() { const local = 1; }`,
        sourceExample`{ const local = 1; }`,
        sourceExample`for (const item of []) {}`,
        sourceExample`let state = {};`,
        sourceExample`const value = 1; // eslint-disable-line require-module-const-comment`
    ],
    invalid: [
        { code: sourceExample`const LIMIT = 3;`, errors: [{ messageId: 'missing' }] },
        { code: sourceExample`export const LIMIT = 3;`, errors: [{ messageId: 'missing' }] },
        { code: sourceExample`const state = {};`, errors: [{ messageId: 'missing' }] },
        {
            code: sourceExample`
                // First constant.
                const FIRST = 1;
                const SECOND = 2;
            `,
            errors: [{ messageId: 'missing' }]
        },
        { code: sourceExample`const LIMIT = 3; // Worker count.`, errors: [{ messageId: 'missing' }] },
        {
            code: sourceExample`
                // Header.

                const LIMIT = 3;
            `,
            errors: [{ messageId: 'missing' }]
        },
        {
            code: sourceExample`
                // eslint-disable-next-line no-unused-vars
                const LIMIT = 3;
            `,
            errors: [{ messageId: 'missing' }]
        },
        {
            code: sourceExample`
                /** */
                const LIMIT = 3;
            `,
            errors: [{ messageId: 'missing' }]
        },
        {
            code: sourceExample`
                call(); // Description of call.
                const LIMIT = 3;
            `,
            errors: [{ messageId: 'missing' }]
        }
    ]
});
