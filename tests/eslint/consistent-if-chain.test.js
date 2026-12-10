import assert from 'node:assert/strict';
import test from 'node:test';
import { Linter, RuleTester } from 'eslint';
import * as rule from '#ESLINT/consistent-if-chain.js';
import { sourceExample } from './source-example.js';

/** @description Exercises complete chains using the current JavaScript parser. */
const tester = new RuleTester({ parserOptions: { ecmaVersion: 'latest' } });

/**
 * @description Creates the expected single diagnostic for one chain.
 * @param {string} code Original source.
 * @param {string | null} output Expected safe replacement.
 * @returns {object} Invalid RuleTester case.
 */
function invalid(code, output)
{
    return { code, output, errors: [{ messageId: 'consistent' }] };
}

tester.run('consistent-if-chain', rule, {
    valid: [
        sourceExample`
            if (ready) run();
            else if (retry) repeat();
            else stop();
        `,
        sourceExample`
            if (ready) run();
            else if (retry) repeat();
        `,
        sourceExample`if (ready) run();`,
        sourceExample`if (ready) use(() => { return result; }); else stop();`,
        sourceExample`if (ready) while (retry) break;`,
        sourceExample`
            function execute() {
                if (ready)
                {
                    return;
                }
            }
        `,
        sourceExample`if (ready) use(() => { run(); }); else use({ retry: true });`,
        sourceExample`
            if (ready)
            {
                run();
            }
            else if (retry)
            {
                repeat();
            }
            else
            {
                stop();
            }
        `,
        sourceExample`
            if (ready)
            {
                run();
            }
            else
            {
                stop();
            }
        `,
        sourceExample`
            if (ready)
            {
                run();
            }
            else if (retry)
            {
                repeat();
            }
        `,
        sourceExample`
            if (ready)
            {
                if (retry) repeat();
                else stop();
            }
            else
            {
                finish();
            }
        `,
        sourceExample`
            if (ready)
            {
                run();
            }
            else /* reason */ if (retry)
            {
                repeat();
            }
        `
    ],
    invalid: [
        invalid(
            sourceExample`
                function execute() {
                    if (ready) return;
                }
            `,
            sourceExample`
                function execute() {
                    if (ready)
                    {
                        return;
                    }
                }
            `
        ),
        invalid(
            sourceExample`
                function execute() {
                    if (ready) return result;
                    else stop();
                }
            `,
            sourceExample`
                function execute() {
                    if (ready)
                    {
                        return result;
                    }
                    else
                    {
                        stop();
                    }
                }
            `
        ),
        invalid(
            sourceExample`
                while (ready) {
                    if (retry) break;
                }
            `,
            sourceExample`
                while (ready) {
                    if (retry)
                    {
                        break;
                    }
                }
            `
        ),
        invalid(
            sourceExample`
                outer: while (ready) {
                    if (retry) continue outer;
                }
            `,
            sourceExample`
                outer: while (ready) {
                    if (retry)
                    {
                        continue outer;
                    }
                }
            `
        ),
        invalid(
            sourceExample`
                outer: while (ready) {
                    if (retry) break outer;
                }
            `,
            sourceExample`
                outer: while (ready) {
                    if (retry)
                    {
                        break outer;
                    }
                }
            `
        ),
        invalid(
            sourceExample`
                while (ready) {
                    if (retry) continue;
                }
            `,
            sourceExample`
                while (ready) {
                    if (retry)
                    {
                        continue;
                    }
                }
            `
        ),
        invalid(
            sourceExample`if (ready) throw problem;`,
            sourceExample`
                if (ready)
                {
                    throw problem;
                }
            `
        ),
        invalid(
            sourceExample`if (ready) run(); else if (retry) throw problem; else stop();`,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else if (retry)
                {
                    throw problem;
                }
                else
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`if (ready) run(); else throw problem;`,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else
                {
                    throw problem;
                }
            `
        ),
        invalid(
            sourceExample`if (ready) /* reason */ throw problem; // failure`,
            sourceExample`
                if (ready) /* reason */
                {
                    throw problem; // failure
                }
            `
        ),
        invalid(
            sourceExample`
                function execute() {
                    if (ready) return // reason
                    result;
                }
            `,
            sourceExample`
                function execute() {
                    if (ready)
                    {
                        return // reason
                    }
                    result;
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) run()
                else { stop() }
            `,
            sourceExample`
                if (ready)
                {
                    run()
                }
                else
                {
                    stop()
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) { /* empty */ } else // between
                if (retry) repeat();
            `,
            sourceExample`
                if (ready)
                {
                    /* empty */
                }
                else // between
                if (retry)
                {
                    repeat();
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) { run(); } else /* multi
                line */ stop();
            `,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else /* multi
                line */
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`if (ready) if (inner) first(); else second(); else { stop(); }`,
            sourceExample`
                if (ready)
                {
                    if (inner) first(); else second();
                }
                else
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready)
                {
                    run();
                }
                else { stop(); }
            `,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) { run(); }
                else
                {
                    stop();
                }
            `,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready)
                {
                    run();
                }
                else if (retry) repeat();
                else stop();
            `,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else if (retry)
                {
                    repeat();
                }
                else
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`if (ready) run(); else if (retry) { repeat(); }`,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else if (retry)
                {
                    repeat();
                }
            `
        ),
        invalid(
            sourceExample`if (ready) {} else {}`,
            sourceExample`
                if (ready)
                {
                }
                else
                {
                }
            `
        ),
        invalid(
            sourceExample`if (ready) { run(); } else /* reason */ if (retry) /* body */ repeat();`,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else /* reason */ if (retry) /* body */
                {
                    repeat();
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) { /* first */ run(); /* last */ } else // fallback
                stop();
            `,
            sourceExample`
                if (ready)
                {
                    /* first */ run(); /* last */
                }
                else // fallback
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) // condition
                { run(); // statement
                } else stop(); // trailing
            `,
            sourceExample`
                if (ready) // condition
                {
                    run(); // statement
                }
                else
                {
                    stop(); // trailing
                }
            `
        ),
        invalid(sourceExample`if (ready) { run(); } else function legacy() {}`, null),
        invalid(sourceExample`if (ready) if (inner) function legacy() {} else stop(); else {}`, null),
        invalid(sourceExample`if (ready) label: if (inner) function legacy() {} else stop(); else {}`, null),
        invalid(sourceExample`if (ready) while (inner) if (retry) function legacy() {} else stop(); else {}`, null),
        invalid(
            sourceExample`if (ready) {} else stop(); // trailing`,
            sourceExample`
                if (ready)
                {
                }
                else
                {
                    stop(); // trailing
                }
            `
        ),
        invalid(
            sourceExample`if (ready) run(); /* explanation */ else {}`,
            sourceExample`
                if (ready)
                {
                    run(); /* explanation */
                }
                else
                {
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) run(); // explanation
                else {}
            `,
            sourceExample`
                if (ready)
                {
                    run(); // explanation
                }
                else
                {
                }
            `
        ),
        invalid(
            sourceExample`if (ready) {} else stop(); /* first */ /* second */`,
            sourceExample`
                if (ready)
                {
                }
                else
                {
                    stop(); /* first */ /* second */
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready) /* before */ { // inside
                run(); /* after */ } /* between */ else /* body */ stop();
            `,
            sourceExample`
                if (ready) /* before */
                {
                    // inside
                run(); /* after */
                } /* between */
                else /* body */
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`if (ready) {} else (run());`,
            sourceExample`
                if (ready)
                {
                }
                else
                {
                    (run());
                }
            `
        ),
        invalid(
            sourceExample`if (ready) {} else label: for (;;) break label;`,
            sourceExample`
                if (ready)
                {
                }
                else
                {
                    label: for (;;) break label;
                }
            `
        ),
        invalid(
            sourceExample`if (ready) {} else do run(); while (retry);`,
            sourceExample`
                if (ready)
                {
                }
                else
                {
                    do run(); while (retry);
                }
            `
        ),
        invalid(
            sourceExample`if (ready) {} else use(() => { return 1; });`,
            sourceExample`
                if (ready)
                {
                }
                else
                {
                    use(() => { return 1; });
                }
            `
        ),
        invalid(
            sourceExample`
                if (ready)
                {
                    run();
                }
                else stop();
            `.replaceAll('\n', '\r'),
            sourceExample`
                if (ready)
                {
                    run();
                }
                else
                {
                    stop();
                }
            `.replaceAll('\n', '\r')
        ),
        invalid(
            sourceExample`
                if (ready)
                {
                    run();
                }
                else stop();
            `.replaceAll('\n', '\r\n'),
            sourceExample`
                if (ready)
                {
                    run();
                }
                else
                {
                    stop();
                }
            `.replaceAll('\n', '\r\n')
        ),
        invalid(
            sourceExample`
                if (ready) { use(\`first
                  second\`); } else stop();
            `,
            sourceExample`
                if (ready)
                {
                    use(\`first
                  second\`);
                }
                else
                {
                    stop();
                }
            `
        ),
        invalid(
            sourceExample`if (ready) { run(); } else if (retry) ; else stop();`,
            sourceExample`
                if (ready)
                {
                    run();
                }
                else if (retry)
                {
                    ;
                }
                else
                {
                    stop();
                }
            `
        )
    ]
});

test('nested chains fix independently and retain comment text and template contents', () =>
{
    const linter = new Linter();
    linter.defineRule('consistent-if-chain', rule);
    const config = { parserOptions: { ecmaVersion: 'latest' }, rules: { 'consistent-if-chain': 'error' } };
    const input = sourceExample`
        if (ready) { if (inner) { use(\`line
          literal\`); } else /* inner */ stop(); } else // outer
        finish();
    `;
    const result = linter.verifyAndFix(input, config);
    assert.deepEqual(result.messages, []);
    assert.ok(result.output.includes('`line\n  literal`'));
    assert.ok(result.output.includes('/* inner */'));
    assert.ok(result.output.includes('// outer\n'));
    assert.equal(linter.verifyAndFix(result.output, config).fixed, false);
});

test('fixes preserve non-brace tokens and comment contents across nested syntax', () =>
{
    const linter = new Linter();
    linter.defineRule('consistent-if-chain', rule);
    const config = { parserOptions: { ecmaVersion: 'latest', sourceType: 'module' }, rules: { 'consistent-if-chain': 'error' } };
    const input = sourceExample`
        async function execute() { if (ready) { await run(); } else /* branch */ if (retry) return (await repeat()); // result
        else throw new Error('stop'); }
    `;
    linter.verify(input, config);
    const original = linter.getSourceCode();
    const result = linter.verifyAndFix(input, config);
    assert.deepEqual(result.messages, []);
    const fixed = linter.getSourceCode();
    const originalTokens = original.ast.tokens.filter(token => token.value !== '{' && token.value !== '}').map(token => token.value);
    const fixedTokens = fixed.ast.tokens.filter(token => token.value !== '{' && token.value !== '}').map(token => token.value);
    assert.deepEqual(fixedTokens, originalTokens);
    assert.deepEqual(fixed.getAllComments().map(comment => comment.value), original.getAllComments().map(comment => comment.value));
    assert.ok(result.output.includes('return (await repeat()); // result\n}'));
    assert.equal(linter.verifyAndFix(result.output, config).fixed, false);
});
