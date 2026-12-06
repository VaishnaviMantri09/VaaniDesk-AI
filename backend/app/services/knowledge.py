"""Company-document search: the read-only ``search_company_documents`` tool.

Retrieves sections of the SOP documents uploaded to the local store that answer a question, so the
assistant can answer from quoted source text and say plainly when the documents do not cover
something. Pure and deterministic: lexical BM25 over SOP sections, no network, no embeddings.

A section counts as an answer only when it matches most of the question's content words
(``MIN_COVERAGE``), and either two or more of them or one that names its topic (a word of the
article title, a tag or the section heading). A single shared word from the body text, such as
"leave" in "the vehicle leaves", is not enough, which is what keeps unrelated questions ("What is
the leave policy?") from returning a passage. Topic words also weigh more (``TOPIC_WEIGHT``), so
"price approval" ranks the pricing SOP above a returns rule that shares the word "approval".

Lexical matching has limits: a question that shares two topic words with an unrelated section can
still return it, so the assistant is told to check that a passage actually answers the question.
"""

import math
import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cache

from pydantic import ValidationError

from app.schemas.knowledge import (
    MAX_PASSAGES,
    ArticleSection,
    DocumentPassage,
    DocumentSearchFound,
    DocumentSearchInvalidInput,
    DocumentSearchNotFound,
    DocumentSearchRequest,
    DocumentSearchResult,
    KnowledgeArticle,
    PassageSource,
    UploadedDocument,
)
from app.services.reference_data import reference

SEARCH_COMPANY_DOCUMENTS_TOOL = "search_company_documents"

MIN_COVERAGE = 0.6
"""Share of the question's content words a section must match to count as an answer."""

TOPIC_WEIGHT = 2.0
"""A question word found in the article title, tags or section heading counts this many times."""

RELATIVE_SCORE_CUTOFF = 0.5
"""Extra passages are returned only when they score at least this share of the best one."""

_BM25_K1 = 1.2
_BM25_B = 0.75

_STOPWORDS = frozenset(
    """
    a an the and or but if then than so to of in on at by for from with without within into onto
    is are was were be been being am do does did doing done have has had having can could should
    would will shall may might must need needs i me my we us our you your he she it its they them
    their this that these those what which who whom whose when where why how there here any all
    some each every no not only also just very more most much many about above below over under
    again further once please tell know want like get got let say said s t ok okay hi hello
    """.split()
)

# Words that name documents in general rather than a topic. Matching only these is not an answer.
_GENERIC = frozenset(
    """
    policy policies procedure procedures rule rules process processes company sop sops document
    documents guideline guidelines step steps standard thing things
    """.split()
)

# Stems that should be treated as the same word.
_ALIASES = {
    "approval": "approv",
    "escalation": "escalat",
    "replacement": "replac",
    "delivery": "deliver",
    "complain": "complaint",
    "safe": "safety",
    "late": "delay",
    "price": "pric",
}

# Question words that the documents phrase differently: each also matches its expansions.
_EXPANSIONS: dict[str, tuple[str, ...]] = {
    "refund": ("credit",),
    "discount": ("pric", "bulk"),
    "restock": ("reorder",),
    "purchas": ("reorder",),
    "reorder": ("purchas",),
    "broken": ("damag",),
    "defective": ("damag",),
}


@dataclass(frozen=True)
class _Document:
    """A sample SOP or an uploaded one, as the search sees it."""

    id: str
    title: str
    tags: tuple[str, ...]
    sections: tuple[ArticleSection, ...]
    source: PassageSource
    file_name: str | None


def _documents(
    articles: Sequence[KnowledgeArticle], uploaded: Sequence[UploadedDocument]
) -> list[_Document]:
    return [
        *(_Document(a.id, a.title, a.tags, a.sections, "knowledge_base", None) for a in articles),
        *(_Document(d.id, d.title, (), d.sections, "uploaded", d.file_name) for d in uploaded),
    ]


@dataclass(frozen=True)
class _Passage:
    article: _Document
    section_index: int
    anchor: str
    terms: Counter[str]
    topic: frozenset[str]
    length: int


def slugify(text: str) -> str:
    """Same rule as the frontend ``slugify``: "Standard returns" -> "standard-returns"."""
    decomposed = unicodedata.normalize("NFKD", text)
    without_marks = "".join(ch for ch in decomposed if not unicodedata.category(ch).startswith("M"))
    return re.sub(r"[^a-z0-9]+", "-", without_marks.lower()).strip("-")


def section_anchors(headings: Sequence[str]) -> list[str]:
    """Same rule as the frontend ``sectionAnchors``: unique slugs, "section-N" when empty."""
    used: set[str] = set()
    anchors: list[str] = []
    for index, heading in enumerate(headings):
        base = slugify(heading) or f"section-{index + 1}"
        anchor, n = base, 2
        while anchor in used:
            anchor, n = f"{base}-{n}", n + 1
        used.add(anchor)
        anchors.append(anchor)
    return anchors


def tokenize(text: str) -> list[str]:
    """Lower-case word stems, with digit groups joined ("₹25,000" -> "25000")."""
    joined = re.sub(r"(?<=\d),(?=\d)", "", text.lower())
    return [_normalise(word) for word in re.findall(r"[a-z0-9]+", joined)]


def content_terms(text: str) -> list[str]:
    """The words of a question that name a topic, in order, without repeats."""
    ignored = _ignored_stems()
    seen: dict[str, None] = {}
    for term in tokenize(text):
        if term not in ignored and len(term) > 1:
            seen.setdefault(term, None)
    return list(seen)


def search_company_documents(
    arguments: object,
    articles: Sequence[KnowledgeArticle] | None = None,
    uploaded: Sequence[UploadedDocument] = (),
) -> DocumentSearchResult:
    """The ``search_company_documents`` tool. Always returns a result, never raises for bad input.

    Searches the SOPs uploaded to the local store (plus any installed reference articles, which
    only tests have), with one ranking.

    - ``found``: up to ``MAX_PASSAGES`` SOP sections, quoted verbatim, best first.
    - ``not_found``: no section answers the question; the assistant must say so.
    - ``invalid_input``: the arguments failed validation.
    """
    try:
        request = DocumentSearchRequest.model_validate(arguments)
    except ValidationError as exc:
        return DocumentSearchInvalidInput(
            errors=[
                f"{'.'.join(str(p) for p in e['loc']) or 'arguments'}: {e['msg']}"
                for e in exc.errors(include_input=False, include_url=False)
            ]
        )

    if articles is None:
        articles = reference().articles
    question = " ".join(request.question.split())
    scope = "knowledge-base+uploaded" if uploaded else "knowledge-base"
    searched = len(articles) + len(uploaded)
    terms = content_terms(question)
    passages = _index(_documents(articles, uploaded))
    if not terms or not passages:
        return DocumentSearchNotFound(question=question, source=scope, searched_articles=searched)

    ranked = _rank(terms, passages)
    if not ranked:
        return DocumentSearchNotFound(question=question, source=scope, searched_articles=searched)

    best = ranked[0][0]
    chosen = [p for score, p in ranked if score >= best * RELATIVE_SCORE_CUTOFF][:MAX_PASSAGES]
    return DocumentSearchFound(
        question=question, source=scope, passages=[_to_passage(p) for p in chosen]
    )


@cache
def _ignored_stems() -> frozenset[str]:
    """Stop words and generic words as ``tokenize`` stems them ("above" -> "abov")."""
    return frozenset(_normalise(word) for word in _STOPWORDS | _GENERIC)


def _normalise(word: str) -> str:
    stem = _stem(word)
    return _ALIASES.get(stem, stem)


def _stem(word: str) -> str:
    if word.isdigit() or len(word) <= 3:
        return word
    for suffix, replacement in (
        ("ies", "y"),
        ("sses", "ss"),
        ("xes", "x"),
        ("ches", "ch"),
        ("shes", "sh"),
        ("ing", ""),
        ("ed", ""),
        ("s", ""),
    ):
        if word.endswith(suffix) and len(word) - len(suffix) >= 3:
            if suffix == "s" and word.endswith("ss"):
                break
            word = word[: -len(suffix)] + replacement
            break
    if word.endswith("e") and len(word) > 4:
        word = word[:-1]
    return word


def _index(articles: Sequence[_Document]) -> list[_Passage]:
    passages: list[_Passage] = []
    for article in articles:
        anchors = section_anchors([s.heading for s in article.sections])
        for index, section in enumerate(article.sections):
            topic = (article.title, *article.tags, section.heading)
            tokens = tokenize(" ".join((*topic, *section.points)))
            passages.append(
                _Passage(
                    article=article,
                    section_index=index,
                    anchor=anchors[index],
                    terms=Counter(tokens),
                    topic=frozenset(tokenize(" ".join(topic))),
                    length=len(tokens),
                )
            )
    return passages


def _rank(terms: list[str], passages: list[_Passage]) -> list[tuple[float, _Passage]]:
    """Passages that answer enough of the question, best first (ties keep document order)."""
    count = len(passages)
    average_length = sum(p.length for p in passages) / count
    vocabulary = {t for p in passages for t in p.terms}

    def idf(term: str) -> float:
        containing = sum(1 for p in passages if term in p.terms)
        return math.log(1 + (count - containing + 0.5) / (containing + 0.5))

    def bm25(term: str, passage: _Passage) -> float:
        tf = passage.terms[term]
        if tf == 0:
            return 0.0
        norm = tf + _BM25_K1 * (1 - _BM25_B + _BM25_B * passage.length / average_length)
        return idf(term) * tf * (_BM25_K1 + 1) / norm

    ranked: list[tuple[float, int, _Passage]] = []
    for order, passage in enumerate(passages):
        score, matched, on_topic = 0.0, 0, False
        for term in terms:
            variants = [term, *(v for v in _EXPANSIONS.get(term, ()) if v in vocabulary)]
            hits = [
                (bm25(v, passage) * (TOPIC_WEIGHT if v in passage.topic else 1.0), v)
                for v in variants
                if passage.terms[v] > 0
            ]
            if hits:
                matched += 1
                score += max(weight for weight, _ in hits)
                on_topic = on_topic or any(v in passage.topic for _, v in hits)
        if matched / len(terms) >= MIN_COVERAGE and (matched >= 2 or on_topic):
            ranked.append((score, order, passage))
    ranked.sort(key=lambda item: (-item[0], item[1]))
    return [(score, passage) for score, _, passage in ranked]


def _to_passage(passage: _Passage) -> DocumentPassage:
    document = passage.article
    section = document.sections[passage.section_index]
    return DocumentPassage(
        article_id=document.id,
        article_title=document.title,
        section_heading=section.heading,
        section_anchor=passage.anchor,
        points=list(section.points),
        link=(
            f"/knowledge/{document.id}#{passage.anchor}"
            if document.source == "knowledge_base"
            else None
        ),
        source=document.source,
        file_name=document.file_name,
    )
