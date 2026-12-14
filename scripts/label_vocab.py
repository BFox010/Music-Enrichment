"""Label vocabulary from docs/labels/rubric_v0.md, the one copy forms and validators read.

Mood-cell names are the owner's (Q4, 2026-12-14); rename here and in the rubric
together.
"""

RUBRIC_VERSION = "v0"

FAMILIES = [
    "Hip-Hop", "R&B / Soul", "Pop", "Electronic / Dance", "Indie / Alternative",
    "Rock / Punk / Emo", "Metal / Hardcore", "Folk / Country / Singer-songwriter",
    "Jazz", "Other",
]
ABSTAIN = ["mixed", "unknown"]

# (energy, brightness) for each cell; rows high → low, columns dark → bright.
GRID = {
    "Dark": ("high", "dark"), "Energy": ("high", "neutral"), "Uplifting": ("high", "bright"),
    "Moody": ("mid", "dark"), "Smooth": ("mid", "neutral"), "Happy": ("mid", "bright"),
    "Sad": ("low", "dark"), "Chill": ("low", "neutral"), "Vibe": ("low", "bright"),
}
CELLS = list(GRID)

THEMES = [
    "love", "heartbreak", "flex", "party", "introspection", "struggle",
    "storytelling", "empowerment", "violence / death",
]
TEXTURES = ["heavy bass", "groovy", "dreamy", "acoustic", "double-time"]
TEMPO_FEEL = ["fast", "mid", "slow", "double_time"]
SURE = ["sure", "unsure"]
