"""Aggregates all versioned routers. Add new feature routers here."""

from fastapi import APIRouter

from app.api.routes import access, demo, health, integrations, knowledge, operations, voice

API_V1_PREFIX = "/api/v1"

api_router = APIRouter(prefix=API_V1_PREFIX)
api_router.include_router(health.router)
api_router.include_router(access.router)
api_router.include_router(voice.router)
api_router.include_router(demo.router)
api_router.include_router(knowledge.router)
api_router.include_router(operations.dispatch_router)
api_router.include_router(operations.ticket_router)
api_router.include_router(integrations.router)
