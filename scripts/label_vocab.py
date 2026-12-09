"""Label vocabulary from docs/labels/rubric_v0.md, the one copy forms and validators read.

Mood-cell names are the owner's (Q4, 2026-12-09); rename here and in the rubric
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
    "Intense": ("high", "dark"), "Hype": ("high", "neutral"), "Uplifting": ("high", "bright"),
    "Moody": ("mid", "dark"), "Easy": ("mid", "neutral"), "Upbeat": ("mid", "bright"),
    "Somber": ("low", "dark"), "Mellow": ("low", "neutral"), "Cozy": ("low", "bright"),
}
CELLS = list(GRID)

THEMES = [
    "love", "heartbreak", "flex", "party", "introspection", "struggle",
    "storytelling", "empowerment", "violence / death",
]
TEXTURES = ["heavy bass", "groovy", "dreamy", "acoustic", "double-time"]
TEMPO_FEEL = ["fast", "mid", "slow", "double_time"]
SURE = ["sure", "unsure"]
