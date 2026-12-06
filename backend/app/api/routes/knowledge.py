"""SOP documents for the local demo: upload, list, delete, and ask a question with citations.

- ``GET    /api/v1/knowledge/documents``        the uploaded SOPs (the 8 sample SOPs are built in)
- ``POST   /api/v1/knowledge/documents``        upload one ``.md`` / ``.txt`` SOP (JSON body)
- ``DELETE /api/v1/knowledge/documents/{id}``   remove an uploaded SOP
- ``POST   /api/v1/knowledge/search``           the same search the voice assistant's
  ``search_company_documents`` tool runs: verbatim passages with document and section, or
  ``not_found``. Free and local: no model writes the answer, so nothing is paraphrased.

Loopback connections only (``require_local_demo``). Uploaded files live in the local demo store.
"""

import asyncio

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field

from app.api.deps import LocalDemoStoreDep
from app.api.routes.demo import DocumentSummary, document_summary
from app.schemas.knowledge import MAX_DOCUMENT_BYTES, MAX_QUESTION_LENGTH
from app.services.demo_store import DemoStoreError
from app.services.documents import DocumentRejected, add_document, delete_document
from app.services.knowledge import search_company_documents

router = APIRouter(prefix="/knowledge", tags=["knowledge"])


class DocumentUpload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_name: str = Field(min_length=1, max_length=255)
    content: str = Field(min_length=1, max_length=MAX_DOCUMENT_BYTES)


class SearchQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=MAX_QUESTION_LENGTH)


def _unavailable(exc: DemoStoreError) -> HTTPException:
    return HTTPException(
        status_code=503,
        detail={"reasons": ["The local demo store could not be read or saved.", str(exc)]},
    )


@router.get("/documents", response_model=list[DocumentSummary])
async def list_documents(store: LocalDemoStoreDep) -> list[DocumentSummary]:
    try:
        state = await asyncio.to_thread(store.snapshot)
    except DemoStoreError as exc:
        raise _unavailable(exc) from exc
    return [document_summary(d) for d in reversed(state.documents)]


@router.post("/documents", response_model=DocumentSummary, status_code=status.HTTP_201_CREATED)
async def upload_document(body: DocumentUpload, store: LocalDemoStoreDep) -> DocumentSummary:
    try:
        document = await asyncio.to_thread(add_document, store, body.file_name, body.content)
    except DocumentRejected as exc:
        raise HTTPException(status_code=422, detail={"reasons": exc.reasons}) from exc
    except DemoStoreError as exc:
        raise _unavailable(exc) from exc
    return document_summary(document)


@router.delete("/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_document(document_id: str, store: LocalDemoStoreDep) -> Response:
    try:
        removed = await asyncio.to_thread(delete_document, store, document_id)
    except DemoStoreError as exc:
        raise _unavailable(exc) from exc
    if not removed:
        raise HTTPException(status_code=404, detail={"reasons": [f"No document {document_id}."]})
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/search")
async def search_documents(body: SearchQuestion, store: LocalDemoStoreDep) -> dict[str, object]:
    try:
        state = await asyncio.to_thread(store.snapshot)
    except DemoStoreError as exc:
        raise _unavailable(exc) from exc
    result = search_company_documents({"question": body.question}, uploaded=state.documents)
    return result.model_dump(mode="json")
