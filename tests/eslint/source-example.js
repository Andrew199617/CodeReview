/**
 * @description Builds readable source text from indented template literals. This helps more easily read the text we're passing to Valid and Invalid.
 * @param {TemplateStringsArray} strings Template literal segments.
 * @param {...string} values Interpolated source fragments.
 * @returns {string} Source text with common indentation removed.
 */
export function sourceExample(strings, ...values)
{
    let sourceCode = strings[0];

    for(let i = 0; i < values.length; i++)
    {
        const currentLine = sourceCode.slice(sourceCode.lastIndexOf('\n') + 1);
        const lineMatch = currentLine.match(/^(?<indentation>[ \t]*)/u);
        const indentation = lineMatch.groups.indentation;
        const value = String(values[i]).replaceAll('\n', `\n${indentation}`);

        sourceCode += value + strings[i + 1];
    }

    const lines = sourceCode.split('\n');
    if(!lines[0].trim())
    {
        lines.shift();
    }

    if(lines.length > 0 && !lines[lines.length - 1].trim())
    {
        lines.pop();
    }

    let indentation = Number.POSITIVE_INFINITY;

    for(let i = 0; i < lines.length; i++)
    {
        const line = lines[i];
        if(!line.trim())
        {
            continue;
        }

        const lineMatch = line.match(/^(?<indentation>[ \t]*)/u);
        indentation = Math.min(indentation, lineMatch.groups.indentation.length);
    }

    return lines.map(line => line.slice(indentation)).join('\n');
}
