import type * as monaco from 'monaco-editor'

/**
 * Shared Monaco editor options for the problem page
 * (src/pages/ProblemDetailPage.tsx).
 *
 * Paste investigation (Prompt 4.1, monaco-editor 0.58.0, verified against
 * the installed source in
 * node_modules/monaco-editor/esm/vs/editor/contrib/indentation/browser/indentation.js):
 *
 * - `autoIndent` defaults to `'full'`: pressing Enter auto-indents the new
 *   line from the language's indentation rules (Python `:` blocks, C++/Java
 *   brackets). That behaviour is wanted and is kept.
 * - Pasted text is re-indented by the `AutoIndentOnPaste` contribution,
 *   but ONLY when `autoIndentOnPaste` is true AND `autoIndent` is `'full'`.
 *   `autoIndentOnPaste` defaults to `false`, so a real clipboard paste is
 *   already inserted literally — but it is set explicitly here so the
 *   behaviour never depends on the default.
 * - The double-indentation seen in live testing came from SIMULATED
 *   typing, not a clipboard paste: the test typed a whole block
 *   character-by-character, so each Enter auto-indented the new line and
 *   the typed leading spaces stacked on top. That is normal editor
 *   behaviour (typing spaces after an auto-indent doubles them) and no
 *   configuration can fix it without disabling auto-indent — which the
 *   task forbids. The live regression test must therefore use a real
 *   paste (Ctrl+V / context menu), which this configuration keeps
 *   literal.
 * - `formatOnPaste` / `formatOnType` default to `false` and are set
 *   explicitly: a format pass on paste would rewrite the pasted
 *   indentation too.
 * - `detectIndentation` defaults to `true` and would let Monaco guess the
 *   tab width from the file content, overriding the configured `tabSize`.
 *   It is disabled so the configured width (4 for Python, 2 for C++/Java)
 *   is authoritative — Tab, Shift+Tab, and pasted indentation all use the
 *   same width, in every language.
 *
 * The "Format code" button (editor.action.formatDocument) is unaffected by
 * these options.
 */
export function getEditorOptions(
  languageKey: string,
): monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    minimap: { enabled: false },
    fontSize: 14,
    lineNumbers: 'on',
    tabSize: languageKey === 'python3' ? 4 : 2,
    insertSpaces: true,
    wordWrap: 'on',
    scrollBeyondLastLine: false,
    automaticLayout: true,
    // Enter keeps auto-indenting from the language rules.
    autoIndent: 'full',
    // Paste inserts the clipboard text verbatim — no second indent pass.
    autoIndentOnPaste: false,
    // Inert while autoIndentOnPaste is false; kept explicit so re-enabling
    // paste indentation cannot silently re-indent inside string literals.
    autoIndentOnPasteWithinString: false,
    // Never reformat on paste or while typing.
    formatOnPaste: false,
    formatOnType: false,
    // The configured tabSize above wins; never guess it from file content.
    detectIndentation: false,
  }
}
