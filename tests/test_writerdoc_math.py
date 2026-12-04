"""Equations in writer documents: what reaches the database, and what the export looks like.

The editor renders LaTeX with KaTeX client-side, so the only thing worth storing is the source.
These tests pin that contract from the server's side: the atom survives a save, its rendered markup
never does, garbage in data-tex can neither execute nor smuggle tags, and the markdown export hands
pandoc/Obsidian `$…$` / `$$…$$`.
"""
import writerdoc as wd


def _atom(tex, display="0", inner=""):
    return (f'<span class="math" data-tex="{tex}" data-display="{display}" '
            f'contenteditable="false">{inner}</span>')


def test_equation_survives_save_with_its_source():
    out = wd.sanitize(f'<p>Growth rate {_atom(r"\frac{dN}{dt}", inner="dN/dt")} holds.</p>')
    assert 'class="math"' in out
    assert r'data-tex="\frac{dN}{dt}"' in out
    assert 'data-display="0"' in out
    assert 'contenteditable="false"' in out


def test_rendered_katex_markup_is_discarded():
    """KaTeX emits hundreds of styled spans; storing them would bloat every save and go stale."""
    junk = ('<span class="katex"><span class="katex-mathml">…</span>'
            '<span class="katex-html" aria-hidden="true"><span style="color:red">x</span></span></span>')
    out = wd.sanitize(f"<p>{_atom('x^{2}', inner=junk)}</p>")
    assert "katex" not in out
    assert "aria-hidden" not in out
    assert out.count("<span") == 1
    assert ">x^{2}</span>" in out


def test_equation_is_canonicalised_not_trusted():
    """Whatever attribute order or extras the browser sent, the stored form is rebuilt."""
    messy = ('<span contenteditable="true" class="math  other" data-display="yes" '
             'data-tex=" a+b " data-rendered="1" style="color: red">a+b</span>')
    assert wd.sanitize(messy) == (
        '<span class="math" data-tex="a+b" data-display="0" contenteditable="false">a+b</span>')


def test_html_in_the_source_is_escaped_not_stored():
    out = wd.sanitize(_atom('&lt;img src=x onerror=alert(1)&gt;'))
    assert "<img" not in out
    assert "&lt;img" in out


def test_a_span_without_usable_source_is_not_an_equation():
    for bad in (_atom(""), _atom("x" * 5000), '<span class="math">plain</span>'):
        out = wd.sanitize(f"<p>{bad}</p>")
        assert "data-tex" not in out
        assert "data-display" not in out
        assert "contenteditable" not in out
        assert 'class="math"' not in out


def test_plain_text_in_a_broken_atom_survives():
    assert "plain" in wd.sanitize('<p><span class="math">plain</span></p>')


def test_unclosed_equation_is_closed_by_the_sanitiser():
    out = wd.sanitize('<p><span class="math" data-tex="x^2" data-display="0">x^2')
    assert out.endswith("</p>")
    assert ">x^2</span>" in out


def test_display_equation_keeps_its_mode():
    out = wd.sanitize(_atom(r"\sum_{i=1}^{n} x_i", display="1"))
    assert 'data-display="1"' in out


def test_markdown_inline_equation():
    md = wd.to_markdown(f"<p>Rate {_atom(r'\frac{dN}{dt}')} over time.</p>")
    assert r"$\frac{dN}{dt}$" in md


def test_markdown_display_equation_gets_its_own_block():
    md = wd.to_markdown(f"<p>Model:</p>{_atom(r'\sum_i x_i', display='1')}<p>where…</p>")
    assert "$$\n\\sum_i x_i\n$$" in md


def test_markdown_keeps_equations_inside_list_items():
    md = wd.to_markdown(f"<ul><li>first {_atom('a^2')}</li><li>second</li></ul>")
    assert "$a^2$" in md
    assert "- first" in md


def test_markdown_survives_a_broken_atom():
    """Old or hand-edited documents: no data-tex, markup still present — export must not crash."""
    md = wd.to_markdown('<p><span class="math"><em>y</em></span></p>')
    assert "y" in md
    assert "$" not in md


def test_plain_text_keeps_the_source_for_search():
    plain = wd.to_plain(wd.sanitize(f"<p>where {_atom(r'\alpha_1')} is the rate</p>"))
    assert r"\alpha_1" in plain
