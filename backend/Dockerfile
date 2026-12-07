# VaaniDesk backend container for Cloud Run. Build context: backend/
# Deploy with ../scripts/deploy-backend.sh (Cloud Build builds this file; no local Docker needed).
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

# Cloud Run sets PORT (8080 unless configured otherwise).
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080}"]
