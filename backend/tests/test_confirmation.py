"""The confirmation classifier: only a short, unhedged yes may execute an action."""

import pytest

from app.services.confirmation import MAX_AFFIRM_WORDS, classify_confirmation, normalize_reply


@pytest.mark.parametrize(
    "reply",
    [
        "yes",
        "Yes.",
        "YES!",
        "yes please",
        "Yeah, go ahead.",
        "ok do it",
        "Okay, confirm.",
        "that's right",
        "That\u2019s right",  # curly apostrophe from a transcript
        "correct",
        "sure, proceed",
        "haan",
        "Haan, kar do.",
        "haanji",
        "theek hai",
        "chalega",
        "हाँ",
        "हां, कर दो",
        "जी हाँ",
        "ठीक है",
        "ho",  # Marathi
        "होय",
        "बरोबर",
        "हो, करा",
        "चालेल",
    ],
)
def test_clear_yes_affirms(reply: str) -> None:
    assert classify_confirmation(reply) == "affirm"


@pytest.mark.parametrize(
    "reply",
    [
        "no",
        "No.",
        "nope",
        "cancel",
        "cancel it",
        "stop",
        "wait",
        "hold on",
        "don't",
        "do not do that",
        "not now",
        "nahi",
        "nahin",
        "mat",
        "नहीं",
        "रुको",
        "नको",  # Marathi
        "नाही",
        "थांबा",
        "रद्द करा",  # "cancel it": the "do it" verb belongs to the refusal
        "cancel kar do",
        "mat karo",
        "don't do it",
        "no, go ahead",  # contradictory: refusing is the safe reading
    ],
)
def test_refusal_denies(reply: str) -> None:
    assert classify_confirmation(reply) == "deny"


@pytest.mark.parametrize(
    "reply",
    [
        None,
        "",
        "   ",
        "...",
        "hmm",
        "maybe",
        "yes maybe",
        "I think so, yes",
        "not sure",
        "yes but make it 30",
        "yes, 30",  # a number restates or changes a detail
        "haan, ३० कर दो",  # Devanagari digits count too
        "yes, change the reason",
        "actually yes",
        "yes no",
        "no, yes",  # both
        "ok wait",
        "haan nahi",
        "shayad",
        "शायद हाँ",
        "what was the quantity again?",  # no yes word
        "check the stock of LED bulbs",
        "yes " + "and also tell me about the delivery schedule " * 2,  # too long
    ],
)
def test_anything_doubtful_is_unclear(reply: str | None) -> None:
    assert classify_confirmation(reply) == "unclear"


def test_long_replies_are_not_confirmations() -> None:
    short = " ".join(["yes"] + ["please"] * (MAX_AFFIRM_WORDS - 1))
    long = short + " please"

    assert classify_confirmation(short) == "affirm"
    assert classify_confirmation(long) == "unclear"


def test_yes_must_be_a_whole_word() -> None:
    # "yesterday" contains "yes"; "okayish", "hanger" and "show" contain yes words.
    for reply in ("yesterday", "okayish", "hanger", "show"):
        assert classify_confirmation(reply) == "unclear"


def test_normalize_reply_keeps_devanagari_marks_and_drops_punctuation() -> None:
    assert normalize_reply("  Haan,   KAR do!! ") == "haan kar do"
    assert normalize_reply("हाँ।") == "हाँ"
    assert normalize_reply("Don\u2019t") == "don't"
