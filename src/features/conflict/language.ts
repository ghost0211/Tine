import type { Extension } from "@codemirror/state";

function extensionOf(path: string): string {
  const name = path.split("/").pop() ?? path;
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
}

/** Dynamically loads syntax highlighting only for the current file type. */
export async function loadLanguageExtension(
  path: string,
): Promise<Extension | null> {
  const ext = extensionOf(path);
  try {
    switch (ext) {
      case "js":
      case "jsx":
      case "mjs":
      case "cjs": {
        const { javascript } = await import("@codemirror/lang-javascript");
        return javascript({ jsx: ext === "jsx" });
      }
      case "ts":
      case "tsx":
      case "mts":
      case "cts": {
        const { javascript } = await import("@codemirror/lang-javascript");
        return javascript({ typescript: true, jsx: ext === "tsx" });
      }
      case "json": {
        const { json } = await import("@codemirror/lang-json");
        return json();
      }
      case "rs": {
        const { rust } = await import("@codemirror/lang-rust");
        return rust();
      }
      case "py": {
        const { python } = await import("@codemirror/lang-python");
        return python();
      }
      case "md":
      case "markdown": {
        const { markdown } = await import("@codemirror/lang-markdown");
        return markdown();
      }
      case "css": {
        const { css } = await import("@codemirror/lang-css");
        return css();
      }
      case "html":
      case "htm": {
        const { html } = await import("@codemirror/lang-html");
        return html();
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}
