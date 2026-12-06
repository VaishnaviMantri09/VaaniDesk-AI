"""The fixed record set and clock every test runs against (installed by ``conftest.py``).

It is the app's sample dataset (``app/services/sample_reference.py``): the copy of the frontend
sample data in ``app/services/{inventory,knowledge,operations}_data.py`` (kept in step with the
frontend by the parity tests), with its fixed "now", so expectations stay deterministic.
"""

from app.services.sample_reference import SAMPLE_REFERENCE_DATA

FIXTURE_DATA = SAMPLE_REFERENCE_DATA
