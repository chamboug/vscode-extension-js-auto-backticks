const assert = require("assert");
const vscode = require("vscode");

async function check(language, before, input, after) {
    const doc = await vscode.workspace.openTextDocument({ language, content: before.replace("|", "") });
    const editor = await vscode.window.showTextDocument(doc);
    try {
        const position = doc.positionAt(before.indexOf("|"));
        editor.selection = new vscode.Selection(position, position);
        assert.ok(await editor.edit((edits) => edits.insert(position, input)));

        const expected = after.replace("|", "");
        const cursor = after.indexOf("|");
        // The extension applies a second edit and then restores the selection.
        for (let i = 0; i < 80; i++) {
            if (doc.getText() === expected && doc.offsetAt(editor.selection.active) === cursor) {
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.strictEqual(doc.getText(), expected);
        assert.strictEqual(doc.offsetAt(editor.selection.active), cursor);
    } finally {
        if (vscode.window.activeTextEditor === editor) {
            await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        }
    }
}

exports.run = async function () {
    await vscode.extensions.getExtension("chamboug.js-auto-backticks").activate();

    await check("javascriptreact", '<div className="test $|"></div>', "{", "<div className={`test ${|}`}></div>");
    await check("typescriptreact", "<App\n  title='a $| b'\n/>", "{}", "<App\n  title={`a ${|} b`}\n/>");
    await check("typescriptreact", '<p data-id="x-|"/>', "${id}", "<p data-id={`x-${id}|`}/>");
    await check("javascriptreact", '<p title={"a $|"} />', "{}", "<p title={`a ${|}`} />");
    await check("typescriptreact", '<A onClick={() => log("a $|")} />', "{}", "<A onClick={() => log(`a ${|}`)} />");
    await check("typescriptreact", 'let label;\nlabel = "a $|";', "{", "let label;\nlabel = `a ${|}`;");
    await check("javascript", 'const x = "a $|";', "{", "const x = `a ${|}`;");
};
