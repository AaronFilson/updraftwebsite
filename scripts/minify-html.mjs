// Linear-time HTML minifier for the site's static templates (no external dependencies).
// Strips HTML comments, normalises <!DOCTYPE html>, collapses runs of ASCII whitespace outside raw/preformatted
// elements (<script>, <style>, <pre>, <textarea>), and trims layout-insignificant spaces around structural tags
// while keeping inline phrasing spaces (e.g. "</a> and <a...>", "<span class='vh'> items</span>").

const STRUCTURAL_TAGS = new Set([
  "!doctype",
  "html",
  "head",
  "body",
  "meta",
  "link",
  "title",
  "style",
  "script",
  "noscript",
  "header",
  "footer",
  "nav",
  "main",
  "section",
  "article",
  "aside",
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "form",
  "fieldset",
  "legend",
  "picture",
  "source",
  "details",
  "summary",
  "dialog",
  "hr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "pre", "textarea"]);

const isAsciiSpace = (code) => code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
const isNameChar = (code) =>
  (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 45 || code === 33;

function findTagEnd(html, start) {
  let quote = 0;
  for (let i = start; i < html.length; i++) {
    const c = html.charCodeAt(i);
    if (quote) {
      if (c === quote) quote = 0;
    } else if (c === 34 || c === 39) {
      quote = c;
    } else if (c === 62) {
      return i;
    }
  }
  return -1;
}

function normalizeTag(raw) {
  let out = "";
  let quote = 0;
  let inSpace = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (quote) {
      out += raw[i];
      if (c === quote) quote = 0;
    } else if (isAsciiSpace(c)) {
      inSpace = true;
    } else {
      if (inSpace) {
        if (c !== 62 && !(c === 47 && raw.charCodeAt(i + 1) === 62)) out += " ";
        inSpace = false;
      }
      if (c === 34 || c === 39) quote = c;
      out += raw[i];
    }
  }
  return /^<!doctype\s+html>$/i.test(out) ? "<!doctype html>" : out;
}

function findRawClose(html, from, tagName) {
  const needle = `</${tagName}`;
  const lower = html.toLowerCase();
  let idx = from;
  while (idx < html.length) {
    const match = lower.indexOf(needle, idx);
    if (match === -1) return null;
    let after = match + needle.length;
    while (after < html.length && isAsciiSpace(html.charCodeAt(after))) after++;
    if (html.charCodeAt(after) === 62) return { start: match, end: after + 1 };
    idx = match + 2;
  }
  return null;
}

/**
 * Minifies a static HTML document without altering inline phrasing spaces or embedded scripts/styles.
 * @param {string} html
 * @returns {string}
 */
export function minifyHtml(html) {
  const n = html.length;
  let out = "";
  let pos = 0;
  /** @type {"start" | "structural" | "inline"} */
  let prevKind = "start";
  let pendingSpace = false;

  while (pos < n) {
    const code = html.charCodeAt(pos);
    if (isAsciiSpace(code)) {
      pendingSpace = true;
      pos++;
      continue;
    }

    if (code === 60) {
      if (html.startsWith("<!--", pos)) {
        const endComment = html.indexOf("-->", pos + 4);
        pos = endComment === -1 ? n : endComment + 3;
        continue;
      }

      const tagEnd = findTagEnd(html, pos + 1);
      if (tagEnd !== -1) {
        let nameStart = pos + 1;
        const isClosing = html.charCodeAt(nameStart) === 47;
        if (isClosing) nameStart++;
        let nameEnd = nameStart;
        while (nameEnd < tagEnd && isNameChar(html.charCodeAt(nameEnd))) nameEnd++;
        const tagName = html.slice(nameStart, nameEnd).toLowerCase();

        if (tagName) {
          const nextKind = STRUCTURAL_TAGS.has(tagName) ? "structural" : "inline";
          if (pendingSpace && prevKind === "inline" && nextKind === "inline") out += " ";
          pendingSpace = false;

          const cleanTag = normalizeTag(html.slice(pos, tagEnd + 1));
          out += cleanTag;
          pos = tagEnd + 1;
          prevKind = nextKind;

          if (!isClosing && !cleanTag.endsWith("/>") && RAW_TEXT_TAGS.has(tagName)) {
            const close = findRawClose(html, pos, tagName);
            if (!close) {
              out += html.slice(pos);
              pos = n;
            } else {
              out += html.slice(pos, close.start) + `</${tagName}>`;
              pos = close.end;
            }
          }
          continue;
        }
      }
    }

    // Plain text run up to the next '<' or whitespace character.
    let textEnd = pos + 1;
    while (textEnd < n) {
      const c = html.charCodeAt(textEnd);
      if (c === 60 || isAsciiSpace(c)) break;
      textEnd++;
    }
    if (pendingSpace && prevKind === "inline") out += " ";
    pendingSpace = false;
    out += html.slice(pos, textEnd);
    prevKind = "inline";
    pos = textEnd;
  }

  return out;
}
