# Markdown in BeCoder

BeCoder opens Markdown as source text by default, respects existing editor associations, and offers a separate Markdown preview. To use the visual editor, choose **Reopen Editor With > Markdown Editor**. The visual editor is available only in windows with `EditContext` support. Plain text (`.txt`) keeps its own editor.

## Reading and editing

The visual editor initially opens saved, nonempty documents in reading mode. `markdown.editor.initialMode` accepts `read` and `edit`; switching modes in the editor remembers your choice for future documents. Writable untitled and empty documents start in editing mode. Read-only documents stay protected. Heading links, Outline and breadcrumb navigation use the underlying Markdown text in either mode.

An automatic association with the visual editor applies up to and including 65,536 bytes. Larger files open as source. BeCoder counts unsaved text by its UTF-8 size; for a diff, either side can exceed the limit. Explicitly reopening a file with the visual editor bypasses this size check. Growing an open document does not switch editors. The separate preview has no such limit.

## Development

See [CONTRIBUTING.md](./CONTRIBUTING.md) for build and test commands.
