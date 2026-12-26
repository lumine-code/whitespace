const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("whitespace in large documents", () => {
  let editor, buffer, whitespace;
  const prefix = "x".repeat(1024 * 1024 + 1) + "\n";

  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
    whitespace = (await lumine.packages.activatePackage("whitespace")).mainModule.whitespace;
    editor = await lumine.workspace.open();
    buffer = editor.getBuffer();
    editor.displayLayer.reset({ softWrapColumn: Infinity });
    lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", false);
    lumine.config.set("whitespace.ignoreWhitespaceOnlyLines", false);
    lumine.config.set("whitespace.keepMarkdownLineBreakWhitespace", false);
    editor.setTabLength(4);
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("whitespace");
  });

  function trapWholeReads(t) {
    const spies = ["getText", "getTextInRange"].map((name) =>
      t.mock.method(buffer, name, () => {
        throw new Error(`unexpected ${name}`);
      }),
    );
    return () => spies.forEach((spy) => spy.mock.restore());
  }

  it("strips trailing spans atomically without full strings or a match array", async (t) => {
    const suffix = "alpha   \r\n \t\r\nbeta\t\n";
    editor.setText(prefix + suffix);
    buffer.clearUndoStack();
    const before = buffer.getTextSnapshot();
    const restore = trapWholeReads(t);
    try {
      await whitespace.removeTrailingWhitespace(editor, "text.plain");
    } finally {
      restore();
    }
    assert.equal(buffer.getTextSnapshot().slice(prefix.length), "alpha\r\n\r\nbeta\n");
    editor.undo();
    assert.equal(buffer.getTextSnapshot().equals(before), true);
  });

  it("preserves ignored rows and Markdown breaks across chunk boundaries", async () => {
    const suffix = "alpha" + " ".repeat(32770) + "\n \t\ncurrent \nlast\t\n";
    editor.setText(prefix + suffix);
    editor.setCursorBufferPosition([3, 0]);
    lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", true);
    lumine.config.set("whitespace.ignoreWhitespaceOnlyLines", true);
    lumine.config.set("whitespace.keepMarkdownLineBreakWhitespace", true);
    await whitespace.removeTrailingWhitespace(editor, "source.gfm");
    assert.equal(
      buffer.getTextSnapshot().slice(prefix.length),
      "alpha" + " ".repeat(32770) + "\n \t\ncurrent \nlast\n",
    );
  });

  it("converts leading tabs while retaining interior tabs and supports all tabs", async () => {
    const suffix = "\t".repeat(32770) + "a\tb\n \tx\n";
    editor.setText(prefix + suffix);
    buffer.clearUndoStack();
    const before = buffer.getTextSnapshot();
    await whitespace.convertTabsToSpaces(editor, false);
    assert.equal(
      buffer.getTextSnapshot().slice(prefix.length),
      " ".repeat(32770 * 4) + "a\tb\n \tx\n",
    );
    editor.undo();
    assert.equal(buffer.getTextSnapshot().equals(before), true);
    await whitespace.convertTabsToSpaces(editor, true);
    assert.equal(
      buffer.getTextSnapshot().slice(prefix.length),
      " ".repeat(32770 * 4) + "a    b\n     x\n",
    );
  });

  it("preserves space-to-tab semantics across chunk boundaries", async () => {
    const suffix = " ".repeat(32771) + "\t\t  \t  X\n    a  b\n   \n";
    editor.setText(prefix + suffix);
    const expected = suffix.replace(/^[ \t]+/gm, (text) =>
      text.replace(/ {4}/g, "\t").replace(/ +\t/g, "\t"),
    );
    await whitespace.convertSpacesToTabs(editor);
    assert.equal(buffer.getTextSnapshot().slice(prefix.length), expected);
  });

  it("checks final-line emptiness from metadata and removes blank rows in one edit", (testContext) => {
    editor.setText(prefix + "\n\n\n");
    const restore = trapWholeReads(testContext);
    const lineRead = testContext.mock.method(buffer, "lineForRow", () => {
      throw new Error("whole final line read");
    });
    const changes = testContext.mock.fn();
    const lease = buffer.onDidApplyChanges(changes);
    try {
      whitespace.ensureSingleTrailingNewline(editor);
    } finally {
      restore();
      lineRead.mock.restore();
      lease.dispose();
    }
    assert.equal(buffer.getLineCount(), 2);
    assert.equal(changes.mock.callCount(), 1);
  });

  it("waits for large save cleanup and groups it into one undo", async () => {
    editor.setText(prefix + "first \nword \n\n");
    editor.setCursorBufferPosition([2, 2]);
    buffer.clearUndoStack();
    const before = buffer.getTextSnapshot();
    const seen = [];
    const layer = buffer.addMarkerLayer({
      trackRanges(entries) {
        seen.push(buffer.getTextSnapshot().slice(prefix.length));
        return entries.map(({ id }) => ({ id, range: buffer.getRange() }));
      },
    });
    layer.markRange(buffer.getRange(), { invalidate: "never" });
    await whitespace.prepareSave(
      () => editor,
      () => [editor],
    );
    assert.equal(buffer.getTextSnapshot().slice(prefix.length), "first\nword\n");
    assert.deepEqual(seen.slice(0, 2), ["first\nword \n\n", "first\nword\n\n"]);
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [2, 2]);
    editor.undo();
    assert.equal(buffer.getTextSnapshot().equals(before), true);
  });

  it("keeps intervening edits separate from large save cleanup history", async (testContext) => {
    editor.setText(prefix + "first \nword \n\n");
    buffer.clearUndoStack();
    const replace = buffer.replaceAllMatches;
    testContext.mock.method(buffer, "replaceAllMatches", async function (...args) {
      const count = await replace.apply(this, args);
      buffer.insert([1, 0], "typed ");
      return count;
    });

    await whitespace.prepareSave(
      () => editor,
      () => [editor],
    );

    assert.equal(buffer.getTextSnapshot().slice(prefix.length), "typed first\nword\n");
    editor.undo();
    assert.equal(buffer.getTextSnapshot().slice(prefix.length), "typed first\nword\n\n");
    editor.undo();
    assert.equal(buffer.getTextSnapshot().slice(prefix.length), "first\nword\n\n");
  });

  it("cancels pending formatting on deactivation without changing text", async () => {
    editor.setText(prefix + "\tword\n");
    const before = buffer.getTextSnapshot();
    const pending = whitespace.convertTabsToSpaces(editor, true);
    await lumine.packages.deactivatePackage("whitespace");
    await assert.rejects(pending);
    assert.equal(buffer.getTextSnapshot().equals(before), true);
  });

  it("does not save a new document after the trim command yields", async (testContext) => {
    const gate = Promise.withResolvers();
    testContext.mock.method(whitespace, "removeTrailingWhitespace", () => gate.promise);
    const save = testContext.mock.method(whitespace, "saveEditor", () => {});
    const pending = whitespace.trimAndSave(editor);
    buffer.setPath(__filename);
    buffer.setPath(null);
    gate.resolve();
    assert.equal(await pending, false);
    assert.equal(save.mock.callCount(), 0);
  });

  it("cancels a large conversion after a path round trip and preserves tab settings", async (testContext) => {
    editor.setText(prefix + "\tword\n");
    const before = buffer.getTextSnapshot();
    const softTabs = testContext.mock.method(editor, "setSoftTabs");
    const conversion = whitespace.convertTabsToSpaces(editor, true);
    buffer.setPath(__filename);
    buffer.setPath(null);
    await assert.rejects(conversion);
    assert.equal(softTabs.mock.callCount(), 0);
    assert.equal(buffer.getTextSnapshot().equals(before), true);
  });

  it("leaves an interior run intact when a long indent ends in text", async () => {
    const spaces = " ".repeat(131072);
    for (const header of ["", prefix]) {
      editor.setText(header + spaces + "x \n");
      await whitespace.removeTrailingWhitespace(editor, "text.plain");
      assert.equal(buffer.getTextSnapshot().slice(header.length), spaces + "x\n");
    }
  });
});
