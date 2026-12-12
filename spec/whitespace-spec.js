const path = require("path");
const fs = require("@lumine-code/fs-plus");
const temp = require("@lumine-code/fs-temp");

describe("Whitespace", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let editor, buffer;

  beforeEach(async () => {
    const directory = temp.mkdirSync();
    lumine.project.setPaths([directory]);
    const filePath = path.join(directory, "lumine-whitespace.txt");
    fs.writeFileSync(filePath, "");
    fs.writeFileSync(path.join(directory, "sample.txt"), "Some text.\n");

    editor = await lumine.workspace.open(filePath);
    buffer = editor.getBuffer();
    await lumine.packages.activatePackage("whitespace");
  });

  describe("when the editor is destroyed", () => {
    beforeEach(() => editor.destroy());

    it("does not leak subscriptions", async () => {
      const { whitespace } = lumine.packages.getActivePackage("whitespace").mainModule;
      // Only the two workspace observations and the command registration survive.
      expect(whitespace.subscriptions.disposables.size).toBe(3);

      await lumine.packages.deactivatePackage("whitespace");
      expect(whitespace.subscriptions.disposables).toBeNull();
    });
  });

  describe("when 'whitespace.removeTrailingWhitespace' is true", () => {
    beforeEach(() => lumine.config.set("whitespace.removeTrailingWhitespace", true));

    it("strips trailing whitespace before an editor saves a buffer", async () => {
      // works for buffers that are already open when package is initialized
      editor.insertText("foo   \nbar\t   \n\nbaz\n");
      await editor.save();
      expect(editor.getText()).toBe("foo\nbar\n\nbaz\n");

      editor = await lumine.workspace.open("sample.txt");

      editor.moveToEndOfLine();
      editor.insertText("           ");

      // move cursor to next line to avoid ignoreWhitespaceOnCurrentLine
      editor.moveToBottom();

      await editor.save();
      expect(editor.getText()).toBe("Some text.\n");
    });

    it("works for files with CRLF line endings", async () => {
      editor.insertText("foo   \r\nbar\t   \r\n\r\nbaz\r\n");
      await editor.save();
      expect(editor.getText()).toBe("foo\r\nbar\r\n\r\nbaz\r\n");
    });

    it("clears blank lines when the editor inserts a newline", () => {
      // Leave a whitespace-only line by inserting a newline at its end.
      editor.setIndentationForBufferRow(0, 1);
      editor.setCursorBufferPosition([0, Infinity]);
      editor.insertText("\n");
      expect(editor.getText()).toBe("\n");

      // Undo the newline insert and redo it
      editor.undo();
      expect(editor.getText()).toBe("  ");
      editor.redo();
      expect(editor.getText()).toBe("\n");

      // Test both a non-blank line and an indented blank line with multiple
      // cursors. Only the latter needs whitespace removed.
      editor.insertText("foo");
      editor.insertText("\n");
      editor.setIndentationForBufferRow(2, 1);
      editor.setCursorBufferPosition([1, Infinity]);
      editor.addCursorAtBufferPosition([2, Infinity]);
      editor.insertText("\n");
      expect(editor.getText()).toBe("\nfoo\n\n\n");
    });
  });

  describe("when 'whitespace.removeTrailingWhitespace' is false", () => {
    beforeEach(() => lumine.config.set("whitespace.removeTrailingWhitespace", false));

    it("does not trim trailing whitespace", async () => {
      editor.insertText("don't trim me \n\n");
      await editor.save();
      expect(editor.getText()).toBe("don't trim me \n");
    });

    describe("when the setting is set scoped to the grammar", () => {
      beforeEach(() => {
        lumine.config.set("whitespace.removeTrailingWhitespace", true);
        lumine.config.set("whitespace.removeTrailingWhitespace", false, {
          scopeSelector: ".text.plain",
        });
      });

      it("does not trim trailing whitespace", async () => {
        editor.insertText("don't trim me \n\n");
        await editor.save();
        expect(editor.getText()).toBe("don't trim me \n");
      });
    });
  });

  describe("when 'whitespace.ignoreWhitespaceOnCurrentLine' is true", () => {
    beforeEach(() => lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", true));

    describe("respects multiple cursors", () => {
      it("removes the whitespace from all lines, excluding the current lines", async () => {
        editor.insertText("1  \n2  \n3  \n");
        editor.setCursorBufferPosition([1, 3]);
        editor.addCursorAtBufferPosition([2, 3]);
        await editor.save();
        expect(editor.getText()).toBe("1\n2  \n3  \n");
      });
    });

    describe("when buffer is opened in multiple editors", () => {
      let editor2;
      beforeEach(async () => {
        editor2 = lumine.workspace.buildTextEditor({ buffer: editor.buffer });
        await lumine.workspace.open(editor2);
      });

      it("[editor is activeEditor] remove WS with excluding active editor's cursor line", async () => {
        editor.insertText("1  \n2  \n3  \n");
        editor.setCursorBufferPosition([1, 3]);
        editor2.setCursorBufferPosition([2, 3]);

        lumine.workspace.getActivePane().activateItem(editor);
        expect(lumine.workspace.getActiveTextEditor()).toBe(editor);
        await editor.save();
        expect(editor.getText()).toBe("1\n2  \n3\n");
      });

      it("[editor2 is activeEditor] remove WS with excluding active editor's cursor line", async () => {
        editor.insertText("1  \n2  \n3  \n");
        editor.setCursorBufferPosition([1, 3]);
        editor2.setCursorBufferPosition([2, 3]);

        lumine.workspace.getActivePane().activateItem(editor2);
        expect(lumine.workspace.getActiveTextEditor()).toBe(editor2);
        await editor2.save();
        expect(editor.getText()).toBe("1\n2\n3  \n");
      });

      it("[either editor nor editor2 is activeEditor] remove WS but doesn't exclude cursor line for non active editor", async () => {
        editor.insertText("1  \n2  \n3  \n");
        editor.setCursorBufferPosition([1, 3]);
        editor2.setCursorBufferPosition([1, 3]);

        const editor3 = await lumine.workspace.open();
        expect(lumine.workspace.getActiveTextEditor()).toBe(editor3);
        await editor.save();
        expect(editor.getText()).toBe("1\n2\n3\n"); // all trainling-WS were removed
      });
    });
  });

  describe("when 'whitespace.ignoreWhitespaceOnCurrentLine' is false", () => {
    beforeEach(() => lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", false));

    it("removes the whitespace from all lines, including the current lines", async () => {
      editor.insertText("1  \n2  \n3  \n");
      editor.setCursorBufferPosition([1, 3]);
      editor.addCursorAtBufferPosition([2, 3]);
      await editor.save();
      expect(editor.getText()).toBe("1\n2\n3\n");
    });
  });

  describe("when 'whitespace.ignoreWhitespaceOnlyLines' is false", () => {
    beforeEach(() => lumine.config.set("whitespace.ignoreWhitespaceOnlyLines", false));

    it("removes the whitespace from all lines, including the whitespace-only lines", async () => {
      editor.insertText("1  \n2\t  \n\t \n3\n");

      // move cursor to bottom for preventing effect of whitespace.ignoreWhitespaceOnCurrentLine
      editor.moveToBottom();
      await editor.save();
      expect(editor.getText()).toBe("1\n2\n\n3\n");
    });
  });

  describe("when 'whitespace.ignoreWhitespaceOnlyLines' is true", () => {
    beforeEach(() => lumine.config.set("whitespace.ignoreWhitespaceOnlyLines", true));

    it("removes the whitespace from all lines, excluding the whitespace-only lines", async () => {
      editor.insertText("1  \n2\t  \n\t \n3\n");

      // move cursor to bottom for preventing effect of whitespace.ignoreWhitespaceOnCurrentLine
      editor.moveToBottom();
      await editor.save();
      expect(editor.getText()).toBe("1\n2\n\t \n3\n");
    });
  });

  describe("when 'whitespace.ensureSingleTrailingNewline' is true", () => {
    beforeEach(() => lumine.config.set("whitespace.ensureSingleTrailingNewline", true));

    it("adds a trailing newline when there is no trailing newline", async () => {
      editor.insertText("foo");
      await editor.save();
      expect(editor.getText()).toBe("foo\n");
    });

    it("removes extra trailing newlines and only keeps one", async () => {
      editor.insertText("foo\n\n\n\n");
      await editor.save();
      expect(editor.getText()).toBe("foo\n");
    });

    it("leaves a buffer with a single trailing newline untouched", async () => {
      editor.insertText("foo\nbar\n");
      await editor.save();
      expect(editor.getText()).toBe("foo\nbar\n");
    });

    it("leaves an empty buffer untouched", () => {
      editor.insertText("");
      editor.save();
      expect(editor.getText()).toBe("");
    });

    it("leaves a buffer that is a single newline untouched", () => {
      editor.insertText("\n");
      editor.save();
      expect(editor.getText()).toBe("\n");
    });

    it("does not move the cursor when the new line is added", async () => {
      editor.insertText("foo\nboo");
      editor.setCursorBufferPosition([0, 3]);
      await editor.save();
      expect(editor.getText()).toBe("foo\nboo\n");
      expect(editor.getCursorBufferPosition()).toEqual([0, 3]);
    });

    it("preserves selections when saving on last line", async () => {
      editor.insertText("foo");
      editor.setCursorBufferPosition([0, 0]);
      editor.selectToEndOfLine();
      const originalSelectionRange = editor.getLastSelection().getBufferRange();
      await editor.save();
      const newSelectionRange = editor.getLastSelection().getBufferRange();
      expect(originalSelectionRange).toEqual(newSelectionRange);
    });

    for (const large of [false, true]) {
      it(`keeps the viewport when adding the final newline to a ${large ? "large" : "small"} file`, async () => {
        lumine.config.set("whitespace.removeTrailingWhitespace", false);
        jasmine.attachToDOM(lumine.workspace.getElement());
        const element = editor.getElement();
        const component = element.getComponent();
        element.setUpdatedSynchronously(false);
        element.style.height = "500px";
        element.style.width = "800px";
        editor.setSoftWrapped(false);
        const line = large ? "x".repeat(4500) : "line of text";
        const text = Array.from({ length: 240 }, () => line).join("\n");
        editor.setText(text);
        editor.setSelectedBufferRange(
          [
            [10, 1],
            [10, 4],
          ],
          { reversed: true, autoscroll: false },
        );
        editor.addSelectionForBufferRange(
          [
            [239, 1],
            [239, line.length],
          ],
          { autoscroll: false },
        );
        component.updateSync();
        element.setScrollTop(component.pixelPositionAfterBlocksForRow(100) + 2.5);
        component.updateSync();
        const selections = editor.getSelectedBufferRanges();
        const scrollTop = element.getScrollTop();
        expect(editor.getFirstVisibleScreenRow()).toBe(100);

        await editor.save();
        component.updateSync();
        expect(editor.getText()).toBe(`${text}\n`);
        expect(editor.getSelectedBufferRanges()).toEqual(selections);
        expect(editor.getSelections().map((selection) => selection.isReversed())).toEqual([
          true,
          false,
        ]);
        expect(element.getScrollTop()).toBeCloseTo(scrollTop, 5);
      });
    }
  });

  describe("when 'whitespace.ensureSingleTrailingNewline' is false", () => {
    beforeEach(() => lumine.config.set("whitespace.ensureSingleTrailingNewline", false));

    it("does not add trailing newline if ensureSingleTrailingNewline is false", () => {
      editor.insertText("no trailing newline");
      editor.save();
      expect(editor.getText()).toBe("no trailing newline");
    });
  });

  describe("GFM whitespace trimming", () => {
    describe("when keepMarkdownLineBreakWhitespace is true", () => {
      beforeEach(async () => {
        lumine.config.set("whitespace.removeTrailingWhitespace", true);
        lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", false);
        lumine.config.set("whitespace.keepMarkdownLineBreakWhitespace", true);

        await lumine.packages.activatePackage("language-gfm");

        editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
      });

      it("trims GFM text with a single space", async () => {
        editor.insertText("foo \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("foo\nline break!\n");
      });

      it("leaves GFM text with double spaces alone", async () => {
        editor.insertText("foo  \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("foo  \nline break!\n");
      });

      it("leaves GFM text with a more than two spaces", async () => {
        editor.insertText("foo   \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("foo   \nline break!\n");
      });

      it("trims empty lines", async () => {
        editor.insertText("foo\n  ");
        await editor.save();
        expect(editor.getText()).toBe("foo\n");

        editor.setText("foo\n ");
        await editor.save();
        expect(editor.getText()).toBe("foo\n");
      });

      it("respects 'whitespace.ignoreWhitespaceOnCurrentLine' setting", async () => {
        lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", true);

        editor.insertText("foo \nline break!");
        editor.setCursorBufferPosition([0, 4]);
        await editor.save();
        expect(editor.getText()).toBe("foo \nline break!\n");
      });

      it("respects 'whitespace.ignoreWhitespaceOnlyLines' setting", async () => {
        lumine.config.set("whitespace.ignoreWhitespaceOnlyLines", true);

        editor.insertText("\t \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("\t \nline break!\n");
      });
    });

    describe("when keepMarkdownLineBreakWhitespace is false", () => {
      beforeEach(async () => {
        lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", false);
        lumine.config.set("whitespace.keepMarkdownLineBreakWhitespace", false);

        await lumine.packages.activatePackage("language-gfm");

        editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
      });

      it("trims GFM text with a single space", async () => {
        editor.insertText("foo \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("foo\nline break!\n");
      });

      it("trims GFM text with two spaces", async () => {
        editor.insertText("foo  \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("foo\nline break!\n");
      });

      it("trims GFM text with a more than two spaces", async () => {
        editor.insertText("foo   \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("foo\nline break!\n");
      });

      it("trims empty lines", async () => {
        editor.insertText("foo\n  ");
        await editor.save();
        expect(editor.getText()).toBe("foo\n");

        editor.setText("foo\n ");
        await editor.save();
        expect(editor.getText()).toBe("foo\n");
      });

      it("respects 'whitespace.ignoreWhitespaceOnCurrentLine' setting", async () => {
        lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", true);

        editor.insertText("foo \nline break!");
        editor.setCursorBufferPosition([0, 4]);
        await editor.save();
        expect(editor.getText()).toBe("foo \nline break!\n");
      });

      it("respects 'whitespace.ignoreWhitespaceOnlyLines' setting", async () => {
        lumine.config.set("whitespace.ignoreWhitespaceOnlyLines", true);

        editor.insertText("\t \nline break!");
        await editor.save();
        expect(editor.getText()).toBe("\t \nline break!\n");
      });
    });
  });

  describe("when the editor is split", () => {
    async function splitEditor() {
      const { pane, item } = await lumine.workspace.copyPaneItem(editor, {
        sourcePane: lumine.workspace.paneForItem(editor),
        splitDirection: "right",
      });
      pane.activate();
      expect(lumine.workspace.getActiveTextEditor()).toBe(item);
      expect(item.getBuffer()).toBe(buffer);
      return item;
    }

    for (const large of [false, true]) {
      it(`cleans a ${large ? "large" : "small"} split buffer once and preserves every EOF selection`, async () => {
        const { whitespace } = lumine.packages.getActivePackage("whitespace").mainModule;
        const split = await splitEditor();
        const prefix = large ? "x".repeat(1024 * 1024 + 1) : "x";
        const text = prefix + "   \nkept   \nend";
        editor.setText(text);
        editor.setCursorBufferPosition([2, 3]);
        split.setSelectedBufferRange(
          [
            [2, 0],
            [2, 3],
          ],
          { reversed: true },
        );
        split.addCursorAtBufferPosition([1, 2]);
        const selected = split.getSelectedBufferRanges();
        const trim = spyOn(whitespace, "removeTrailingWhitespace").and.callThrough();
        const newline = spyOn(whitespace, "ensureSingleTrailingNewline").and.callThrough();
        buffer.clearUndoStack();

        await editor.save();

        expect(trim).toHaveBeenCalledTimes(1);
        expect(trim.calls.first().args[0]).toBe(split);
        expect(newline).toHaveBeenCalledTimes(1);
        expect(buffer.getText()).toBe(prefix + "\nkept   \nend\n");
        expect(editor.getCursorBufferPosition()).toEqual([2, 3]);
        expect(split.getSelectedBufferRanges()).toEqual(selected);
        expect(split.getSelections()[0].isReversed()).toBeTrue();
        editor.undo();
        expect(buffer.getText()).toBe(text);
        expect(buffer.undo()).toBeFalse();
      });
    }

    it("respects the active view's read-only policy and releases a one-time preserve", async () => {
      const split = await splitEditor();
      const text = "first   \nlast";
      editor.setText(text);
      split.setCursorBufferPosition([1, 0]);
      split.setReadOnly(true);
      buffer.clearUndoStack();
      await split.save();
      expect(buffer.getText()).toBe(text);
      expect(buffer.undo()).toBeFalse();

      split.setReadOnly(false);
      await lumine.commands.dispatch(
        editor.getElement(),
        "whitespace:save-with-trailing-whitespace",
      );
      expect(buffer.getText()).toBe(text + "\n");
      await split.save();
      expect(buffer.getText()).toBe("first\nlast\n");
    });

    it("cleans inserted blank lines in both views and keeps one save hook after closing one", async () => {
      const { whitespace } = lumine.packages.getActivePackage("whitespace").mainModule;
      const split = await splitEditor();
      for (const target of [editor, split]) {
        target.setText("  ");
        target.setCursorBufferPosition([0, 2]);
        await target.insertNewline();
        expect(buffer.getText()).toBe("\n");
      }
      editor.destroy();
      split.setText("first   \nlast");
      split.setCursorBufferPosition([1, 0]);
      const trim = spyOn(whitespace, "removeTrailingWhitespace").and.callThrough();
      await split.save();
      expect(trim).toHaveBeenCalledTimes(1);
      expect(buffer.getText()).toBe("first\nlast\n");
    });

    it("does not throw exceptions when the editor is saved after the split is closed (regression)", async () => {
      (
        await lumine.workspace.copyPaneItem(lumine.workspace.getActivePane().getActiveItem(), {
          sourcePane: lumine.workspace.getActivePane(),
          splitDirection: "right",
        })
      ).pane;
      lumine.workspace.getPanes()[0].destroyItems();

      editor = lumine.workspace.getActivePaneItem();
      editor.setText("test");
      await editor.save();
      expect(editor.getText()).toBe("test\n");
    });
  });

  describe("when deactivated", () =>
    it("does not remove trailing whitespace from editors opened after deactivation", async () => {
      lumine.config.set("whitespace.removeTrailingWhitespace", true);
      await lumine.packages.deactivatePackage("whitespace");

      editor.setText("foo \n");
      await editor.save();
      expect(editor.getText()).toBe("foo \n");

      await lumine.workspace.open("sample2.txt");

      editor = lumine.workspace.getActiveTextEditor();
      editor.setText("foo \n");
      await editor.save();
      expect(editor.getText()).toBe("foo \n");
    }));

  describe("when the 'whitespace:remove-trailing-whitespace' command is run", () => {
    beforeEach(() => buffer.setText("foo   \nbar\t   \n\nbaz"));

    it("removes the trailing whitespace in the active editor", () => {
      lumine.commands.dispatch(editor.getElement(), "whitespace:remove-trailing-whitespace");
      expect(buffer.getText()).toBe("foo\nbar\n\nbaz");
    });

    it("does not attempt to remove whitespace when the package is deactivated", async () => {
      await lumine.packages.deactivatePackage("whitespace");
      expect(buffer.getText()).toBe("foo   \nbar\t   \n\nbaz");
    });
  });

  describe("when the 'whitespace:save-with-trailing-whitespace' command is run", () => {
    beforeEach(() => {
      lumine.config.set("whitespace.removeTrailingWhitespace", true);
      lumine.config.set("whitespace.ignoreWhitespaceOnCurrentLine", false);
      lumine.config.set("whitespace.ensureSingleTrailingNewline", false);
      buffer.setText("foo   \nbar\t   \n\nbaz");
    });

    it("saves the file without removing any trailing whitespace", async () => {
      const saved = new Promise((resolve) => buffer.onDidSave(resolve));
      lumine.commands.dispatch(editor.getElement(), "whitespace:save-with-trailing-whitespace");
      await saved;

      expect(buffer.getText()).toBe("foo   \nbar\t   \n\nbaz");
      expect(buffer.getFileState()).toBe("unmodified");
    });

    it("restores normal trimming after a failed save", async () => {
      const save = spyOn(editor, "save").and.rejectWith(new Error("Save failed"));
      await expectAsync(
        lumine.commands.dispatch(editor.getElement(), "whitespace:save-with-trailing-whitespace"),
      ).toBeRejectedWithError("Save failed");

      save.and.callThrough();
      await editor.save();
      expect(buffer.getText()).toBe("foo\nbar\n\nbaz");
    });

    it("keeps trimming other buffers while a preserving save is pending", async () => {
      let finishSave;
      spyOn(editor, "save").and.returnValue(
        new Promise((resolve) => {
          finishSave = resolve;
        }),
      );
      const preservingSave = lumine.commands.dispatch(
        editor.getElement(),
        "whitespace:save-with-trailing-whitespace",
      );

      const otherEditor = await lumine.workspace.open("sample.txt");
      otherEditor.setText("other   \n");
      await otherEditor.save();
      expect(otherEditor.getText()).toBe("other\n");

      finishSave();
      await preservingSave;
    });

    it("preserves whitespace until an untitled file finishes Save As", async () => {
      const untitledEditor = await lumine.workspace.open();
      untitledEditor.setText("untitled   \n");
      const pane = lumine.workspace.getCenter().getActivePane();
      spyOn(pane, "saveActiveItemAs").and.callFake(async () => {
        await Promise.resolve();
        await untitledEditor.saveAs(path.join(lumine.project.getPaths()[0], "untitled.txt"));
      });

      await lumine.commands.dispatch(
        untitledEditor.getElement(),
        "whitespace:save-with-trailing-whitespace",
      );
      expect(untitledEditor.getText()).toBe("untitled   \n");
      untitledEditor.setText("normal   \n");
      await untitledEditor.save();
      expect(untitledEditor.getText()).toBe("normal\n");
    });
  });

  describe("when the 'whitespace:save-without-trailing-whitespace' command is run", () => {
    beforeEach(() => {
      lumine.config.set("whitespace.removeTrailingWhitespace", false);
      lumine.config.set("whitespace.ensureSingleTrailingNewline", false);
      buffer.setText("foo   \nbar\t   \n\nbaz");
    });

    it("saves the file and removes any trailing whitespace", async () => {
      const saved = new Promise((resolve) => buffer.onDidSave(resolve));
      lumine.commands.dispatch(editor.getElement(), "whitespace:save-without-trailing-whitespace");
      await saved;

      expect(buffer.getText()).toBe("foo\nbar\n\nbaz");
      expect(buffer.getFileState()).toBe("unmodified");
    });
  });

  describe("when the 'whitespace:convert-tabs-to-spaces' command is run", () => {
    it("preserves every leading tab's indentation width", () => {
      editor.setTabLength(3);
      buffer.setText("\t\ta\n\t\t\tb\ninside\t\ttabs");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-tabs-to-spaces");
      expect(buffer.getText()).toBe("      a\n         b\ninside\t\ttabs");
    });

    it("removes leading \\t characters and replaces them with spaces using the configured tab length", () => {
      editor.setTabLength(2);
      buffer.setText("\ta\n\t\nb\t\nc\t\td");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-tabs-to-spaces");
      expect(buffer.getText()).toBe("  a\n  \nb\t\nc\t\td");

      editor.setTabLength(3);
      buffer.setText("\ta\n\t\nb\t\nc\t\td");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-tabs-to-spaces");
      expect(buffer.getText()).toBe("   a\n   \nb\t\nc\t\td");
    });

    it("changes the tab type to soft tabs", () => {
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-tabs-to-spaces");
      expect(editor.getSoftTabs()).toBe(true);
    });
  });

  describe("when the 'whitespace:convert-spaces-to-tabs' command is run", () => {
    it("removes leading space characters and replaces them with hard tabs", () => {
      editor.setTabLength(2);
      buffer.setText("   a\n  \nb  \nc    d");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-spaces-to-tabs");
      expect(buffer.getText()).toBe("\t a\n\t\nb  \nc    d");

      editor.setTabLength(3);
      buffer.setText("     a\n   \nb   \nc      d");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-spaces-to-tabs");
      expect(buffer.getText()).toBe("\t  a\n\t\nb   \nc      d");
    });

    it("handles mixed runs of tabs and spaces correctly", () => {
      editor.setTabLength(4);
      buffer.setText("     \t    \t\ta   ");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-spaces-to-tabs");
      expect(buffer.getText()).toBe("\t\t\t\t\ta   ");
    });

    it("changes the tab type to hard tabs", () => {
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-spaces-to-tabs");
      expect(editor.getSoftTabs()).toBe(false);
    });

    it("changes the tab length to user's tab-size", () => {
      editor.setTabLength(4);
      buffer.setText("    ");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-spaces-to-tabs");
      expect(editor.getTabLength()).toBe(2);
    });
  });

  describe("when the 'whitespace:convert-all-tabs-to-spaces' command is run", () => {
    it("removes all \\t characters and replaces them with spaces using the configured tab length", () => {
      editor.setTabLength(2);
      buffer.setText("\ta\n\t\nb\t\nc\t\td");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-all-tabs-to-spaces");
      expect(buffer.getText()).toBe("  a\n  \nb  \nc    d");

      editor.setTabLength(3);
      buffer.setText("\ta\n\t\nb\t\nc\t\td");
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-all-tabs-to-spaces");
      expect(buffer.getText()).toBe("   a\n   \nb   \nc      d");
    });

    it("changes the tab type to soft tabs", () => {
      lumine.commands.dispatch(editor.getElement(), "whitespace:convert-all-tabs-to-spaces");
      expect(editor.getSoftTabs()).toBe(true);
    });
  });
});
