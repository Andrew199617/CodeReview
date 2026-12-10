import { RuleTester } from 'eslint';
import * as rule from '#ESLINT/prefer-comment-above-except-object-properties.js';
import { sourceExample } from './source-example.js';

/** @description Runs custom comment placement checks with module syntax enabled. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 2022, sourceType: 'module' } });
tester.run('prefer-comment-above-except-object-properties', rule, {
    valid: [
        sourceExample`
            const review = {
             state: review.state // state description
            };
        `,
        sourceExample`
            const review = {
             state: review.state, // state description
             id: 123
            };
        `,
        sourceExample`
            const review = {
             ...details // copied properties
            };
        `,
        sourceExample`
            // Above code
            const value = 1;
        `,
        sourceExample`const value = 1; // eslint-disable-line no-unused-vars`
    ],
    invalid: [
        { code: sourceExample`const value = 1; // below code`, errors: [{ messageId: 'above' }] },
        { code: sourceExample`const value = {}; // after object`, errors: [{ messageId: 'above' }] },
        {
            code: sourceExample`
                const { value // destructuring
                } = source;
            `,
            errors: [{ messageId: 'above' }]
        },
        {
            code: sourceExample`
                const review = { method() { call(); // inside method
                } };
            `,
            errors: [{ messageId: 'above' }]
        },
        {
            code: sourceExample`
                const values = [1, // array entry
                2];
            `,
            errors: [{ messageId: 'above' }]
        }
    ]
});
