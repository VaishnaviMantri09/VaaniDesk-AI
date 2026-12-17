# VaaniDesk backend container. Build context: backend/
# The hosted demo (Cloud Run) was shut down on 2026-12-17; nothing builds or deploys this file automatically.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY pyproject.toml ./
COPY app ./app
RUN pip install .

RUN useradd --create-home --uid 10001 vaanidesk
USER vaanidesk

# Listens on PORT (8080 unless set).
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080}"]
