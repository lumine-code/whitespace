const { CompositeDisposable } = require("lumine");

// Try each run only at its start. Retrying every suffix of a long indent
// before a non-space character would make this synchronous path quadratic.
const TRAILING_WHITESPACE_REGEX = /(?<![ \t])[ \t]+(?=\r?$)/g;
const LARGE_TEXT_UNITS = 1024 * 1024;
const commandEditor = (event) =>
  lumine.workspace.getTextEditorForElement(event?.target, { includeMini: false });

function canClean(editor) {
  return (
    editor != null &&
    !editor.isDestroyed() &&
    !editor.isReadOnly() &&
    editor.getGrammar() !== lumine.grammars.nullGrammar
  );
}

// The usual row finishes synchronously. Very long whitespace-only rows yield
// between bounded reads instead of blocking the renderer inside a predicate.
function trailingStartFor(source, start, end, signal) {
  let position = end;
  const scan = () => {
    const deadline = performance.now() + 4;
    while (position > start) {
      signal.throwIfAborted();
      const chunkStart = Math.max(start, position - 16384);
      const chunk = source.slice(chunkStart, position);
      for (let index = chunk.length - 1; index >= 0; index--) {
        const code = chunk.charCodeAt(index);
        if (code !== 32 && code !== 9) return chunkStart + index + 1;
      }
      position = chunkStart;
      if (performance.now() >= deadline)
        return new Promise((resolve) => setTimeout(resolve, 0)).then(scan);
    }
    return position;
  };
  return scan();
}

module.exports = class Whitespace {
  constructor() {
    this.watchedEditors = new WeakSet();
    this.preservingSaves = new WeakMap();
    this.pendingChanges = new Set();
    this.subscriptions = new CompositeDisposable();

    this.subscriptions.add(
      lumine.workspace.observeTextEditorBuffers((buffer, getEditor, getEditors) =>
        buffer.onWillSave(() => this.prepareSave(getEditor, getEditors)),
      ),
      lumine.workspace.observeTextEditors((editor) => this.watchInsertions(editor)),
    );

    this.subscriptions.add(
      lumine.commands.add("lumine-text-editor:not([mini]):not([readonly])", {
        "whitespace:remove-trailing-whitespace": {
          description: "Strip the trailing spaces from every line in the file.",
          didDispatch: (event) => {
            let editor = commandEditor(event);
            if (editor) {
              return this.removeTrailingWhitespace(editor, editor.getGrammar().scopeName);
            }
          },
        },

        "whitespace:save-with-trailing-whitespace": {
          description: "Save this once without stripping the trailing spaces.",
          didDispatch: (event) => {
            const editor = commandEditor(event);
            if (editor) return this.saveWithoutAutomaticTrim(editor);
          },
        },

        "whitespace:save-without-trailing-whitespace": {
          description: "Strip the trailing spaces and save, whatever the setting says.",
          didDispatch: (event) => {
            const editor = commandEditor(event);
            if (editor) return this.trimAndSave(editor);
          },
        },

        "whitespace:convert-tabs-to-spaces": {
          description: "Turn the tabs that indent each line into spaces.",
          didDispatch: (event) => {
            let editor = commandEditor(event);

            if (editor) {
              return this.convertTabsToSpaces(editor);
            }
          },
        },

        "whitespace:convert-spaces-to-tabs": {
          description: "Turn the spaces that indent each line into tabs.",
          didDispatch: (event) => {
            let editor = commandEditor(event);

            if (editor) {
              return this.convertSpacesToTabs(editor);
            }
          },
        },

        "whitespace:convert-all-tabs-to-spaces": {
          description: "Turn every tab into spaces, not only the indentation.",
          didDispatch: (event) => {
            let editor = commandEditor(event);

            if (editor) {
              return this.convertTabsToSpaces(editor, true);
            }
          },
        },
      }),
    );
  }

  destroy() {
    for (const controller of this.pendingChanges) controller.abort();
    this.pendingChanges.clear();
    return this.subscriptions.dispose();
  }

  saveEditor(editor) {
    if (editor.getPath()) return editor.save();
    const pane =
      lumine.workspace.paneForItem(editor) ?? lumine.workspace.getCenter().getActivePane();
    return pane.getActiveItem() === editor ? pane.saveActiveItemAs() : pane.saveItemAs(editor);
  }

  async saveWithoutAutomaticTrim(editor) {
    const buffer = editor.getBuffer();
    this.preservingSaves.set(buffer, (this.preservingSaves.get(buffer) || 0) + 1);
    try {
      return await this.saveEditor(editor);
    } finally {
      const pending = this.preservingSaves.get(buffer) - 1;
      if (pending) this.preservingSaves.set(buffer, pending);
      else this.preservingSaves.delete(buffer);
    }
  }

  async trimAndSave(editor) {
    const buffer = editor.getBuffer();
    const pathRevision = buffer.getPathRevision();
    await this.removeTrailingWhitespace(editor, editor.getGrammar().scopeName);
    if (
      this.subscriptions.disposed ||
      editor.isDestroyed() ||
      editor.isReadOnly() ||
      editor.getBuffer() !== buffer ||
      buffer.getPathRevision() !== pathRevision
    )
      return false;
    return this.saveWithoutAutomaticTrim(editor);
  }

  prepareSave(getEditor, getEditors) {
    const editor = getEditor();
    if (!canClean(editor)) return;
    const buffer = editor.getBuffer();
    const scope = editor.getRootScopeDescriptor();
    const trim =
      !this.preservingSaves.has(buffer) &&
      lumine.config.get("whitespace.removeTrailingWhitespace", { scope });
    const newline = lumine.config.get("whitespace.ensureSingleTrailingNewline", { scope });
    if (!trim && !newline) return;
    if (trim && buffer.getLength() > LARGE_TEXT_UNITS)
      return this.trimLargeSave(editor, getEditor, getEditors, newline);
    return buffer.transact(() => {
      if (trim) this.removeTrailingWhitespace(editor, editor.getGrammar().scopeName);
      if (newline) this.ensureSingleTrailingNewline(editor, getEditors);
    });
  }

  watchInsertions(editor) {
    if (this.watchedEditors.has(editor)) return;
    const subscriptions = new CompositeDisposable(
      editor.onWillPublishTextInsertion((event) => {
        const source = event.textSource;
        if (source && source.length > 2) return;
        const text = source ? source.slice(0, source.length) : event.text;
        if ((text !== "\n" && text !== "\r\n") || !canClean(editor)) return;
        // Worker-backed insertions target a private draft until publication.
        const row = event.range.start.row;
        if (!event.editor.getBuffer().isRowBlank(row)) return;
        const scope = editor.getRootScopeDescriptor();
        if (
          lumine.config.get("whitespace.removeTrailingWhitespace", { scope }) &&
          !lumine.config.get("whitespace.ignoreWhitespaceOnlyLines", { scope })
        )
          event.editor.setIndentationForBufferRow(row, 0);
      }),
      editor.onDidDestroy(() => {
        this.watchedEditors.delete(editor);
        this.subscriptions.remove(subscriptions);
        subscriptions.dispose();
      }),
    );
    this.subscriptions.add(subscriptions);
    this.watchedEditors.add(editor);
  }

  removeTrailingWhitespace(editor, grammarScopeName, options = {}) {
    const buffer = editor.getBuffer();
    const scopeDescriptor = editor.getRootScopeDescriptor();

    const ignoreCurrentLine = lumine.config.get("whitespace.ignoreWhitespaceOnCurrentLine", {
      scope: scopeDescriptor,
    });
    // Saving a background buffer has no active cursor rows to protect.
    const activeEditor = ignoreCurrentLine && lumine.workspace.getActiveTextEditor();
    const cursorRows = new Set();
    if (activeEditor && activeEditor.getBuffer() === buffer) {
      for (const cursor of activeEditor.getCursors()) cursorRows.add(cursor.getBufferRow());
    }

    const ignoreWhitespaceOnlyLines = lumine.config.get("whitespace.ignoreWhitespaceOnlyLines", {
      scope: scopeDescriptor,
    });

    const keepMarkdownLineBreakWhitespace =
      (grammarScopeName === "source.gfm" || grammarScopeName === "text.md") &&
      lumine.config.get("whitespace.keepMarkdownLineBreakWhitespace");

    if (buffer.getLength() > LARGE_TEXT_UNITS) {
      const source = buffer.getTextSnapshot();
      let lastRow = -1,
        trailingStart = 0,
        lineStart = 0,
        lineEnd = 0;
      return this.replaceLarge(editor, /[ \t]{1,32768}/g, "", {
        ...options,
        shouldReplace: ({ start }, signal) => {
          const { row } = source.positionAt(start);
          const eligible = () =>
            start >= trailingStart &&
            !cursorRows.has(row) &&
            !(ignoreWhitespaceOnlyLines && trailingStart === lineStart) &&
            !(
              keepMarkdownLineBreakWhitespace &&
              trailingStart > lineStart &&
              lineEnd - trailingStart >= 2
            );
          if (row !== lastRow) {
            lastRow = row;
            lineStart = source.lineStart(row);
            lineEnd = row + 1 < source.lineCount ? source.lineStart(row + 1) - 1 : source.length;
            if (source.charCodeAt(lineEnd - 1) === 13) lineEnd--;
            const result = trailingStartFor(source, lineStart, lineEnd, signal);
            if (result?.then)
              return result.then((position) => {
                trailingStart = position;
                return eligible();
              });
            trailingStart = result;
          }
          return eligible();
        },
      });
    }

    const edits = [];
    const ranges = buffer.findAllSync(TRAILING_WHITESPACE_REGEX);
    for (let i = 0, n = ranges.length; i < n; i++) {
      const range = ranges[i];
      const row = range.start.row;
      const trailingWhitespaceStart = ranges[i].start.column;
      if (cursorRows.has(row)) continue;
      if (ignoreWhitespaceOnlyLines && trailingWhitespaceStart === 0) continue;
      if (keepMarkdownLineBreakWhitespace) {
        const whitespaceLength = range.end.column - range.start.column;
        if (trailingWhitespaceStart > 0 && whitespaceLength >= 2) continue;
      }
      edits.push({ range, text: "" });
    }
    buffer.setTextInIndependentRanges(edits);
  }

  ensureSingleTrailingNewline(editor, getEditors = () => [editor]) {
    let row;
    let buffer = editor.getBuffer();
    let lastRow = buffer.getLastRow();

    if (buffer.lineLengthForRow(lastRow) === 0) {
      row = lastRow - 1;

      while (row > 0 && buffer.lineLengthForRow(row) === 0) row--;
      if (row + 1 < lastRow) buffer.deleteRows(row + 1, lastRow - 1);
    } else {
      // Appending can extend only selections ending at EOF. Preserve those
      // endpoints in every split, including views that did not start the save.
      const end = buffer.getEndPosition();
      const selections = [];
      for (const view of getEditors()) {
        for (const selection of view.getSelections()) {
          const range = selection.getBufferRange();
          if (range.end.isEqual(end))
            selections.push({ selection, range, reversed: selection.isReversed() });
        }
      }
      buffer.append("\n");
      for (const { selection, range, reversed } of selections) {
        if (!selection.getBufferRange().isEqual(range))
          selection.setBufferRange(range, { reversed, autoscroll: false, preserveFolds: true });
      }
    }
  }

  convertTabsToSpaces(editor, convertAllTabs) {
    let buffer = editor.getBuffer();
    let spacesText = new Array(editor.getTabLength() + 1).join(" ");
    let regex = convertAllTabs ? /\t/g : /^\t+/g;

    if (buffer.getLength() > LARGE_TEXT_UNITS) {
      const source = buffer.getTextSnapshot();
      let row = -1,
        leadingEnd = 0;
      return this.replaceLarge(editor, /\t{1,32768}/g, "", {
        shouldReplace: ({ start, end }) => {
          if (convertAllTabs) return true;
          const position = source.positionAt(start);
          if (position.row !== row) {
            row = position.row;
            leadingEnd = source.lineStart(row);
          }
          if (start !== leadingEnd) return false;
          leadingEnd = end;
          return true;
        },
        transformReplacement: (_replacement, match) => spacesText.repeat(match.length),
        afterChange: () => editor.setSoftTabs(true),
      });
    }

    buffer.setTextInIndependentRanges(
      lineEditsForMatches(buffer, regex, (text) => text.replace(/\t/g, spacesText)),
    );

    return editor.setSoftTabs(true);
  }

  convertSpacesToTabs(editor) {
    let buffer = editor.getBuffer();
    let scope = editor.getRootScopeDescriptor();
    let fileTabSize = editor.getTabLength();

    let userTabSize = lumine.config.get("editor.tabLength", {
      scope: scope,
    });

    let regex = new RegExp(" ".repeat(fileTabSize), "g");

    if (buffer.getLength() > LARGE_TEXT_UNITS) {
      const source = buffer.getTextSnapshot();
      let row = -1,
        leadingEnd = 0,
        remainder = 0,
        matchEnd = 0;
      return this.replaceLarge(editor, / {1,32768}|\t{1,32768}/g, "", {
        shouldReplace: ({ start, end }) => {
          const position = source.positionAt(start);
          if (position.row !== row) {
            row = position.row;
            leadingEnd = source.lineStart(row);
            remainder = 0;
          }
          if (start !== leadingEnd) return false;
          leadingEnd = matchEnd = end;
          return true;
        },
        transformReplacement: (_replacement, match) => {
          if (match[0] === "\t") return match;
          const count = remainder + match.length;
          const tabs = "\t".repeat(Math.floor(count / fileTabSize));
          remainder = count % fileTabSize;
          if (source.charCodeAt(matchEnd) === 32) return tabs;
          const suffix = source.charCodeAt(matchEnd) === 9 ? "" : " ".repeat(remainder);
          remainder = 0;
          return tabs + suffix;
        },
        afterChange: () => {
          editor.setSoftTabs(false);
          if (fileTabSize !== userTabSize) editor.setTabLength(userTabSize);
        },
      });
    }

    buffer.setTextInIndependentRanges(
      lineEditsForMatches(buffer, /^[ \t]+/g, (text) =>
        text.replace(regex, "\t").replace(/[ ]+\t/g, "\t"),
      ),
    );

    editor.setSoftTabs(false);

    if (fileTabSize !== userTabSize) {
      return editor.setTabLength(userTabSize);
    }
  }

  async replaceLarge(
    editor,
    regex,
    replacement,
    { isCurrent, afterChange, shouldReplace, ...options },
  ) {
    const buffer = editor.getBuffer();
    const pathRevision = buffer.getPathRevision();
    const controller = new AbortController();
    this.pendingChanges.add(controller);
    const abort = () => controller.abort();
    const current = () =>
      !controller.signal.aborted &&
      buffer.getPathRevision() === pathRevision &&
      (isCurrent
        ? isCurrent()
        : !editor.isDestroyed() && !editor.isReadOnly() && editor.getBuffer() === buffer);
    const lease = new CompositeDisposable(
      buffer.onDidDestroy(abort),
      buffer.onDidChangePath(abort),
    );
    try {
      const count = await buffer.replaceAllMatches(regex, replacement, {
        ...options,
        isCurrent: current,
        shouldReplace: shouldReplace && ((found) => shouldReplace(found, controller.signal)),
        signal: controller.signal,
        literalReplacement: true,
      });
      if (afterChange && current()) afterChange();
      return count;
    } finally {
      lease.dispose();
      this.pendingChanges.delete(controller);
    }
  }

  async trimLargeSave(editor, getEditor, getEditors, newline) {
    const buffer = editor.getBuffer();
    const pathRevision = buffer.getPathRevision();
    const before = buffer.getTextRevision();
    let trimmedRevision;
    await this.removeTrailingWhitespace(editor, editor.getGrammar().scopeName, {
      isCurrent: () => canClean(getEditor()),
      didCommit: () => {
        if (buffer.getTextRevision() !== before) trimmedRevision = buffer.getTextRevision();
      },
    });
    if (!newline || this.subscriptions.disposed || buffer.getPathRevision() !== pathRevision)
      return;
    const current = getEditor();
    if (!canClean(current) || current.getBuffer() !== buffer) return;
    const afterTrim = buffer.getTextRevision();
    buffer.transact(() => this.ensureSingleTrailingNewline(current, getEditors));
    // No checkpoint is retained while asynchronous work may be cancelled.
    // Reentrant user/listener edits must not be absorbed into this save group.
    if (afterTrim === trimmedRevision && buffer.getTextRevision() === afterTrim + 1)
      buffer.groupLastChanges();
  }
};

// Group matches in original coordinates before changing any text. In
// particular, converting all tabs must produce one independent edit per row.
function lineEditsForMatches(buffer, regex, transform) {
  const ranges = [];
  for (const range of buffer.findAllSync(regex)) {
    const previous = ranges.at(-1);
    if (previous && previous.start.row === range.start.row) previous.end = range.end;
    else ranges.push({ start: range.start, end: range.end });
  }
  return ranges.map((range) => ({ range, text: transform(buffer.getTextInRange(range)) }));
}
