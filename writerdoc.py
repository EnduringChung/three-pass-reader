"""Writer documents: HTML sanitising, plain-text extraction, markdown export.

The editor is a `contenteditable`, and a contenteditable happily produces whatever the browser
or a pasted Word document felt like producing. Everything that reaches the database goes through
`sanitize()` first: a tag/attribute whitelist, `javascript:` dropped, unknown tags unwrapped so
their text survives. Nothing here generates prose — it only cleans and converts what the author wrote.
"""
import html
import re
from html.parser import HTMLParser

ALLOWED_TAGS = {
    "p", "br", "h1", "h2", "h3", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li",
    "blockquote", "hr", "figure", "figcaption", "img", "cite", "a", "code", "pre", "div", "span",
    # Word documents are full of tables; dropping them would silently lose content on import
    "table", "thead", "tbody", "tr", "th", "td", "caption",
}
# b/i are folded onto strong/em on the way out, but accepted on the way in (execCommand emits them)
FOLD = {"b": "strong", "i": "em"}
ALLOWED_ATTRS = {
    "img": {"src", "alt"},
    "cite": {"data-ref", "data-work", "data-style"},
    "a": {"href"},
    # execCommand expresses bold/italic/alignment as inline styles on span/div, so a whitelist
    # that drops `style` silently loses the user's formatting. Only these declarations survive.
    # `class`/`data-tex`/`data-display` carry an equation: the editor stores the LaTeX source and
    # re-renders it with KaTeX, so the rendered markup is never trusted (see _math_span).
    "span": {"style", "class", "data-tex", "data-display", "contenteditable"},
    "div": {"style"},
    "p": {"style"},
    # ordered lists carry their marker style: 1 / a / A / i / I. `start` survives a split list so
    # the second half keeps counting instead of restarting at 1.
    "ol": {"type", "start"},
    "th": {"colspan", "rowspan"},
    "td": {"colspan", "rowspan"},
}
LIST_TYPES = {"1", "a", "A", "i", "I"}
LIST_START = re.compile(r"^\d{1,4}$")
# classes an element may carry: only the equation atom has one, so anything else is dropped
ALLOWED_CLASSES = {"math"}
MATH_TEX_MAX = 4000

STYLE_PROPS = {
    "font-weight": {"bold", "bolder", "normal", "600", "700", "800", "900"},
    "font-style": {"italic", "normal", "oblique"},
    "text-decoration": {"underline", "line-through", "none"},
    "text-decoration-line": {"underline", "line-through"},
    "text-align": {"left", "right", "center", "justify"},
}


def scrub_style(value):
    """Keep only whitelisted CSS declarations. Everything else is discarded."""
    keep = []
    for decl in (value or "").split(";"):
        if ":" not in decl:
            continue
        prop, val = decl.split(":", 1)
        prop = prop.strip().lower()
        val = val.strip().lower()
        if prop in STYLE_PROPS and val in STYLE_PROPS[prop]:
            keep.append(f"{prop}: {val}")
    return "; ".join(keep)
BLOCK_TAGS = {"p", "div", "h1", "h2", "h3", "li", "blockquote", "pre", "figcaption", "figure", "tr"}
VOID_TAGS = {"br", "hr", "img"}
SAFE_URL = re.compile(r"^(?:https?://|/|#|mailto:)", re.I)
BAD_URL = re.compile(r"^\s*(?:javascript|data|vbscript)\s*:", re.I)


class _Sanitizer(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.stack = []
        self.math_depth = 0     # inside an equation atom: its rendered markup is dropped, not parsed

    # --- helpers ---------------------------------------------------------
    def _math_span(self, attrs):
        """(tex, display) when this span is an equation atom, else None.

        The atom stores LaTeX in `data-tex`; whatever the browser left inside it is KaTeX's own
        markup (hundreds of spans with inline styles) and must never reach the database. The stored
        form is rebuilt from the source alone, so a stored document is always re-renderable.
        """
        d = {(k or "").lower(): v for k, v in attrs}
        if "math" not in (d.get("class") or "").split():
            return None
        tex = (d.get("data-tex") or "").strip()
        if not tex or len(tex) > MATH_TEX_MAX:
            return None
        return tex, ("1" if (d.get("data-display") or "").strip() == "1" else "0")

    def _attrs(self, tag, attrs):
        allowed = ALLOWED_ATTRS.get(tag, set())
        math = self._math_span(attrs) if tag == "span" else None
        kept = []
        for k, v in attrs:
            if k and k.lower() == "style":
                scrubbed = scrub_style(v)
                if scrubbed and "style" in allowed:
                    kept.append(f'style="{html.escape(scrubbed, quote=True)}"')
                continue
            k = (k or "").lower()
            if k not in allowed or v is None:
                continue
            if k in ("src", "href"):
                if BAD_URL.match(v) or not SAFE_URL.match(v.strip()):
                    continue
            if k == "class":
                tokens = [t for t in v.split() if t in ALLOWED_CLASSES]
                # a "math" class without usable source is a broken atom, not an equation: dropping
                # the class keeps it from being exported as `$…$` later
                if "math" in tokens and not math:
                    tokens = [t for t in tokens if t != "math"]
                if tokens:
                    kept.append(f'class="{" ".join(tokens)}"')
                continue
            if k == "data-tex":
                tex = v.strip()
                if tex and len(tex) <= MATH_TEX_MAX:
                    kept.append(f'data-tex="{html.escape(tex, quote=True)}"')
                continue
            if k == "data-display":
                if math:
                    kept.append(f'data-display="{"1" if v.strip() == "1" else "0"}"')
                continue
            if k == "contenteditable":
                if math and v.strip().lower() == "false":
                    kept.append('contenteditable="false"')
                continue
            if tag == "ol" and k == "type" and v.strip() not in LIST_TYPES:
                continue                                  # arbitrary CSS/JS never reaches a list marker
            if tag == "ol" and k == "start" and not LIST_START.match(v.strip()):
                continue
            kept.append(f'{k}="{html.escape(v, quote=True)}"')
        return (" " + " ".join(kept)) if kept else ""

    # --- parser hooks ----------------------------------------------------
    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if self.math_depth:
            if tag not in VOID_TAGS:
                self.math_depth += 1
            return
        if tag not in ALLOWED_TAGS:
            return                                   # unwrap: children/text still flow through
        if tag == "span":
            math = self._math_span(attrs)
            if math:
                tex, display = math
                esc = html.escape(tex, quote=True)
                self.out.append(f'<span class="math" data-tex="{esc}" data-display="{display}" '
                                f'contenteditable="false">{html.escape(tex)}</span>')
                self.math_depth = 1                  # skip the rendered KaTeX tree that follows
                return
        tag = FOLD.get(tag, tag)
        if tag in VOID_TAGS:
            self.out.append(f"<{tag}{self._attrs(tag, attrs)}>")
            return
        self.out.append(f"<{tag}{self._attrs(tag, attrs)}>")
        self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if self.math_depth:
            self.math_depth -= 1
            return
        tag = FOLD.get(tag.lower(), tag.lower())
        if tag in VOID_TAGS or tag not in self.stack:
            return
        while self.stack:
            top = self.stack.pop()
            self.out.append(f"</{top}>")
            if top == tag:
                break

    def handle_data(self, data):
        if self.math_depth:
            return                                   # the atom's own text is rebuilt from data-tex
        self.out.append(html.escape(data, quote=False))

    def close(self):
        super().close()
        while self.stack:
            self.out.append(f"</{self.stack.pop()}>")


def sanitize(raw_html):
    """Whitelist-filter an HTML fragment. Returns a safe fragment (never None)."""
    if not raw_html:
        return ""
    p = _Sanitizer()
    p.feed(raw_html)
    p.close()
    out = "".join(p.out)
    # collapse the empty shells contenteditable leaves behind
    out = re.sub(r"<(p|div|span)>\s*</\1>", "", out)
    return out.strip()


def to_plain(safe_html):
    """Plain text for search/word count: block tags become newlines."""
    txt = re.sub(r"(?i)<(br|/p|/div|/h[1-3]|/li|/blockquote|/figcaption|/figure|hr|/tr)[^>]*>", "\n", safe_html or "")
    txt = re.sub(r"(?i)<t[hd][^>]*>", " ", txt)
    txt = re.sub(r"<[^>]+>", "", txt)
    txt = html.unescape(txt)
    txt = re.sub(r"[ \t\u00a0]+", " ", txt)
    txt = re.sub(r"\n{3,}", "\n\n", txt)
    return txt.strip()


def word_count(plain):
    return len([w for w in re.split(r"\s+", plain or "") if w.strip()])


# ---------- markdown (export) ----------

# An equation atom, as the sanitiser stores it: LaTeX in data-tex, text content = the same source.
_MATH_SPAN = re.compile(r"(?is)<span\b([^>]*)>(.*?)</span>")


def _attr_value(attrs, name):
    m = re.search(rf'(?i)\b{re.escape(name)}="([^"]*)"', attrs or "")
    return html.unescape(m.group(1)) if m else None


def _math_md(m):
    """`<span class="math" data-tex="…">` → `$…$`, display equations → `$$…$$` on their own lines."""
    attrs, body = m.group(1), m.group(2)
    if "math" not in (_attr_value(attrs, "class") or "").split():
        return m.group(0)
    tex = (_attr_value(attrs, "data-tex") or "").strip()   # no source: not an equation, leave text
    if not tex:
        return m.group(0)
    if "$$" in tex:                       # already written as a display block by the author
        return f"\n\n{tex}\n\n"
    if _attr_value(attrs, "data-display") == "1":
        return f"\n\n$$\n{tex}\n$$\n\n"
    return f"${tex}$"


def to_markdown(safe_html, base_url=""):
    """Small, predictable HTML→markdown for export. Not a general converter."""
    md = safe_html or ""

    def remap_cites(m):
        body = m.group(2)
        return body.strip()

    # .strip() matters: contenteditable leaves whitespace inside blocks, which produced "## \nTitle"
    md = re.sub(r"(?is)<h1[^>]*>(.*?)</h1>", lambda m: "\n# " + _strip(m.group(1)) + "\n", md)
    md = re.sub(r"(?is)<h2[^>]*>(.*?)</h2>", lambda m: "\n## " + _strip(m.group(1)) + "\n", md)
    md = re.sub(r"(?is)<h3[^>]*>(.*?)</h3>", lambda m: "\n### " + _strip(m.group(1)) + "\n", md)
    md = re.sub(r"(?is)<blockquote[^>]*>(.*?)</blockquote>",
                lambda m: "\n> " + _strip(m.group(1)) + "\n", md)
    md = re.sub(r"(?is)<figure[^>]*>\s*<img[^>]*src=\"([^\"]+)\"[^>]*>(.*?)</figure>",
                lambda m: f"\n![{_strip(m.group(2)) or 'figure'}]({m.group(1)})\n\n{_strip(m.group(2))}\n", md)
    md = re.sub(r"(?is)<img[^>]*src=\"([^\"]+)\"[^>]*/?>", r"\n![](\1)\n", md)
    md = re.sub(r"(?is)<figcaption[^>]*>(.*?)</figcaption>", r"\n*\1*\n", md)
    # equations before any tag stripping: LaTeX lives in data-tex, and `$…$` / `$$…$$` is what
    # pandoc, Obsidian and Word's equation import understand
    md = _MATH_SPAN.sub(_math_md, md)
    md = re.sub(r"(?is)<table[^>]*>(.*?)</table>", _table_md, md)
    md = re.sub(r"(?is)<blockquote[^>]*>(.*?)</blockquote>", r"\n> \1\n", md)
    md = re.sub(r"(?is)<hr[^>]*>", "\n---\n", md)
    md = re.sub(r"(?is)<strong[^>]*>(.*?)</strong>", r"**\1**", md)
    md = re.sub(r"(?is)<em[^>]*>(.*?)</em>", r"*\1*", md)
    md = re.sub(r"(?is)<u[^>]*>(.*?)</u>", r"_\1_", md)
    md = re.sub(r"(?is)<a[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>", r"[\2](\1)", md)
    md = re.sub(r"(?is)<cite[^>]*>(.*?)</cite>", r"\1", md)
    md = re.sub(r"(?is)</?(p|div|span|code|pre)[^>]*>", "\n", md)
    md = re.sub(r"(?is)<br[^>]*/?>", "\n", md)
    # lists last: nested items need the surrounding paragraph tags gone before they are measured
    md = _lists_to_md(md)
    md = _strip_tags_keep_newlines(md)
    md = _squeeze_lines(md)
    md = re.sub(r"\n{3,}", "\n\n", md)
    return md.strip() + "\n"


# ---------- nested lists (markdown) ----------

class _Tree(HTMLParser):
    """Tiny node tree over already-sanitised HTML — lists need structure, not a regex."""

    VOID = {"br", "hr", "img"}

    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.root = {"tag": "#root", "attrs": {}, "children": []}
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = {"tag": tag.lower(), "attrs": dict(attrs), "children": []}
        self.stack[-1]["children"].append(node)
        if tag.lower() not in self.VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        tag = tag.lower()
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i]["tag"] == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        self.stack[-1]["children"].append({"tag": "#text", "data": data, "attrs": {}, "children": []})


_ROMAN = [(1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"),
          (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")]


def _roman(n):
    out = ""
    for value, numeral in _ROMAN:
        while n >= value:
            out += numeral
            n -= value
    return out or "i"


def _alpha(n):
    return chr(ord("a") + (n - 1) % 26) if n >= 1 else "a"


def _marker(kind, n):
    """The marker text a browser draws for this list type — written out, because markdown has no
    roman or alpha list syntax. Decimal keeps real numbers so the line reads correctly unrendered."""
    if kind == "a":
        return _alpha(n) + "."
    if kind == "A":
        return _alpha(n).upper() + "."
    if kind == "i":
        return _roman(n) + "."
    if kind == "I":
        return _roman(n).upper() + "."
    return f"{n}."


def _lists_to_md(md):
    """Nested `ul`/`ol` → indented markdown lines, any depth, each list keeping its own marker."""
    tree = _Tree()
    tree.feed(md)
    tree.close()
    return "".join(_render_block(n, 0) for n in tree.root["children"])


def _render_block(node, depth):
    if node["tag"] in ("ul", "ol"):
        return _render_list(node, depth)
    if node["tag"] == "#text":
        return node.get("data") or ""
    if node["tag"] in _Tree.VOID:
        return f'<{node["tag"]}>'
    inner = "".join(_render_block(c, depth) for c in node["children"])
    return f'<{node["tag"]}>{inner}</{node["tag"]}>' if inner.strip() else inner


def _render_list(node, depth):
    ordered = node["tag"] == "ol"
    kind = (node["attrs"].get("type") or "1").strip()
    indent = "   " * depth
    try:
        n = max(1, int((node["attrs"].get("start") or "1").strip()))
    except ValueError:
        n = 1
    lines = []
    kids = []
    for child in node["children"]:
        # a nested list emitted as a sibling of <li> (Chrome's execCommand('indent')) still belongs
        # to the item above it — otherwise its items vanish from the export
        if child["tag"] in ("ul", "ol") and kids and kids[-1]["tag"] == "li":
            kids[-1]["children"].append(child)
        else:
            kids.append(child)
    for li in [c for c in kids if c["tag"] == "li"]:
        own, nested = [], []
        for child in li["children"]:
            if child["tag"] in ("ul", "ol"):
                nested.append(_render_list(child, depth + 1))
            else:
                own.append(_render_item_text(child))
        text = re.sub(r"\s+", " ", "".join(own)).strip()
        marker = _marker(kind, n) if ordered else "-"
        lines.append(f"{indent}{marker} {text}".rstrip())
        lines.extend(x.rstrip() for x in nested if x.strip())
        n += 1
    return "\n".join(lines) + "\n" if lines else ""


def _render_item_text(node):
    """Item content stays markdown already produced by the inline passes; block wrappers inside an
    item would otherwise split the line, so they are flattened here."""
    if node["tag"] == "#text":
        return node.get("data") or ""
    if node["tag"] in ("p", "div", "span", "li"):
        return "".join(_render_item_text(c) for c in node["children"])
    if node["tag"] in ("img", "hr"):
        return ""
    return "".join(_render_item_text(c) for c in node["children"])


def _squeeze_lines(md):
    """Collapse runs of spaces per line, but never the indentation that makes nesting visible."""
    out = []
    for line in md.split("\n"):
        m = re.match(r"[ \t]*", line)
        lead = m.group(0) if m else ""
        out.append(lead + re.sub(r"[ \t]+", " ", line[len(lead):]))
    return "\n".join(out)


def _table_md(m):
    """GFM pipe table: first row is the header, so it needs a separator row."""
    rows = re.findall(r"(?is)<tr[^>]*>(.*?)</tr>", m.group(1) or "")
    lines = []
    for i, row in enumerate(rows):
        cells = re.findall(r"(?is)<t[hd][^>]*>(.*?)</t[hd]>", row)
        lines.append("| " + " | ".join(_strip(c) for c in cells) + " |")
        if i == 0:
            lines.append("|" + "|".join(" --- " for _ in cells) + "|")
    return "\n" + "\n".join(lines) + "\n" if lines else ""


def _strip_tags_keep_newlines(s):
    return html.unescape(re.sub(r"<[^>]+>", "", s))


def _strip(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", s or ""))).strip()
