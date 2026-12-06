"""Parity: the backend's sample SOPs must match the frontend source of truth.

The frontend articles live in server-only TypeScript (``frontend/src/lib/mock/knowledge.ts``).
The array literal is plain data (string keys, strings, arrays), so the test turns it into JSON:
quote the keys and drop trailing commas. Anything else in the literal (a spread, a constant, a
template string) makes the conversion fail and the test with it, so drift cannot pass silently.
"""

import json
import re
from pathlib import Path

import pytest

from app.schemas.knowledge import KnowledgeArticle
from app.services.knowledge_data import SAMPLE_ARTICLES

REPO_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_ARTICLES = REPO_ROOT / "frontend" / "src" / "lib" / "mock" / "knowledge.ts"

# Frontend KnowledgeArticle field (camelCase) -> backend field (snake_case).
FIELD_MAP = {
    "id": "id",
    "title": "title",
    "category": "category",
    "summary": "summary",
    "sections": "sections",
    "tags": "tags",
    "language": "language",
    "ownerId": "owner_id",
    "updatedAt": "updated_at",
}


def _ts_array_to_json(body: str) -> list[dict[str, object]]:
    lines = [line for line in body.splitlines() if not line.strip().startswith("//")]
    text = re.sub(r"^(\s*)([A-Za-z_]\w*):", r'\1"\2":', "\n".join(lines), flags=re.M)
    text = re.sub(r",(\s*[\]}])", r"\1", text)
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        pytest.fail(f"{FRONTEND_ARTICLES.name}: not plain data ({exc}). Update the parser.")
    if not isinstance(data, list) or not all(isinstance(item, dict) for item in data):
        pytest.fail(f"{FRONTEND_ARTICLES.name}: expected an array of objects.")
    return data


def _frontend_articles() -> list[dict[str, object]]:
    if not FRONTEND_ARTICLES.is_file():
        pytest.fail(f"{FRONTEND_ARTICLES} not found: the parity test reads the frontend source.")
    source = FRONTEND_ARTICLES.read_text(encoding="utf-8")
    match = re.search(
        r"export const knowledgeArticles: KnowledgeArticle\[\] = (\[.*?^\]);", source, re.S | re.M
    )
    if match is None:
        pytest.fail(f"{FRONTEND_ARTICLES}: `export const knowledgeArticles = [...]` not found.")
    return _ts_array_to_json(match.group(1))


def test_backend_articles_match_frontend_sample_articles() -> None:
    frontend = _frontend_articles()
    backend = [a.model_dump(mode="json") for a in SAMPLE_ARTICLES]
    problems: list[str] = []

    if set(KnowledgeArticle.model_fields) != set(FIELD_MAP.values()):
        problems.append(f"backend fields {sorted(KnowledgeArticle.model_fields)} != FIELD_MAP")
    for n, record in enumerate(frontend, start=1):
        if set(record) != set(FIELD_MAP):
            problems.append(f"frontend article {record.get('id', n)} has fields {sorted(record)}")

    frontend_ids = [record.get("id") for record in frontend]
    backend_ids = [a["id"] for a in backend]
    if frontend_ids != backend_ids:
        problems.append(f"article IDs or order differ: {frontend_ids} vs {backend_ids}")

    backend_by_id = {a["id"]: a for a in backend}
    for record in frontend:
        mirror = backend_by_id.get(record.get("id"))
        if mirror is None:
            continue  # reported above
        for frontend_field, backend_field in FIELD_MAP.items():
            if frontend_field in record and record[frontend_field] != mirror[backend_field]:
                problems.append(f"{record['id']}.{frontend_field} differs")

    assert not problems, (
        "backend/app/services/knowledge_data.py has drifted from "
        "frontend/src/lib/mock/knowledge.ts:\n  " + "\n  ".join(problems)
    )


def test_parser_reads_plain_data() -> None:
    body = '[\n  {\n    id: "KB-1",\n    // a comment\n    tags: ["a", "b",],\n  },\n]'

    assert _ts_array_to_json(body) == [{"id": "KB-1", "tags": ["a", "b"]}]


@pytest.mark.parametrize(
    "body",
    [
        "[{ id: someConstant }]",  # identifier value
        "[{ ...base }]",  # spread
        "[{ title: `template` }]",  # template string
    ],
)
def test_parser_fails_on_anything_but_plain_data(body: str) -> None:
    with pytest.raises(pytest.fail.Exception):
        _ts_array_to_json(body)
