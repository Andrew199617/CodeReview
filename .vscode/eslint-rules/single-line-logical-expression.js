/** @import { Rule } from 'eslint' */
/** @import { ConditionalExpression } from 'estree' */
/** @import { LogicalExpression } from 'estree' */
/** @import { Node as AstNode } from 'estree' */

/** @description Default maximum source column for boolean expressions. */
const DEFAULT_MAX_LENGTH = 180;

/** @description Maximum compound ternary length before its condition needs extraction. */
const DEFAULT_MAX_TERNARY_LENGTH = 120;

/** @description Requires consistent logical expression layouts within the line limit. */
export const meta = {
    type: 'suggestion',
    docs: { description: 'Keep logical expressions inline or consistently separate their operands onto individual lines.' },
    schema: [{
        type: 'object',
        properties: {
            maxLength: { type: 'integer', minimum: 1 },
            maxTernaryLength: { type: 'integer', minimum: 1 }
        },
        additionalProperties: false
    }],
    messages: {
        simplify: 'Keep && and || expressions on one line or put each operand on its own line, within the configured line limit.',
        compoundCondition: 'This ternary exceeds the configured maxTernaryLength. Extract its compound condition into a meaningful variable or helper.'
    }
};

/**
 * @description Checks outer boolean expressions without offering a behavior-changing automatic extraction.
 * @param {Rule.RuleContext} context Rule context.
 * @returns {Rule.RuleListener} Logical expression listener.
 */
export function create(context)
{
    const maxLength = context.options[0]?.maxLength || DEFAULT_MAX_LENGTH;
    const maxTernaryLength = context.options[0]?.maxTernaryLength || DEFAULT_MAX_TERNARY_LENGTH;
    const sourceCode = context.sourceCode;

    /**
     * @description Identifies boolean chains while leaving nullish coalescing to other rules.
     * @param {AstNode} node Expression to inspect.
     * @returns {node is LogicalExpression} Whether the node joins operands with && or ||.
     */
    function isBooleanExpression(node)
    {
        return node.type === 'LogicalExpression' && (node.operator === '&&' || node.operator === '||');
    }

    /**
     * @description Recognizes explicit grouping around an operand of a logical expression.
     * @param {AstNode} node Operand to inspect.
     * @returns {boolean} Whether parentheses separate this operand from the surrounding chain.
     */
    function isParenthesized(node)
    {
        return sourceCode.getTokenBefore(node)?.value === '(' && sourceCode.getTokenAfter(node)?.value === ')';
    }

    /**
     * @description Checks each operator boundary, allowing parenthesized groups to choose their own layout.
     * @param {AstNode} node Expression or operand to inspect.
     * @param {boolean} [requireLineBreak] Whether the surrounding unparenthesized chain requires separate operand lines.
     * @returns {boolean} Whether the chain is inline or consistently split between operands.
     */
    function hasConsistentLayout(node, requireLineBreak = false)
    {
        if(!isBooleanExpression(node))
        {
            return true;
        }

        if(!requireLineBreak && node.loc.start.line === node.loc.end.line)
        {
            return true;
        }

        const operator = sourceCode.getFirstTokenBetween(node.left, node.right, token => token.value === node.operator);
        const leftEnd = sourceCode.getTokenBefore(operator);
        const rightStart = sourceCode.getTokenAfter(operator);
        if(leftEnd.loc.end.line === rightStart.loc.start.line)
        {
            return false;
        }

        return hasConsistentLayout(node.left, !isParenthesized(node.left)) && hasConsistentLayout(node.right, !isParenthesized(node.right));
    }

    /**
     * @description Checks physical source columns independently of the expression's layout.
     * @param {LogicalExpression} node Boolean expression to inspect.
     * @returns {boolean} Whether any expression line exceeds the configured maximum column.
     */
    function exceedsLineLimit(node)
    {
        for(let i = node.loc.start.line; i < node.loc.end.line; i++)
        {
            if(sourceCode.lines[i - 1].length > maxLength)
            {
                return true;
            }
        }

        return node.loc.end.column > maxLength;
    }

    /**
     * @description Reports inconsistent layouts or overly long boolean expressions once per connected chain.
     * @param {LogicalExpression & {parent: AstNode}} node Logical expression.
     * @returns {void} Reports expressions that need simplification.
     */
    function checkExpression(node)
    {
        if(!isBooleanExpression(node))
        {
            return;
        }

        const parent = node.parent;
        if(isBooleanExpression(parent))
        {
            return;
        }

        if(!hasConsistentLayout(node) || exceedsLineLimit(node))
        {
            context.report({ node, messageId: 'simplify' });
        }
    }

    /**
     * @description Requires a named condition when a compound ternary exceeds the configured character limit.
     * @param {ConditionalExpression} node Ternary expression.
     * @returns {void} Reports compound conditions, including negated groups.
     */
    function checkTernary(node)
    {
        if(context.sourceCode.getText(node).length <= maxTernaryLength)
        {
            return;
        }

        let condition = node.test;
        while(condition.type === 'UnaryExpression')
        {
            condition = condition.argument;
        }

        if(condition.type === 'LogicalExpression' && (condition.operator === '&&' || condition.operator === '||'))
        {
            context.report({ node: node.test, messageId: 'compoundCondition' });
        }
    }

    return { LogicalExpression: checkExpression, ConditionalExpression: checkTernary };
}
