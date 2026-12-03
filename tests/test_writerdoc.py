"""Sanitiser tests: what the browser produces is never what gets stored."""
import writerdoc as wd


def test_script_tags_and_event_handlers_are_removed():
    out = wd.sanitize('<p onclick="steal()">hi</p><script>alert(1)</script>')
    assert "<script" not in out and "onclick" not in out
    assert "hi" in out


def test_javascript_urls_are_dropped():
    assert "javascript:" not in wd.sanitize('<img src="javascript:alert(1)">')
    assert "javascript:" not in wd.sanitize('<a href="javascript:alert(1)">x</a>')
    assert "<a" not in wd.sanitize('<a href="javascript:alert(1)">x</a>') or "href" not in \
        wd.sanitize('<a href="javascript:alert(1)">x</a>')


def test_unknown_tags_are_unwrapped_but_text_survives():
    # tables ARE whitelisted now (Word import) — iframe/object are not, and their text must survive
    out = wd.sanitize('<iframe src="https://x.test">frame text</iframe>'
                      '<object data="x.swf">object text</object>')
    assert "frame text" in out and "object text" in out
    assert "<iframe" not in out and "<object" not in out


def test_word_blob_loses_styling_but_keeps_text():
    blob = '<p class="MsoNormal"><span style="mso-bidi-font-size:11.0pt">Vascularisation</span> matters.</p>'
    out = wd.sanitize(blob)
    assert "Vascularisation" in out and "mso-" not in out and "style=" not in out


def test_figure_caption_and_cite_markers_survive():
    src = ('<figure><img src="/drafts/3/img-001.png" alt=""><figcaption>A caption</figcaption></figure>'
           '<p><cite data-ref="12" data-work="7" data-style="author-year">(Abbott et al., 2010)</cite></p>')
    out = wd.sanitize(src)
    assert '<img src="/drafts/3/img-001.png"' in out
    assert "<figcaption>A caption</figcaption>" in out
    assert 'data-ref="12"' in out and 'data-work="7"' in out


def test_inline_style_formatting_is_kept_but_scrubbed():
    # Chrome emits bold as <span style="font-weight: bold"> — dropping `style` loses the user's work
    out = wd.sanitize('<span style="font-weight: bold; background: url(javascript:x)">hi</span>')
    assert "font-weight: bold" in out
    assert "javascript" not in out and "background" not in out
    out2 = wd.sanitize('<div style="text-align: center; position: fixed">x</div>')
    assert "text-align: center" in out2 and "position" not in out2


def test_b_and_i_are_folded_to_strong_and_em():
    out = wd.sanitize("<b>bold</b> <i>ital</i>")
    assert "<strong>bold</strong>" in out and "<em>ital</em>" in out


def test_plain_text_has_block_breaks_and_word_count():
    plain = wd.to_plain(wd.sanitize("<h1>Title</h1><p>Two words</p><ul><li>item</li></ul>"))
    assert "Title" in plain and "Two words" in plain and "item" in plain
    assert plain.count("\n") >= 2
    assert wd.word_count(plain) == 4


def test_markdown_heading_does_not_break_on_inner_whitespace_or_spans():
    md = wd.to_markdown("<h2>\n<span>Vascularisation in organoids</span>\n</h2><p>Body</p>")
    assert "## Vascularisation in organoids" in md
    assert "## \n" not in md


def test_markdown_export_keeps_structure():
    html = ('<h1>Paper</h1><p>A <strong>bold</strong> claim <cite data-ref="1">(A, 2020)</cite>.</p>'
            '<ul><li>one</li><li>two</li></ul>'
            '<figure><img src="/drafts/1/img-001.png" alt=""><figcaption>Fig 1</figcaption></figure>')
    md = wd.to_markdown(html)
    assert md.startswith("# Paper")
    assert "**bold**" in md and "(A, 2020)" in md
    assert "- one" in md and "- two" in md
    assert "![Fig 1](/drafts/1/img-001.png)" in md or "![](" in md


# ---------- nested lists ----------

def test_ordered_list_type_and_start_survive_sanitising():
    out = wd.sanitize('<ol type="i"><li>a</li></ol><ol start="4" type="a"><li>b</li></ol>')
    assert 'type="i"' in out and 'type="a"' in out and 'start="4"' in out
    # arbitrary values are not CSS opportunities: only the five HTML list types are list markers
    assert "type=" not in wd.sanitize('<ol type="lower-roman"><li>a</li></ol>')
    assert "start=" not in wd.sanitize('<ol start="3x"><li>a</li></ol>')
    assert "style" not in wd.sanitize('<ol style="margin-left:40px"><li>a</li></ol>')


def test_nested_lists_keep_their_own_marker_at_every_depth():
    html = ('<ol><li>item 1</li><li>item 2'
            '<ol type="i"><li>Item I</li><li>Item II</li></ol></li>'
            '<li>item 3<ol type="I"><li>item I'
            '<ol type="a"><li>item a<ul><li>item bullet</li></ul></li></ol></li></ol></li>'
            '<li>item 4<ol type="a"><li>item a</li><li>item b</li></ol></li></ol>')
    md = wd.to_markdown(wd.sanitize(html))
    assert md.startswith("1. item 1\n2. item 2\n   i. Item I\n   ii. Item II\n3. item 3\n")
    assert "\n   I. item I\n      a. item a\n         - item bullet\n" in md
    assert "\n4. item 4\n   a. item a\n   b. item b\n" in md


def test_nested_list_beside_its_item_still_exports():
    """Chrome's execCommand('indent') emits the sublist as a sibling of <li>; its items must survive
    the export instead of being dropped with the stray element."""
    md = wd.to_markdown("<ol><li>one</li><ol type=\"I\"><li>sub</li></ol><li>two</li></ol>")
    assert md.startswith("1. one\n   I. sub\n2. two\n")


def test_markdown_keeps_running_numbers_and_inline_formatting_in_items():
    md = wd.to_markdown("<ol start=\"3\"><li>a <strong>bold</strong></li><li>b</li></ol>")
    assert md.startswith("3. a **bold**\n4. b\n")
