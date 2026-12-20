import { useEffect, useRef } from "react";
import { EditorState, Transaction } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";

export type CodeEditorLanguage = "markdown" | "xml" | "text";

interface CodeEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  /** Validate and commit guarded documents synchronously before editor history can change. */
  commitChange?: (nextValue: string, previousValue: string) => boolean;
  onSave?: () => void;
  language?: CodeEditorLanguage;
  isMarkdown?: boolean;
}

interface XmlStreamState {
  inTag: boolean;
  inComment: boolean;
  inCdata: boolean;
}

const odXmlLanguage = StreamLanguage.define<XmlStreamState>({
  tokenTable: {
    tagName: tags.tagName,
    attributeName: tags.attributeName,
    attributeValue: tags.attributeValue,
    angleBracket: tags.angleBracket,
    comment: tags.comment,
    meta: tags.meta,
    string: tags.string,
    punctuation: tags.punctuation,
    processingInstruction: tags.processingInstruction,
    escape: tags.escape,
  },
  startState: () => ({ inTag: false, inComment: false, inCdata: false }),
  token(stream, state) {
    if (state.inComment) {
      if (stream.skipTo("-->")) {
        stream.match("-->");
        state.inComment = false;
      } else {
        stream.skipToEnd();
      }
      return "comment";
    }

    if (state.inCdata) {
      if (stream.skipTo("]]>")) {
        stream.match("]]>");
        state.inCdata = false;
      } else {
        stream.skipToEnd();
      }
      return "string";
    }

    if (state.inTag) {
      if (stream.eatSpace()) return null;
      if (stream.match("/>") || stream.eat(">")) {
        state.inTag = false;
        return "angleBracket";
      }
      if (stream.eat("=")) {
        return "punctuation";
      }
      const ch = stream.peek();
      if (ch === '"' || ch === "'") {
        stream.next();
        while (!stream.eol()) {
          if (stream.next() === ch) break;
        }
        return "attributeValue";
      }
      if (stream.match(/^[A-Za-z_][A-Za-z0-9_.:-]*/)) {
        return "attributeName";
      }
      stream.next();
      return null;
    }

    if (stream.match("<!--")) {
      state.inComment = true;
      return "comment";
    }

    if (stream.match("<![CDATA[")) {
      state.inCdata = true;
      return "meta";
    }

    if (stream.match(/^<\?[^?]*(?:\?(?!>)[^?]*)*\?>/)) {
      return "processingInstruction";
    }

    if (stream.match(/^<\/?[A-Za-z_][A-Za-z0-9_.:-]*/)) {
      state.inTag = true;
      return "tagName";
    }

    if (stream.match(/^&(?:[A-Za-z0-9]+|#[0-9]+|#x[0-9a-fA-F]+);/)) {
      return "escape";
    }

    stream.next();
    while (!stream.eol()) {
      const next = stream.peek();
      if (next === "<" || next === "&") break;
      stream.next();
    }
    return null;
  },
});

const quietPrecisionHighlight = HighlightStyle.define([
  { tag: tags.heading, color: "#3730A3", fontWeight: "600" },
  { tag: tags.heading1, color: "#312E81", fontWeight: "700" },
  { tag: tags.heading2, color: "#3730A3", fontWeight: "600" },
  { tag: tags.heading3, color: "#4338CA", fontWeight: "600" },
  { tag: tags.strong, fontWeight: "600", color: "#18181B" },
  { tag: tags.emphasis, fontStyle: "italic", color: "#3F3F46" },
  { tag: tags.strikethrough, color: "#71717A", textDecoration: "line-through" },
  { tag: tags.quote, color: "#52525B", fontStyle: "italic" },
  {
    tag: tags.monospace,
    color: "#4338CA",
    backgroundColor: "#F4F4F5",
    borderRadius: "4px",
  },
  {
    tag: [tags.link, tags.url],
    color: "#4F46E5",
    textDecoration: "underline",
  },
  { tag: tags.list, color: "#6366F1" },
  { tag: tags.tagName, color: "#4338CA", fontWeight: "600" },
  { tag: tags.attributeName, color: "#0369A1" },
  { tag: [tags.attributeValue, tags.string], color: "#047857" },
  { tag: tags.angleBracket, color: "#71717A" },
  { tag: tags.comment, color: "#A1A1AA", fontStyle: "italic" },
  { tag: tags.escape, color: "#B45309", fontWeight: "500" },
  {
    tag: [tags.processingInstruction, tags.meta, tags.punctuation],
    color: "#A1A1AA",
  },
  { tag: tags.contentSeparator, color: "#D4D4D8" },
]);

export function CodeEditor({
  value,
  onChange,
  commitChange,
  onSave,
  language,
  isMarkdown = true,
}: CodeEditorProps) {
  const effectiveLang: CodeEditorLanguage =
    language ?? (isMarkdown ? "markdown" : "text");

  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const commitRef = useRef(commitChange);
  const syncing = useRef(false);
  const onSaveRef = useRef(onSave);
  const debounceTimer = useRef<number | null>(null);
  const isInternalUpdate = useRef(false);

  onChangeRef.current = onChange;
  commitRef.current = commitChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const extensions = [
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      history(),
      EditorView.lineWrapping,
      keymap.of([
        ...defaultKeymap,
        ...historyKeymap,
        {
          key: "Mod-s",
          run: () => {
            onSaveRef.current?.();
            return true;
          },
        },
      ]),
      syntaxHighlighting(quietPrecisionHighlight),
      EditorView.theme({
        "&": {
          height: "100%",
          fontSize: "13.5px",
          backgroundColor: "#FFFFFF",
          color: "#18181B",
        },
        "&.cm-focused": {
          outline: "none",
        },
        ".cm-scroller": {
          fontFamily:
            '"JetBrains Mono", "Cascadia Code", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "PingFang SC", "Microsoft YaHei UI", monospace',
          lineHeight: "1.75",
          padding: "16px 0",
        },
        ".cm-content": {
          padding: "0 24px 48px 16px",
          caretColor: "#4F46E5",
        },
        ".cm-gutters": {
          backgroundColor: "#FAFAFB",
          color: "#A1A1AA",
          borderRight: "1px solid rgba(228, 228, 231, 0.75)",
          fontSize: "12px",
          fontVariantNumeric: "tabular-nums",
          paddingLeft: "6px",
          paddingRight: "6px",
        },
        ".cm-lineNumbers .cm-gutterElement": {
          minWidth: "34px",
          padding: "0 8px 0 6px",
        },
        ".cm-activeLine": {
          backgroundColor: "rgba(244, 244, 245, 0.65)",
        },
        ".cm-activeLineGutter": {
          backgroundColor: "rgba(244, 244, 245, 0.85)",
          color: "#52525B",
          fontWeight: "500",
        },
        ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection":
          {
            backgroundColor: "rgba(99, 102, 241, 0.14)",
          },
        ".cm-cursor, .cm-dropCursor": {
          borderLeftColor: "#4F46E5",
          borderLeftWidth: "1.5px",
        },
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !commitRef.current && !syncing.current) {
          const text = update.state.doc.toString();
          isInternalUpdate.current = true;
          if (debounceTimer.current) {
            window.clearTimeout(debounceTimer.current);
          }
          debounceTimer.current = window.setTimeout(() => {
            debounceTimer.current = null;
            onChangeRef.current(text);
          }, 120);
        }
      }),
    ];

    if (effectiveLang === "markdown") {
      extensions.push(markdown());
    } else if (effectiveLang === "xml") {
      extensions.push(odXmlLanguage);
    }

    const state = EditorState.create({
      doc: value,
      extensions,
    });

    const view = new EditorView({
      state,
      parent: el,
      dispatchTransactions(transactions, editor) {
        const last = transactions[transactions.length - 1];
        if (!syncing.current && commitRef.current && transactions.some(t => t.docChanged) &&
            !commitRef.current(last.newDoc.toString(), editor.state.doc.toString())) return;
        editor.update(transactions);
      },
    });

    viewRef.current = view;

    return () => {
      if (debounceTimer.current) {
        window.clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
      view.destroy();
      viewRef.current = null;
    };
  }, [effectiveLang]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (isInternalUpdate.current) {
      isInternalUpdate.current = false;
      const cur = view.state.doc.toString();
      if (cur === value) return;
    }
    const cur = view.state.doc.toString();
    if (cur !== value) {
      if (debounceTimer.current) {
        window.clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
      syncing.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: cur.length, insert: value },
          ...(commitRef.current ? { annotations: Transaction.addToHistory.of(false) } : {}),
        });
      } finally {
        syncing.current = false;
      }
    }
  }, [value]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full overflow-hidden bg-white select-text"
    />
  );
}
