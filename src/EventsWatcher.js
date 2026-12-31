const vscode = require("vscode");
const { tsquery } = require("@phenomnomnominal/tsquery");
const { ScriptKind, isJsxAttribute, isVariableDeclaration } = require("typescript");

const reactLanguages = ["javascriptreact", "typescriptreact"];

module.exports = class EventsWatcher {
    constructor(context) {
        this.context = context;
        // Preferred quotes when reverting backticks in "auto" mode
        this.lastStandardQuoteReverted = "'";
    }
    run = () => {
        vscode.workspace.onDidChangeTextDocument(
            (event) => {
                const editor = vscode.window.activeTextEditor;
                if (!editor || editor.document !== event.document) {
                    return;
                }

                if (!this.shouldCheckForBackticks(event.document, event.contentChanges)) {
                    return;
                }

                const changeStart = event.contentChanges[0].range.start;
                const lineIndex = changeStart.line;
                const line = event.document.lineAt(lineIndex);
                const addedText = event.contentChanges[0].text;

                try {
                    if (this.shouldRevertToQuotes(addedText)) {
                        const ast = this.parseSource(line.text, event.document.languageId);
                        // Template Strings that contains ${} elements are marked as TemplateExpression
                        // Otherwise, they are marked as NoSubstitutionTemplateLiteral
                        const stringShouldRevertToQuotes = !tsquery(
                            ast,
                            `TemplateExpression[pos<${changeStart.character}][end>${changeStart.character}]`
                        )?.[0];
                        if (stringShouldRevertToQuotes) {
                            const strAst = tsquery(
                                ast,
                                `NoSubstitutionTemplateLiteral[pos<${changeStart.character}][end>${changeStart.character}]`
                            )?.[0];

                            if (!strAst) {
                                return;
                            }

                            const [firstQuoteRange, lastQuoteRange] = this.getStringRanges(
                                strAst.pos,
                                strAst.end,
                                lineIndex,
                                line.text,
                                ["`"]
                            );

                            let quoteMark = "";
                            switch (this.getUserPreferences().preferredStandardQuotes) {
                                case "auto":
                                    quoteMark = this.lastStandardQuoteReverted;
                                    break;
                                case "single":
                                    quoteMark = "'";
                                    break;
                                case "double":
                                    quoteMark = '"';
                                    break;
                                default:
                                    quoteMark = this.lastStandardQuoteReverted;
                            }

                            editor.edit((editBuilder) => {
                                [firstQuoteRange, lastQuoteRange].forEach((range) => {
                                    editBuilder.replace(range, quoteMark);
                                });
                            });
                        }
                    } else if (this.shouldTurnIntoTemplateString(addedText, line, changeStart)) {
                        const ast = this.parseSource(line.text, event.document.languageId);
                        const wrappingString = tsquery(
                            ast,
                            `StringLiteral[pos<${changeStart.character}][end>${changeStart.character}]`
                        )?.[0];

                        if (!wrappingString) {
                            return;
                        }

                        const start = wrappingString.getStart(ast);
                        const end = wrappingString.end;
                        const quote = line.text.charAt(start);
                        if (!['"', "'"].includes(quote) || line.text.charAt(end - 1) !== quote) {
                            return;
                        }
                        this.lastStandardQuoteReverted = quote;
                        const attribute = this.isJsxAttributeValue(event.document, line, wrappingString);

                        const [firstQuoteRange, lastQuoteRange] = this.getStringRanges(
                            start,
                            end,
                            lineIndex,
                            line.text,
                            ['"', "'"]
                        );

                        editor
                            .edit((editBuilder) => {
                                editBuilder.replace(firstQuoteRange, attribute ? "{`" : "`");
                                editBuilder.replace(lastQuoteRange, attribute ? "`}" : "`");
                                if (!addedText.includes("}")) {
                                    editBuilder.insert(new vscode.Position(lineIndex, changeStart.character + 1), "}");
                                }
                            })
                            .then(() => {
                                let characterIndex = changeStart.character + (attribute ? 1 : 0);
                                /**
                                 * In case VSCode automatically adds a closing bracket, the cursor must be placed between
                                 * brackets, so adding addedText.length would not work.
                                 */
                                if (addedText === "{}") {
                                    characterIndex += 1;
                                } else {
                                    characterIndex += addedText.length;
                                }

                                const newPosition = new vscode.Position(changeStart.line, characterIndex);
                                const newSelection = new vscode.Selection(newPosition, newPosition);
                                editor.selection = newSelection;
                            });
                    }
                } catch (err) {
                    console.error(err);
                    // silent fail
                }
            },
            null,
            this.context.subscriptions
        );
    };

    /**
     * Determine whether or not current changes should trigger quotes check.
     * @param {vscode.TextDocument} document
     * @param {vscode.TextDocumentContentChangeEvent[]} contentChanges
     * @returns {boolean}
     */
    shouldCheckForBackticks(document, contentChanges) {
        if (
            !["javascript", "typescript", "vue", "svelte", "javascriptreact", "typescriptreact"].includes(
                document.languageId
            )
        ) {
            return false;
        }
        if (!document.isDirty || document.isClosed) {
            // Only work with open and dirty editors
            return false;
        }
        if (contentChanges.length === 0) {
            // If no changes, then return
            return false;
        }
        return true;
    }

    /**
     * Determine whether or not current changes should trigger quotes switch.
     * @param {string} addedText
     * @returns {boolean}
     */
    shouldRevertToQuotes(addedText) {
        return this.getUserPreferences().enableRevert && addedText.length === 0;
    }

    /**
     * Determine whether or not current changes should trigger revert to regular quotes.
     * @param {string} addedText
     * @param {vscode.TextLine} line
     * @param {vscode.Position} changeStart
     * @returns {boolean}
     */
    shouldTurnIntoTemplateString(addedText, line, changeStart) {
        if (addedText.length === 0) {
            return false;
        }

        /**
         * VSCode might automatically add a closing bracket, even in non template strings. In that case, addedText
         * will be "{}"
         */
        if (["{", "{}"].some((token) => token === addedText) && line.text.charAt(changeStart.character - 1) === "$") {
            return true;
        }

        if (/\$\{[^\}]*\}/.test(addedText)) {
            return true;
        }

        return false;
    }

    /**
     * Only a directly quoted JSX attribute needs an expression container.
     */
    isJsxAttributeValue(document, line, literal) {
        if (!reactLanguages.includes(document.languageId) || isVariableDeclaration(literal.parent)) {
            return false;
        }
        if (isJsxAttribute(literal.parent)) {
            return true;
        }

        // An attribute on its own line looks like an assignment without the opening tag.
        const start = literal.getStart();
        const prefix = line.text.slice(0, start).trimEnd();
        if (prefix && !prefix.endsWith("=")) {
            return false;
        }

        const offset = document.offsetAt(line.range.start) + start;
        const ast = this.parseSource(document.getText(), document.languageId);
        return !!ast.forEachChild(function visit(node) {
            if (offset < node.pos || offset >= node.end) {
                return;
            }
            if (isJsxAttribute(node) && node.initializer?.getStart() === offset) {
                return true;
            }
            return node.forEachChild(visit);
        });
    }

    /**
     * Parse source code into an AST.
     * @param {string} source
     * @param {string} languageId
     * @returns {import("typescript").SourceFile}
     */
    parseSource(source, languageId) {
        if (reactLanguages.includes(languageId)) {
            return tsquery.ast(source, "", ScriptKind.TSX);
        }
        return tsquery.ast(source);
    }

    /**
     * Get 1-char ranges of opening and closing quotes/backticks
     * @param {*} startCharIndex First char index (provided by AST)
     * @param {*} endCharIndex Last char index (provided by AST)
     * @param {*} lineIndex Line index
     * @param {*} lineText Line text content
     * @returns
     */
    getStringRanges(startCharIndex, endCharIndex, lineIndex, lineText, stringDelimiters) {
        /**
         * In the following examples, startCharIndex === 9
         * const a ="${"
         * const a = "${"
         * const a =    "${"
         *
         * As spaces are not taken into account, we need to locate the first quote.
         */
        let firstQuotePos = startCharIndex;
        while (stringDelimiters.every((char) => lineText.charAt(firstQuotePos) !== char)) {
            firstQuotePos++;
        }

        const firstQuoteRange = new vscode.Range(
            new vscode.Position(lineIndex, firstQuotePos),
            new vscode.Position(lineIndex, firstQuotePos + 1)
        );
        const lastQuoteRange = new vscode.Range(
            new vscode.Position(lineIndex, endCharIndex - 1),
            new vscode.Position(lineIndex, endCharIndex)
        );

        return [firstQuoteRange, lastQuoteRange];
    }

    /**
     * Get user preferences
     * @returns {{enableRevert: boolean, preferredStandardQuotes: "auto" | "single" | "double"}}
     */
    getUserPreferences() {
        return vscode.workspace.getConfiguration("js-auto-backticks");
    }
};
