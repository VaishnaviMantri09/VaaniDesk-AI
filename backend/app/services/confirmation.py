"""Deciding whether the user's reply to a read-back is a clear yes.

The backend, not the model, makes this call: ``confirm_pending_action`` executes only when the
user's own words since the read-back classify as ``affirm``. The rule is deliberately
conservative, so anything doubtful asks again instead of acting:

- ``deny``: a refusal or stop word ("no", "cancel", "wait", "nahi", "नको") with no yes word.
  "Do it" phrases next to a refusal belong to it: "cancel kar do" and "mat karo" are refusals.
- ``unclear``: empty, hedged ("maybe", "I think"), a change request ("yes but make it 30",
  or any number), both yes and no, or a long reply that is more than a confirmation.
- ``affirm``: a short reply (at most ``MAX_AFFIRM_WORDS`` words) containing a yes word and
  nothing above.

English, Hindi and Marathi, in Latin or Devanagari script.
"""

import re
import unicodedata
from typing import Literal

ConfirmationIntent = Literal["affirm", "deny", "unclear"]

MAX_AFFIRM_WORDS = 8

_AFFIRM_WORDS = frozenset(
    """
    yes yeah yep yup yess confirm confirmed correct right sure ok okay okey proceed affirmative
    haan haa han ha haanji hanji ji theek thik barobar ho hoy chalel chalega accha acha
    हाँ हां हा जी ठीक बरोबर हो होय चालेल चलेगा अच्छा
    """.split()
)
_AFFIRM_PHRASES = ("that's right", "thats right")
# "Do it" phrases. Next to a refusal they belong to it ("cancel kar do", "mat karo", "रद्द करा"),
# so they count as a yes only when no refusal word is present.
_DO_IT_PHRASES = (
    "go ahead",
    "do it",
    "please do",
    "kar do",
    "kar dijiye",
    "karo",
    "कर दो",
    "कर दीजिए",
    "करा",
)
_DENY_WORDS = frozenset(
    """
    no nope nah cancel stop don't dont wait hold not never wrong incorrect negative abort
    nahi nahin nai mat nako naahi ruko thamba
    नहीं नही मत रुको नको नाही थांबा रद्द
    """.split()
)
_DENY_PHRASES = ("hold on", "do not", "not now", "one second", "one minute")
_HEDGE_WORDS = frozenset(
    """
    maybe perhaps probably possibly later unsure hmm umm uh shayad kadachit
    शायद कदाचित
    """.split()
)
_HEDGE_PHRASES = ("not sure", "i think", "i guess", "let me think", "i don't know")
_CHANGE_WORDS = frozenset(
    """
    but change instead actually make update edit different other another except only
    लेकिन पण बदलो बदला
    """.split()
)


def normalize_reply(text: str) -> str:
    """Lower case, punctuation removed (Devanagari letters and marks kept), single spaces."""
    lowered = unicodedata.normalize("NFC", text).lower().replace("\u2019", "'")
    kept = "".join(
        ch if ch.isalnum() or ch in "' " or unicodedata.category(ch).startswith("M") else " "
        for ch in lowered
    )
    return " ".join(kept.split())


def classify_confirmation(text: str | None) -> ConfirmationIntent:
    reply = normalize_reply(text or "")
    if not reply:
        return "unclear"
    words = reply.split()
    padded = f" {reply} "

    def has_phrase(phrases: tuple[str, ...]) -> bool:
        return any(f" {phrase} " in padded for phrase in phrases)

    deny = any(w in _DENY_WORDS for w in words) or has_phrase(_DENY_PHRASES)
    affirm = (
        any(w in _AFFIRM_WORDS for w in words)
        or has_phrase(_AFFIRM_PHRASES)
        or (has_phrase(_DO_IT_PHRASES) and not deny)
    )
    hedged = any(w in _HEDGE_WORDS for w in words) or has_phrase(_HEDGE_PHRASES)
    # A number usually restates or changes a detail ("yes, 30"): ask again rather than guess.
    changes = any(w in _CHANGE_WORDS for w in words) or re.search(r"\d", reply) is not None

    if deny and not affirm and not hedged and not changes:
        return "deny"
    if deny or hedged or changes:
        return "unclear"
    if affirm and len(words) <= MAX_AFFIRM_WORDS:
        return "affirm"
    return "unclear"
