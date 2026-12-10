import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint, Linter, RuleTester } from 'eslint';
import * as rule from '#ESLINT/blank-line-after-multiline-callback.js';
import { sourceExample } from './source-example.js';

/** @description Runs structural spacing checks with module and static-block syntax enabled. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 2022, sourceType: 'module' } });

/** @description Multiline arrow callback using a chained member callee. */
const registration = sourceExample`
    child.stderr.on('data', payload =>
    {
        consume(payload);
    });
`;

/** @description Second substantial callback registration used to check consecutive statements. */
const followingRegistration = sourceExample`
    child.once('spawn', () =>
    {
        start();
    });
`;

/** @description Whitespace-only line used to verify normalization of blank lines. */
const whitespaceOnlyLine = ' \t';

/**
 * @description Declares a single missing or excessive whitespace diagnostic and its exact fix.
 * @param {string} code Original program.
 * @param {string} output Expected fixed program.
 * @returns {object} RuleTester case.
 */
function invalid(code, output)
{
    return { code, output, errors: [{ messageId: 'spacing' }] };
}

tester.run('blank-line-after-multiline-callback', rule, {
    valid: [
        sourceExample`
            ${registration}

            next();
        `,
        sourceExample`
            ${registration}
            ${whitespaceOnlyLine}
            next();
        `,
        registration,
        sourceExample`
            function run()
            {
                ${registration}
            }
        `,
        sourceExample`
            child.once('error', reject);
            foo();
            bar();
        `,
        sourceExample`
            items.map(item => item.id);
            doSomething(() => handle());
            finish();
        `,
        sourceExample`
            call(() => { run(); });
            next();
        `,
        sourceExample`
            call(function () { run(); });
            next();
        `,
        sourceExample`
            call(
                value,
                () => run()
            );
            next();
        `,
        sourceExample`
            const result = call(() =>
            {
                run();
            });

            next();
        `,
        sourceExample`
            call({ handle()
            {
                run();
            } });
            next();
        `,
        sourceExample`
            new Worker(() =>
            {
                run();
            });
            next();
        `,
        sourceExample`
            (() =>
            {
                ${registration}
            })();
            next();
        `,
        sourceExample`
            call(class { static {
                ${registration}
            } });
            next();
        `,
        sourceExample`
            ${registration} // trailing

            // leading
            next();
        `,
        sourceExample`
            ${registration}
            // explanation

            next();
        `,
        sourceExample`
            ${registration}

            /* leading
             * comment
             */
            next();
        `,
        sourceExample`
            if (ready)
            {
                ${registration}
            }
            else
            {
                next();
            }
        `,
        sourceExample`
            try
            {
                ${registration}
            }
            catch (error)
            {
                ${registration}
            }
            finally
            {
                next();
            }
        `,
        sourceExample`
            if (ready)
            ${registration}
            next();
        `,
        sourceExample`
            switch (value) { case 1:
                ${registration}
            case 2: next(); }
        `
    ],
    invalid: [
        invalid(
            sourceExample`
                ${registration}
                next();
            `,
            sourceExample`
                ${registration}

                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}
                const result = next();
            `,
            sourceExample`
                ${registration}

                const result = next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}
                ${followingRegistration}
            `,
            sourceExample`
                ${registration}

                ${followingRegistration}
            `
        ),
        invalid(
            sourceExample`
                array.forEach(item =>
                {
                    process(item);
                });
                next();
            `,
            sourceExample`
                array.forEach(item =>
                {
                    process(item);
                });

                next();
            `
        ),
        invalid(
            sourceExample`
                promise.then(function (result)
                {
                    handle(result);
                });
                next();
            `,
            sourceExample`
                promise.then(function (result)
                {
                    handle(result);
                });

                next();
            `
        ),
        invalid(
            sourceExample`
                listen(async function handler()
                {
                    await run();
                });
                next();
            `,
            sourceExample`
                listen(async function handler()
                {
                    await run();
                });

                next();
            `
        ),
        invalid(
            sourceExample`
                call(item =>
                    process(item));
                next();
            `,
            sourceExample`
                call(item =>
                    process(item));

                next();
            `
        ),
        invalid(
            sourceExample`
                call((
                    item
                ) => item);
                next();
            `,
            sourceExample`
                call((
                    item
                ) => item);

                next();
            `
        ),
        invalid(
            sourceExample`
                call(function* ()
                {
                    yield value;
                });
                next();
            `,
            sourceExample`
                call(function* ()
                {
                    yield value;
                });

                next();
            `
        ),
        invalid(
            sourceExample`
                await call(() =>
                {
                    run();
                });
                next();
            `,
            sourceExample`
                await call(() =>
                {
                    run();
                });

                next();
            `
        ),
        invalid(
            sourceExample`
                wrap(call(() =>
                {
                    run();
                })).finish();
                next();
            `,
            sourceExample`
                wrap(call(() =>
                {
                    run();
                })).finish();

                next();
            `
        ),
        invalid(
            sourceExample`
                emitter?.on?.(() =>
                {
                    run();
                });
                next();
            `,
            sourceExample`
                emitter?.on?.(() =>
                {
                    run();
                });

                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}


                next();
            `,
            sourceExample`
                ${registration}

                next();
            `
        ),
        invalid(
            sourceExample`${registration} next();`,
            sourceExample`
                ${registration}

                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}
                // leading
                next();
            `,
            sourceExample`
                ${registration}

                // leading
                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration} // trailing
                next();
            `,
            sourceExample`
                ${registration} // trailing

                next();
            `
        ),
        invalid(
            sourceExample`${registration} /* trailing */ next();`,
            sourceExample`
                ${registration} /* trailing */

                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration} /* trailing
                 * details */
                next();
            `,
            sourceExample`
                ${registration} /* trailing
                 * details */

                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}
                /* leading

                 * details */
                next();
            `,
            sourceExample`
                ${registration}

                /* leading

                 * details */
                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}
                // eslint-disable-next-line no-console
                console.log('next');
            `,
            sourceExample`
                ${registration}

                // eslint-disable-next-line no-console
                console.log('next');
            `
        ),
        invalid(
            sourceExample`
                ${registration}

                // leading


                next();
            `,
            sourceExample`
                ${registration}

                // leading
                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}
                /* first */
                // second
                next();
            `,
            sourceExample`
                ${registration}

                /* first */
                // second
                next();
            `
        ),
        invalid(
            sourceExample`
                ${registration}
                next();
            `.replaceAll('\n', '\r\n'),
            sourceExample`
                ${registration}

                next();
            `.replaceAll('\n', '\r\n')
        ),
        invalid(
            sourceExample`
                function run() {
                    listen(() =>
                    {
                        work();
                    });
                    next();
                }
            `,
            sourceExample`
                function run() {
                    listen(() =>
                    {
                        work();
                    });

                    next();
                }
            `
        ),
        invalid(
            sourceExample`
                switch (value) { case 1:
                    ${registration}
                break; }
            `,
            sourceExample`
                switch (value) { case 1:
                    ${registration}

                break; }
            `
        ),
        invalid(
            sourceExample`
                class Worker { static {
                    ${registration}
                next();
                } }
            `,
            sourceExample`
                class Worker { static {
                    ${registration}

                next();
                } }
            `
        ),
        {
            code: sourceExample`
                outer(() =>
                {
                    ${registration}
                    next();
                });
                finish();
            `,
            output: sourceExample`
                outer(() =>
                {
                    ${registration}

                    next();
                });

                finish();
            `,
            errors: [ { messageId: 'spacing' }, { messageId: 'spacing' } ]
        },
        {
            code: sourceExample`
                ${registration}
                ${followingRegistration}
                finish();
            `,
            output: sourceExample`
                ${registration}

                ${followingRegistration}

                finish();
            `,
            errors: [ { messageId: 'spacing' }, { messageId: 'spacing' } ]
        }
    ]
});

test('fixes preserve comments and tokens and remain unchanged on a second pass', () =>
{
    const linter = new Linter();
    linter.defineRule('blank-line-after-multiline-callback', rule);
    const input = sourceExample`
        ${registration} // trailing
        /* leading */
        next();
    `;

    const config = {
        parserOptions: { ecmaVersion: 2022 },
        rules: { 'blank-line-after-multiline-callback': 'error' }
    };

    linter.verify(input, config);
    const original = linter.getSourceCode();
    const result = linter.verifyAndFix(input, config);
    assert.deepEqual(result.messages, []);
    linter.verify(result.output, config);
    const fixed = linter.getSourceCode();
    assert.deepEqual(fixed.ast.tokens.map(token => token.value), original.ast.tokens.map(token => token.value));
    assert.deepEqual(fixed.getAllComments().map(comment => comment.value), original.getAllComments().map(comment => comment.value));
    assert.equal(linter.verifyAndFix(result.output, config).fixed, false);
});

test('workspace save formatting enables the rule and converges with the full configuration', async () =>
{
    const settingsUrl = new URL('../../.vscode/settings.json', import.meta.url);
    const settings = JSON.parse(await filesystem.readFile(settingsUrl, 'utf8'));
    const options = {
        ...settings['eslint.options'],
        overrideConfigFile: fileURLToPath(new URL('../../.vscode/.eslintrc.json', import.meta.url)),
        rulePaths: [fileURLToPath(new URL('../../.vscode/eslint-rules', import.meta.url))],
        fix: true
    };
    const eslint = new ESLint(options);
    assert.equal(settings['[javascript]']['editor.formatOnSave'], true);
    assert.equal(settings['[javascript]']['editor.defaultFormatter'], 'dbaeumer.vscode-eslint');
    const input
        = `${sourceExample`
            console.log(() =>
            {
                console.info('first');
                console.info('second');
            });
            console.info('after');
        `.replaceAll('\n', '\r\n')}\r\n`;
    const expectedOutput
        = `${sourceExample`
            console.log(() =>
            {
                console.info('first');
                console.info('second');
            });

            console.info('after');
        `.replaceAll('\n', '\r\n')}\r\n`;
    const [result] = await eslint.lintText(input, { filePath: 'src/spacing-example.js' });
    assert.equal(result.output, expectedOutput);
    assert.deepEqual(result.messages, []);
    const [secondPass] = await eslint.lintText(result.output, { filePath: 'src/spacing-example.js' });
    assert.equal(secondPass.output, undefined);
    assert.deepEqual(secondPass.messages, []);
});
